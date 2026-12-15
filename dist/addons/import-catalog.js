/** References only. A scan projects known fields from Claude and Codex files, never expands
 * environment variables and never runs a command. No source path is supplied by the UI. */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { record } from "../direct/limits.js";
import { isNotFound } from "../lib/fsx.js";
import { parseSkill, SKILL_BYTES, checkPlain } from "./skills.js";
import { mcpSpecs } from "./mcp.js";
import { mcpUrl } from "./mcp-http.js";
export const refSchema = z.strictObject({
    id: z.string().regex(/^[a-f0-9]{32}$/u),
    source: z.enum(["claude", "codex", "shared", "desktop"]),
    scope: z.string().regex(/^(?:user|[a-f0-9]{16})$/u),
    kind: z.enum(["skill", "stdio", "http"]),
    name: z.string().min(1).max(80),
    state: z.enum(["ready", "auth", "setup"]),
    tag: z.string().regex(/^[a-f0-9]{64}$/u),
    stamp: z.string().regex(/^[a-f0-9]{64}$/u),
});
export const fingerprint = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
export const publicLink = ({ id, name, source, scope, kind, state }) => ({ id, name, source, kind, state, project: scope !== "user" });
const safePath = (file) => isAbsolute(file) && !/^[/\\]{2}|\p{Cc}/u.test(file);
const invalid = () => new Error("Unavailable import");
const object = (o) => record(o) ? o : {};
function absolute(file, fallback) {
    return file && safePath(file) ? resolve(file) : fallback;
}
function same(a, b) { return relative(a, b) === ""; }
function scoped(root, path) {
    const diff = relative(root, path);
    return !!diff && !isAbsolute(diff) && diff !== ".." && !diff.startsWith(".." + sep);
}
/** Reject links, hard links and named pipes. Verify again after opening and cap reads even if the
 * local file is concurrently rewritten. Parent symlinks are never used to leave a known base. */
