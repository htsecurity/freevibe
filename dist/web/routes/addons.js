import { z } from "zod";
import { importedAddons } from "../../addons/imports.js";
import { publicLink } from "../../addons/import-catalog.js";
import { AddonError, checkPlain, gone, parseSkill, skillInstruction, skillLibrary, SKILL_BYTES } from "../../addons/skills.js";
import { connectMcp, mcpSpecs } from "../../addons/mcp.js";
import { connectorTool } from "../../addons/mcp-tool.js";
import { classifyInput } from "../../app/slash.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
const key = z.string().regex(/^[a-f0-9]{32}$/u);
const source = z.string().min(1).max(SKILL_BYTES);
const pid = z.string().regex(/^[a-f0-9]{16}$/u).optional();
const actions = z.discriminatedUnion("action", [
    z.strictObject({ pid, action: z.literal("import") }),
    z.strictObject({ pid, action: z.literal("review"), id: key }),
    z.strictObject({ pid, action: z.literal("inspect"), id: key }),
    z.strictObject({ pid, action: z.literal("unlink"), id: key }),
    z.strictObject({ pid, action: z.literal("activate"), id: key, token: z.string().regex(/^[a-zA-Z0-9._~+/=-]{1,4096}$/u).optional() }),
    z.strictObject({ pid, action: z.literal("list") }),
    z.strictObject({ pid, action: z.literal("preview"), source }),
    z.strictObject({ pid, action: z.literal("save"), source, revision: z.string().regex(/^[a-f0-9]{12}$/u) }),
    z.strictObject({ pid, action: z.literal("read"), id: key }),
    z.strictObject({ pid, action: z.literal("remove"), id: key }),
    z.strictObject({ pid, action: z.literal("connect"), server: mcpSpecs }),
    z.strictObject({ pid, action: z.literal("test"), id: key }),
    z.strictObject({ pid, action: z.literal("disconnect"), id: key }),
]);
const spaces = new WeakMap();
const invalid = (error) => new PlaneError(409, "refused", error instanceof AddonError ? { es: error.es, en: error.en } : {
    es: "No se ha podido completar la conexión. Comprueba el servidor y los permisos o vuelve a conectarlo.",
    en: "The connection could not be completed. Check the server and permissions, or reconnect.",
});
const toolsOff = () => new AddonError("Activa las herramientas locales en Ajustes para conectar un servidor.", "Enable local tools in Settings to connect a server.");
/** No auto start, saved bearer or shared session. Leaving the session kills its process tree. */
export function sweepAddons(services, closing = false) {
    const slots = spaces.get(services);
    if (!slots)
        return;
    for (const [owner, slot] of slots) {
        const expired = closing || !services.auth.hasLiveSession(owner);
        for (const [id, server] of slot.servers) {
            if (!expired && server.alive())
                continue;
            slot.servers.delete(id);
            slot.bindings.delete(id);
            server.close();
        }
        if (expired || (!slot.servers.size && !slot.pending && !slot.reviewed.size))
            slots.delete(owner);
    }
    if (closing)
        spaces.delete(services);
}
async function action(c) {
    const { services, session } = c;
    const data = requireValid(actions, c.body);
    if (!session)
        throw invalid(gone());
    const owner = session.key;
    const project = data.pid ? services.hub.live(data.pid) : undefined;
    if (data.pid && !project)
        throw invalid(gone());
    const live = () => services.auth.hasLiveSession(owner) && (!project || services.hub.live(project.pid) === project);
    const scope = project && !project.chatOnly ? { project: { pid: project.pid, root: project.root } } : {};
    const imports = importedAddons(services.redact, { ...scope, parseToml: services.picker.parseToml });
    const library = skillLibrary(services.redact);
    sweepAddons(services);
    const slots = spaces.get(services) ?? new Map();
    const slot = slots.get(owner) ?? { servers: new Map(), pending: false, bindings: new Map(), reviewed: new Set() };
    const servers = slot.servers;
    const picker = services.picker;
    const visible = (id) => { const entry = slot.bindings.get(id); return !entry || entry.scope === "user" || entry.scope === project?.pid; };
    const serverFor = (id) => {
        if (!visible(id))
            throw gone();
        const server = servers.get(id);
        if (!server?.alive())
            throw gone();
        return server;
    };
    try {
        if (["import", "review", "inspect", "unlink", "activate"].includes(data.action) && !picker.confirmServer)
            throw gone();
        switch (data.action) {
            case "import": return imports.scan(await library.list(), live);
            case "review": {
                const result = await imports.skill(data.id);
                if (!live())
                    throw gone();
                slot.reviewed.add(result.id);
                spaces.set(services, slots);
                slots.set(owner, slot);
                return result;
            }
            case "inspect": return imports.inspect(data.id);
            case "unlink": {
                await imports.remove(data.id);
                slot.reviewed.delete(data.id);
                for (const [id, entry] of slot.bindings)
                    if (entry.id === data.id) {
                        servers.get(id)?.close();
                        servers.delete(id);
                        slot.bindings.delete(id);
                    }
                return { removed: true };
            }
            case "list": return {
                skills: (await library.list()).map(({ id, name, description, revision }) => ({ id, name, description, revision })),
                links: picker.confirmServer ? (await imports.list()).map(publicLink) : [],
                servers: [...servers.values()].filter(s => visible(s.id)).map(s => ({ ...s.view(), link: slot.bindings.get(s.id)?.id })), native: !!picker.confirmServer,
                enabled: (await services.features()).webShell,
            };
            case "preview": return parseSkill(data.source, services.redact);
            case "save": return library.save(data.source, data.revision);
            case "read": return library.get(data.id);
            case "remove":
                await library.remove(data.id);
                return { removed: true };
            case "disconnect": {
                if (!visible(data.id))
                    throw gone();
                const server = servers.get(data.id);
                servers.delete(data.id);
                slot.bindings.delete(data.id);
                server?.close();
                return { removed: true };
            }
            case "test": {
                const server = serverFor(data.id);
                if (!(await services.features()).webShell)
                    throw toolsOff();
                try {
                    await server.test();
                    return server.view();
                }
                catch (e) {
                    servers.delete(data.id);
                    server.close();
                    throw e;
                }
            }
            case "activate":
            case "connect": {
                if (slot.pending || servers.size >= 6)
                    throw new AddonError("Termina la conexión en curso o desconecta un servidor. Puedes tener seis a la vez.", "Finish connecting or disconnect a server. You can have six at a time.");
                slot.pending = true;
                spaces.set(services, slots);
                slots.set(owner, slot);
                try {
                    if (!(await services.features()).webShell)
                        throw toolsOff();
                    const source = data.action === "activate" ? await imports.get(data.id) : undefined;
                    if (source && [...slot.bindings.values()].some(entry => entry.id === source.id))
                        throw gone();
                    const spec = data.action === "activate" ? await imports.connection(data.id, data.token) : data.server;
                    if (!live())
                        throw gone();
                    const isLive = () => services.auth.hasLiveSession(owner) && spaces.get(services)?.get(owner) === slot &&
                        (!source || source.scope === "user" || !!project && services.hub.live(project.pid) === project);
                    const confirmServer = picker.confirmServer?.bind(picker);
                    const server = await connectMcp(spec, {
                        version: services.version, clean: services.redact, isLive, es: services.lang() === "es",
                        approve: confirmServer ? (file, args) => confirmServer(file, args, services.lang()) : undefined,
                    });
                    if (!isLive() || c.res.destroyed || !(await services.features()).webShell) {
                        server.close();
                        throw gone();
                    }
                    if (source) {
                        if (!await imports.get(source.id).then(() => true, () => false)) {
                            server.close();
                            throw gone();
                        }
                        slot.bindings.set(server.id, source);
                    }
                    servers.set(server.id, server);
                    return server.view();
                }
                finally {
                    slot.pending = false;
                }
            }
        }
    }
    catch (e) {
        throw invalid(e);
    }
}
export const ADDON_ROUTES = [
    { method: "POST", path: "/app/api/addons", access: "session", bodyLimit: 196_608, handle: async (c) => {
            try {
                const result = await action(c);
                if (!c.session || !c.services.auth.hasLiveSession(c.session.key))
                    throw gone();
                sendOk(c.res, result);
            }
            catch (e) {
                throw e instanceof PlaneError ? e : invalid(e);
            }
        } },
];
/** Bind to the project and user now. Recheck before every model request, even after a queue wait. */
export async function perMessage(c, project, text, pick, native, readOnly) {
    if (!pick.skill && !pick.mcp)
        return;
    if (classifyInput(text).kind !== "prompt")
        throw invalid(new AddonError("Quita los complementos para usar un comando.", "Remove attachments before running a command."));
    const services = c.services;
    const owner = c.session?.key;
    if (!owner)
        throw invalid(gone());
    const conversation = project.session.sessionId();
    const live = () => services.auth.hasLiveSession(owner) && services.hub.live(project.pid) === project && project.session.sessionId() === conversation;
    const compatible = () => !project.chatOnly && !native && !readOnly && project.session.service.sandbox.current() === undefined;
    if (pick.mcp && !compatible())
        throw invalid(new AddonError("Para usar MCP, elige Preguntar en un proyecto local y sin entorno aislado. Tu mensaje sigue en el cuadro.", "For MCP, choose Ask in a local project outside a sandbox. Your draft is still here."));
    try {
        const library = skillLibrary(services.redact);
        const slot = spaces.get(services)?.get(owner);
        const scope = project.chatOnly ? {} : { project: { pid: project.pid, root: project.root } };
        const imports = importedAddons(services.redact, { ...scope, parseToml: services.picker.parseToml });
        const file = async (id) => slot?.reviewed.has(id) && services.picker.confirmServer ? imports.skill(id) : library.get(id);
        const skill = pick.skill ? await file(pick.skill) : undefined;
        const server = pick.mcp && slot?.servers.get(pick.mcp.id);
        const link = server && slot?.bindings.get(server.id);
        if (link)
            await imports.get(link.id);
        const tool = server && pick.mcp && server.resolve(pick.mcp.tool);
        const instruction = skill && skillInstruction(skill);
        if (instruction)
            checkPlain(instruction, project.session.redact);
        const ready = async () => {
            if (!live())
                return false;
            if (link && !await imports.get(link.id).then(() => true, () => false))
                return false;
            if (skill && await file(skill.id).then(s => s.revision !== skill.revision, () => true))
                return false;
            if (pick.mcp && (!server || !tool || !compatible() || !(await services.features()).webShell || !server.alive() || server.resolve(pick.mcp.tool) !== tool))
                return false;
            return live();
        };
        if (!await ready())
            throw gone();
        const labels = [skill ? "Skill · " + skill.name + " #" + skill.revision : "", server && tool ? "MCP · " + server.name + " / " + tool.name : ""].filter(Boolean).join("   ·   ");
        let reported = false;
        return {
            instruction, tool: server && tool ? connectorTool(server, tool, ready) : undefined, ready,
            receipt(included) {
                if (included && reported)
                    return;
                reported = true;
                project.session.service.publish({
                    type: "info", tone: included ? "ok" : "warn",
                    text: included ? { es: "En esta petición · " + labels, en: "In this request · " + labels } :
                        { es: "El envío se detuvo. Comprueba la skill o la conexión MCP.", en: "Sending stopped. Check the skill or MCP connection." },
                });
            },
        };
    }
    catch (e) {
        throw invalid(e);
    }
}
