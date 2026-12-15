import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { ensureDir, isNotFound, writeFileAtomic } from "../lib/fsx.js";
import { freevibeHome } from "../lib/paths.js";
import { withFileLock } from "../lib/process-lock.js";
import { AddonError, checkPlain, gone } from "./skills.js";
import { boundedText, collectAddons, fingerprint, installedCommand, publicLink, refSchema } from "./import-catalog.js";
const MAX = 600;
const format = z.strictObject({ version: z.literal(1), links: z.array(refSchema).max(MAX) });
const changed = () => new AddonError("El original ha cambiado o ya no está disponible. Quita el enlace e importa de nuevo para revisarlo.", "The original has changed or is unavailable. Remove the link and import again to review it.");
const manually = () => new AddonError("El servidor necesita ajustes adicionales. Añádelo manualmente con los permisos adecuados.", "This server needs additional configuration. Add it manually with the appropriate permissions.");
const category = (kind) => kind === "skill" ? "skill" : "mcp";
const nameKey = (name) => name.trim().normalize("NFC").toLowerCase();
export function importedAddons(clean, scope, home = freevibeHome()) {
    const file = join(home, "connections.json");
    const visible = (item) => item.scope === "user" || item.scope === scope.project?.pid;
    async function all() {
        try {
            const data = JSON.parse(await boundedText(file, 768 * 1024));
            const { links } = format.parse(data);
            for (const row of links)
                checkPlain(row.name, clean);
            return links;
        }
        catch (error) {
            if (isNotFound(error))
                return [];
            throw new AddonError("No puedo leer las importaciones. Se conservan sin cambios.", "Cannot read the imports. They have been left untouched.");
        }
    }
    async function mutate(fn) {
        await ensureDir(home, 0o700);
        return withFileLock(file, async () => {
            const rows = await all();
            const before = JSON.stringify(rows);
            const result = fn(rows);
            if (before !== JSON.stringify(rows)) {
                const content = JSON.stringify(format.parse({ version: 1, links: rows })) + "\n";
                if (Buffer.byteLength(content) > 768 * 1024)
                    throw gone();
                await writeFileAtomic(file, content, 0o600);
            }
            return result;
        });
    }
    const list = async () => (await all()).filter(visible);
    const get = async (id) => {
        const row = (await list()).find(item => item.id === id);
        if (!row)
            throw gone();
        return row;
    };
    async function read(id) {
        const row = await get(id);
        const found = (await collectAddons(scope, clean, row)).items.find(v => v.link.tag === row.tag && v.link.stamp === row.stamp && v.link.kind === row.kind && v.link.state === row.state && v.link.name === row.name);
        if (!found)
            throw changed();
        return found;
    }
    return {
        list, get,
        async scan(personal, isLive) {
            const collected = await collectAddons(scope, clean);
            const summary = { skills: 0, servers: 0, duplicates: 0, conflicts: 0, skipped: collected.skipped, auth: 0, setup: 0, details: [] };
            const current = personal.map(skill => ({ name: skill.name, kind: "skill", stamp: fingerprint("skill", skill.name, skill.description, skill.body) }));
            return mutate(links => {
                if (!isLive())
                    throw gone();
                const known = [...current, ...links.filter(visible)];
                for (const { link } of collected.items) {
                    let outcome = "added";
                    if (known.some(v => v.stamp === link.stamp)) {
                        summary.duplicates++;
                        outcome = "duplicate";
                    }
                    else if (known.some(v => category(v.kind) === category(link.kind) && nameKey(v.name) === nameKey(link.name)) ||
                        links.some(v => v.tag === link.tag)) {
                        summary.conflicts++;
                        outcome = "conflict";
                    }
                    else if (links.length >= MAX) {
                        summary.skipped++;
                        outcome = "limit";
                    }
                    else {
                        const row = { ...link, id: randomBytes(16).toString("hex") };
                        links.push(row);
                        known.push(row);
                        if (row.kind === "skill")
                            summary.skills++;
                        else
                            summary.servers++;
                        if (link.state !== "ready") {
                            summary[link.state]++;
                            outcome = link.state;
                        }
                    }
                    if (summary.details.length < 480)
                        summary.details.push({ name: link.name, source: link.source, project: link.scope !== "user", kind: link.kind, outcome });
                }
                return summary;
            });
        },
        remove(id) {
            return mutate(links => {
                const i = links.findIndex(row => row.id === id && visible(row));
                if (i === -1)
                    throw gone();
                links.splice(i, 1);
            });
        },
        async skill(id) {
            const { skill } = await read(id);
            if (!skill)
                throw gone();
            return { ...skill, id };
        },
        async inspect(id) {
            const ref = await get(id);
            const { server } = await read(id);
            if (ref.kind === "skill")
                throw gone();
            return { ...publicLink(ref), ...(server?.type === "http" ? { url: server.url } : {}) };
        },
        async connection(id, bearer) {
            const { link, server } = await read(id);
            if (!server || link.state === "setup")
                throw manually();
            if (server.type === "http") {
                if (link.state === "auth" && !bearer)
                    throw manually();
                return { ...server, ...(bearer ? { token: bearer } : {}) };
            }
            if (bearer)
                throw gone();
            const exe = await installedCommand(server.file, scope.home).catch(() => { throw manually(); });
            return { ...server, file: exe };
        },
    };
}