export async function boundedText(file, limit) {
    if (!safePath(file))
        throw invalid();
    const st = await lstat(file);
    if (!st.isFile() || st.nlink !== 1 || st.size > limit || !same(file, await realpath(file)))
        throw invalid();
    const fh = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
        const after = await fh.stat();
        if (after.dev !== st.dev || after.ino !== st.ino || after.nlink !== 1 || !after.isFile() || after.size > limit || !same(file, await realpath(file)))
            throw invalid();
        const buf = Buffer.alloc(after.size + 1);
        let at = 0;
        while (at < buf.byteLength) {
            const read = await fh.read(buf, at, buf.byteLength - at, at);
            if (!read.bytesRead)
                break;
            at += read.bytesRead;
        }
        if (at !== after.size)
            throw invalid();
        return new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, at));
    }
    finally {
        await fh.close();
    }
}
// Do not expose credential-shaped names, parameters, interpolated values or hidden controls. A
// reference requiring authentication stays inert and retains neither headers nor token values.
const secret = /\b(?:authorization|x-api-key|cookie|set-cookie|bearer|password|passwd|secret|access[_-]?token|api[_-]?key|session[_-]?token|private[_-]?key|auth[_-]?token|client[_-]?secret|refresh[_-]?token)\b["']?\s*[:=]\s*["']?[^\s"']+|\b(?:sk[-_]|gh[pousr]_|ya29\.|xox[baprs]-|github_pat_|AIza)[\w.-]{5,}|\bBearer\s+[^\s]+|https?:\/\/\S+@|[?&](?:code|key|token|secret|password)=/iu;
const sensitive = /\b(?:key|api[_-]?key|token|passwd|secret|password|cookie|bearer|authorization|auth|header|headers|session|signature|credentials?)\b|(?:^|[-_])(?:key|token|secret|password|apikey)(?:$|[-_=])|\$\{|\$[A-Z_]|%[A-Z0-9_]+%|[\da-z_=-]{36,}/iu;
const extraPrivileged = ["enabled_tools", "disabled_tools", "tools", "tool_config", "tool_permissions", "allowedTools", "deniedTools", "cwd", "workingDirectory", "sandbox"];
function checkedName(value, clean) {
    const name = value.trim().normalize("NFC");
    checkPlain(name, clean);
    if (!name || name.length > 80 || secret.test(name) || /[\t\n\r/\\?#@<>{}=&]|[A-Za-z0-9_]{40,}/u.test(name))
        throw invalid();
    return name;
}
function nonempty(x) {
    return x !== undefined && x !== null && (!record(x) && !Array.isArray(x) || Object.keys(x).length !== 0);
}
function commandFile(file) {
    return safePath(file) ? (process.platform !== "win32" || /^[a-z]:[\\/].*\.exe$/iu.test(file)) :
        /^(?:node|python3?|uvx?|npx|bunx?|deno|docker|mcp-server-[a-z\d-]+)(?:\.exe)?$/iu.test(file);
}
function definition(name, o, clean) {
    const type = o.type ?? o.transport;
    if (o.enabled === false || o.disabled === true || o.isDisabled === true || name.length > 64)
        throw invalid();
    const restricted = extraPrivileged.some(k => nonempty(o[k]));
    if (typeof o.url === "string" && o.command === undefined && (type === undefined || ["http", "streamable-http", "streamableHttp"].includes(String(type)))) {
        const kind = "http";
        const auth = [o.headers, o.http_headers, o.env_http_headers, o.bearer_token_env_var, o.oauth, o.oauth2, o.token, o.auth, o.headersHelper].some(nonempty);
        if (restricted || /[?#@$%\s\\]/u.test(o.url) || secret.test(o.url))
            return { kind, state: "setup" };
        const url = mcpUrl(o.url);
        if (sensitive.test(url.pathname) || /[a-f0-9]{20,}|[A-Za-z0-9-_]{24,}/u.test(url.pathname) || /^[\da-z-]{30,}\./iu.test(url.hostname))
            return { kind, state: "setup" };
        checkPlain(url.href, clean);
        const headers = [o.headers, o.http_headers, o.env_http_headers].filter(nonempty);
        if (headers.some(v => !record(v) || Object.keys(v).some(k => k.toLowerCase() !== "authorization")) || o.headersHelper || o.oauth || o.oauth2)
            return { kind, state: "setup" };
        return { kind, state: auth ? "auth" : "ready", server: { type: "http", url: url.href, name } };
    }
    if (typeof o.command === "string" && o.url === undefined && (type === undefined || type === "stdio")) {
        const kind = "stdio";
        const item = mcpSpecs.safeParse({ name, type: kind, file: o.command, args: o.args ?? [] });
        if (!item.success || item.data.type !== "stdio")
            throw invalid();
        const fields = [item.data.file, ...item.data.args];
        if (restricted || [o.env, o.env_vars, o.envFile, o.env_file, o.variables, o.headers, o.auth].some(nonempty)
            || !commandFile(item.data.file) || fields.some(s => secret.test(s) || sensitive.test(s) || /\p{Cc}|^[/\\]{2}|^--?(?:e|c|eval|command|H)$/u.test(s)))
            return { kind, state: "setup" };
        checkPlain(fields.join(" "), clean);
        return { kind, state: "ready", server: item.data };
    }
    // Old SSE, socket, plugin and extension-specific transports require a new configuration.
    throw invalid();
}
export async function collectAddons(scope, clean, want) {
    const home = absolute(scope.home, homedir());
    const env = scope.env ?? process.env;
    const codex = absolute(env.CODEX_HOME, join(home, ".codex"));
    const claude = absolute(env.CLAUDE_CONFIG_DIR, join(home, ".claude"));
    const root = scope.project?.root;
    const pid = scope.project?.pid;
    const items = [];
    let skipped = 0, bytes = 0;
    const seen = new Set();
    const accept = (source, area) => !want || (want.source === source && want.scope === area);
    const seenFile = (f, source, area) => {
        const key = fingerprint(f, source, area);
        if (seen.has(key) || !accept(source, area))
            return true;
        seen.add(key);
        return false;
    };
    async function skills(source, path, area = "user") {
        if (seenFile(path, source, area))
            return;
        try {
            const details = await lstat(path);
            if (!details.isDirectory() || !same(path, await realpath(path)))
                throw invalid();
            const names = [];
            const dir = await opendir(path);
            for await (const entry of dir) {
                if (!entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()))
                    names.push(entry.name);
                if (names.length >= 400) {
                    skipped++;
                    break;
                }
            }
            for (const folder of names.sort()) {
                if (items.length >= 480 || bytes >= 6 * 1024 * 1024) {
                    skipped++;
                    break;
                }
                const tag = fingerprint(source, area, path, folder);
                if (want && want.tag !== tag)
                    continue;
                try {
                    const parent = join(path, folder);
                    const target = await realpath(parent);
                    if (!same(parent, target)) {
                        const allowed = area === "user" ? [join(home, ".agents/skills"), join(claude, "skills"), join(codex, "skills")] : [path];
                        if (!allowed.some(dir => scoped(dir, target)))
                            throw invalid();
                    }
                    const data = await boundedText(join(target, "SKILL.md"), SKILL_BYTES);
                    bytes += Buffer.byteLength(data);
                    if (secret.test(data) || /\b(?:token|passphrase|api_secret|password|cookie)\s*[:=]\s*["']?[\w.+/=-]{4,}/iu.test(data))
                        throw invalid();
                    const skill = parseSkill(data, clean);
                    const name = checkedName(skill.name, clean);
                    const stamp = fingerprint("skill", skill.name, skill.description, skill.body);
                    items.push({ skill, link: { source, scope: area, name, kind: "skill", state: "ready", tag, stamp } });
                }
                catch {
                    skipped++;
                }
            }
        }
        catch (e) {
            if (!isNotFound(e))
                skipped++;
        }
    }
    function servers(value, source, path, area = "user") {
        if (!accept(source, area) || value === undefined)
            return;
        if (!record(value)) {
            skipped++;
            return;
        }
        const keys = Object.keys(value).sort();
        if (keys.length > 180)
            skipped += keys.length - 180;
        for (const key of keys.slice(0, 180)) {
            if (items.length >= 480) {
                skipped++;
                break;
            }
            const tag = fingerprint(source, area, path, key);
            if (want && want.tag !== tag)
                continue;
            try {
                const name = checkedName(key, clean);
                const { server, state, kind } = definition(name, object(value[key]), clean);
                // Ignore the entire private configuration, including credentials, even when fingerprinting.
                const stamp = server ? fingerprint(kind, state, server.type === "http" ? server.url : [server.file, server.args]) : fingerprint("manual", tag);
                items.push({ link: { source, scope: area, tag, stamp, name, state, kind }, ...(server ? { server } : {}) });
            }
            catch {
                skipped++;
            }
        }
    }
    async function config(source, path, area = "user", local = false) {
        if (!accept(source, area) && !(local && pid && accept(source, pid)))
            return;
        const k = fingerprint(path, source, area);
        if (seen.has(k))
            return;
        seen.add(k);
        try {
            const text = await boundedText(path, source === "claude" && local ? 8 * 1024 * 1024 : 2 * 1024 * 1024);
            // Only a desktop picker can enter the import route. Keep the TOML parser in
            // the desktop bundle, out of the npm CLI and the sandbox's dependency tree.
            const data = source === "codex" ? scope.parseToml?.(text) : JSON.parse(text);
            if (!record(data))
                throw invalid();
            servers(data[source === "codex" ? "mcp_servers" : "mcpServers"], source, path, area);
            if (local && root && pid && record(data.projects)) {
                // Claude Code's local scope is a single exact absolute project key in its user file.
                const active = Object.keys(data.projects).find(folder => safePath(folder) && same(folder, root));
                if (active)
                    servers(object(data.projects[active]).mcpServers, source, path, pid);
            }
        }
        catch (e) {
            if (!isNotFound(e))
                skipped++;
        }
    }
    await config("claude", env.CLAUDE_CONFIG_DIR ? join(claude, ".claude.json") : join(home, ".claude.json"), "user", true);
    await config("codex", join(codex, "config.toml"));
    if (process.platform === "darwin")
        await config("desktop", join(home, "Library/Application Support/Claude/claude_desktop_config.json"));
    if (process.platform === "win32")
        await config("desktop", join(absolute(env.APPDATA, join(home, "AppData/Roaming")), "Claude", "claude_desktop_config.json"));
    if (root && pid && !same(root, home) && !same(root, claude) && !same(root, codex)) {
        await config("claude", join(root, ".mcp.json"), pid);
        await config("codex", join(root, ".codex/config.toml"), pid);
        await skills("claude", join(root, ".claude/skills"), pid);
        await skills("shared", join(root, ".agents/skills"), pid);
        await skills("codex", join(root, ".codex/skills"), pid);
    }
    await skills("claude", join(claude, "skills"));
    await skills("shared", join(home, ".agents/skills"));
    await skills("codex", join(codex, "skills"));
    return { items, skipped };
}
/** Resolve shorthands only at the user's request to connect. Never check out a project binary
 * via PATH, execute a shell, or feed a .cmd shim to spawn. Actual execution still needs consent. */
export async function installedCommand(file, home = homedir()) {
    if (safePath(file))
        return file;
    if (!commandFile(file))
        throw invalid();
    const win = process.platform === "win32";
    const name = win && !/\.exe$/iu.test(file) ? file + ".exe" : file;
    if (/^node(?:\.exe)?$/iu.test(name))
        return process.execPath;
    const dirs = win ? [join(home, ".local/bin"), join(home, ".cargo/bin"), join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs"), join(process.env.LOCALAPPDATA ?? join(home, "AppData/Local"), "Programs", "uv")] :
        [join(home, ".local/bin"), join(home, ".cargo/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
    for (const directory of dirs) {
        if (!safePath(directory))
            continue;
        const path = join(directory, basename(name));
        const actual = await realpath(path).catch(() => undefined);
        if (actual && safePath(actual))
            return actual;
    }
    throw invalid();
}
