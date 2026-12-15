import { createHash, randomBytes } from "node:crypto";
import { IMAGE_BODY_LIMIT, validImages } from "../../direct/input-images.js";
import { MAX_IMAGES } from "../../direct/image-format.js";
import { raster } from "./rich-input.js";
import { z } from "zod";
import { account, beginLogin, directTurn } from "../../direct/client.js";
import { prepare, result } from "../../direct/brief.js";
import { recordTurn } from "../../direct/usage.js";
import { selectable } from "../../guardian/proposals.js";
import { snapshot } from "../../guardian/snapshot.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
import { pidSchema } from "../schemas.js";
const who = z.enum(["codex", "claude"]);
const ticket = z.string().regex(/^[0-9a-f]{32}$/u);
const text = z.string().trim().min(1).max(5000);
const input = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("status"), pid: pidSchema.optional() }),
    z.strictObject({ action: z.literal("signin"), who, confirm: z.literal(true) }),
    z.strictObject({ action: z.literal("files"), pid: pidSchema }),
    z.strictObject({ action: z.literal("prepare"), who, text,
        photoHashes: z.array(z.string().regex(/^[A-Za-z0-9+/]{43}=$/u)).min(1).max(MAX_IMAGES).optional(), lang: z.enum(["es", "en"]), mode: z.enum(["ask", "app", "change"]),
        context: z.array(z.strictObject({ question: text, answer: text })).max(2), review: z.string().min(1).max(32_000).optional(), pid: pidSchema.optional(), file: z.string().min(1).max(256).optional() }),
    z.strictObject({ action: z.literal("send"), ticket, confirm: z.literal(true) }),
    z.strictObject({ action: z.enum(["poll", "cancel"]), ticket }),
]);
const sendPhotos = z.strictObject({ action: z.literal("send"), ticket, confirm: z.literal(true), images: z.array(raster).min(1).max(MAX_IMAGES) });
const pools = new WeakMap();
function jobsFor(services) {
    let pool = pools.get(services);
    if (!pool) {
        pool = { jobs: new Map() };
        pools.set(services, pool);
    }
    return pool;
}
function closed() {
    return new PlaneError(409, "refused", { es: "La petición ha caducado o se cerró. Vuelve a prepararla.", en: "This request expired or was closed. Prepare it again." });
}
function invalid() {
    return new PlaneError(409, "refused", { es: "Revisa el tamaño del texto y quita las claves o los datos privados. Si adjuntas un archivo, elige uno de la lista actual.",
        en: "Check the message length and remove keys or private data. If attaching a file, choose one from the current list." });
}
function busy() {
    return new PlaneError(409, "busy", { es: "Ya hay una petición en curso. Espera o detén la anterior.", en: "A request is already in progress. Wait or stop it first." });
}
function off() {
    return new PlaneError(403, "forbidden", { es: "Los comandos web están desactivados en Ajustes › Agente.", en: "Web commands are disabled in Settings › Agent." });
}
function dispose(pool, j) {
    if (pool.jobs.get(j.ticket) !== j)
        return;
    pool.jobs.delete(j.ticket);
    clearTimeout(j.end);
    clearInterval(j.heartbeat);
    j.control.abort();
    delete j.data;
    delete j.response;
}
function alive(s, j) {
    return !j.control.signal.aborted && j.until > Date.now() && s.auth.hasLiveSession(j.owner) && (!j.project || s.hub.live(j.project.pid) === j.project);
}
function ttl(pool, j, ms) {
    j.until = Date.now() + ms;
    clearTimeout(j.end);
    j.end = setTimeout(() => dispose(pool, j), ms);
    j.end.unref();
}
function create(pool, owner, provider, project) {
    for (const other of pool.jobs.values()) {
        if (other.owner === owner && other.who === provider) {
            if (other.phase === "working")
                throw busy();
            dispose(pool, other);
        }
    }
    if (pool.jobs.size >= 20)
        throw busy();
    const j = { ticket: randomBytes(16).toString("hex"), owner, who: provider, control: new AbortController(),
        phase: "draft", chars: 0, until: 0, ...(project ? { project } : {}) };
    pool.jobs.set(j.ticket, j);
    ttl(pool, j, 120_000);
    return j;
}
function start(s, pool, j) {
    if ([...pool.jobs.values()].filter(q => q.phase === "working").length >= 4)
        throw busy();
    j.phase = "working";
    ttl(pool, j, 205_000);
    j.heartbeat = setInterval(() => {
        if (!alive(s, j))
            dispose(pool, j);
        else
            void s.features().then(f => { if (!f.webShell)
                dispose(pool, j); }, () => dispose(pool, j));
    }, 2000);
    j.heartbeat.unref();
}
function settle(s, pool, j) {
    clearInterval(j.heartbeat);
    delete j.data;
    if (!alive(s, j)) {
        dispose(pool, j);
        return;
    }
    if (j.phase === "working")
        j.phase = "failed";
    ttl(pool, j, 5 * 60_000);
}
function view(j) {
    return { ticket: j.ticket, phase: j.phase, who: j.who, chars: j.chars, access: j.access, response: j.response, stats: j.stats };
}
const clean = (s, p) => (v) => s.redact(p ? p.session.redact(v) : v);
async function readFile(p, path, s) {
    const files = await snapshot(p.root, undefined, "code").catch(() => undefined);
    const source = files && selectable(files, path, clean(s, p));
    if (!files || !source)
        throw invalid();
    return { path, source, identity: files.identity };
}
async function same(s, p, pick) {
    if (!pick)
        return true;
    if (!p)
        return false;
    const now = await readFile(p, pick.path, s).catch(() => undefined);
    return !!now && now.source === pick.source && now.identity === pick.identity;
}
/** A sign-in never sees the chat payload. Each authorized turn uses only its immutable preview. */
async function work(s, pool, j, images) {
    try {
        if (!j.data) {
            j.access = await beginLogin(j.who, j.control.signal);
            j.phase = j.access === "ready" ? "done" : "failed";
            return;
        }
        const { mode, packet, pick } = j.data;
        const project = j.project;
        const enabled = async () => {
            if (!alive(s, j) || !(await s.features()).webShell)
                return false;
            if (!(await same(s, project, pick))) {
                j.phase = "changed";
                return false;
            }
            return alive(s, j);
        };
        const turn = await directTurn(j.who, project?.root, packet, j.control.signal, enabled, n => { j.chars = n; }, undefined, undefined, undefined, images);
        if (turn.answer)
            await recordTurn(j.who, turn.answer);
        if (!alive(s, j))
            return;
        if (j.phase === "changed")
            return;
        j.access = turn.access;
        if (!turn.answer)
            return;
        const response = await result(mode, pick, turn.answer.text, clean(s, project));
        if (!response || !alive(s, j))
            return;
        if (!(await same(s, project, pick))) {
            j.phase = "changed";
            return;
        }
        if (turn.answer.stats)
            j.stats = turn.answer.stats;
        j.response = response;
        j.phase = "done";
    }
    catch {
        j.phase = "failed";
    }
    finally {
        settle(s, pool, j);
    }
}
async function check(s, pool, root) {
    if (!(await s.features()).webShell)
        return { codex: "disabled", claude: "disabled" };
    if (pool.checking && pool.checkingRoot !== root)
        throw busy();
    if (!pool.checking) {
        if (root)
            pool.checkingRoot = root;
        else
            delete pool.checkingRoot;
        pool.checking = (async () => ({ codex: await account("codex", root), claude: await account("claude", root) }))()
            .finally(() => { delete pool.checking; delete pool.checkingRoot; });
    }
    return pool.checking;
}
async function direct(c, withPhotos = false) {
    const confirmed = withPhotos ? requireValid(sendPhotos, c.body) : undefined;
    const request = confirmed ?? requireValid(input, c.body);
    const owner = c.session?.key;
    if (!owner)
        throw closed();
    const { services: s, res } = c;
    const pool = jobsFor(s);
    for (const other of pool.jobs.values())
        if (!alive(s, other))
            dispose(pool, other);
    if ("ticket" in request) {
        const j = pool.jobs.get(request.ticket);
        if (!j || j.owner !== owner || !alive(s, j))
            throw closed();
        if (request.action === "cancel") {
            dispose(pool, j);
            sendOk(res, { cancelled: true });
            return;
        }
        if (request.action === "send") {
            if (!(await s.features()).webShell)
                throw off();
            if (j.phase !== "draft" || !j.data || !alive(s, j) || res.destroyed)
                throw closed();
            // Tickets commit to image order and exact sanitized bytes at review time.
            // Keep only hashes until the person confirms the one-off request.
            const hashes = j.data.photoHashes;
            const images = confirmed?.images;
            if (hashes?.length !== images?.length || images && (!validImages(images) ||
                images.some((photo, i) => createHash("sha256").update(photo.data, "base64").digest("base64") !== hashes?.[i])))
                throw new PlaneError(409, "refused", {
                    es: "El envío ya no coincide con las imágenes revisadas. Vuelve a comprobarlas.",
                    en: "The images no longer match the reviewed message. Check them again.",
                });
            start(s, pool, j);
            void work(s, pool, j, images);
        }
        sendOk(res, view(j));
        return;
    }
    const pid = "pid" in request ? request.pid : undefined;
    const project = pid ? s.hub.live(pid) : undefined;
    if (pid && (!project || project.chatOnly))
        throw closed();
    if (request.action === "status") {
        sendOk(res, await check(s, pool, project?.root));
        return;
    }
    if (!(await s.features()).webShell)
        throw off();
    if (request.action === "files") {
        if (!project)
            throw closed();
        const files = await snapshot(project.root, undefined, "code").catch(() => undefined);
        if (!files || s.hub.live(project.pid) !== project)
            throw closed();
        const names = Array.from(files.files.keys()).filter(p => selectable(files, p, clean(s, project)) !== undefined).sort();
        sendOk(res, { files: names, partial: files.partial });
        return;
    }
    if (request.action === "signin") {
        if ([...pool.jobs.values()].some(j => j.who === request.who && j.phase === "working"))
            throw busy();
        if (!s.auth.hasLiveSession(owner) || res.destroyed)
            throw closed();
        const j = create(pool, owner, request.who);
        start(s, pool, j);
        void work(s, pool, j);
        sendOk(res, view(j));
        return;
    }
    if (request.file && !project || request.review && request.photoHashes)
        throw invalid();
    const pick = project && request.file ? await readFile(project, request.file, s) : undefined;
    const packet = prepare(request, pick, clean(s, project));
    if (!packet)
        throw invalid();
    if (!s.auth.hasLiveSession(owner) || res.destroyed || (project && s.hub.live(project.pid) !== project))
        throw closed();
    const j = create(pool, owner, request.who, project);
    j.data = { mode: request.mode, packet, ...(pick ? { pick } : {}), ...(request.photoHashes ? { photoHashes: request.photoHashes } : {}) };
    sendOk(res, { ticket: j.ticket, packet });
}
export const DIRECT_ROUTES = [
    { method: "POST", path: "/app/api/direct", access: "session", bodyLimit: 160 * 1024, handle: c => direct(c) },
    { method: "POST", path: "/app/api/direct-images", access: "session", bodyLimit: IMAGE_BODY_LIMIT, handle: c => direct(c, true) },
];
