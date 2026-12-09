import { freevibePaths } from "./paths.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "./fsx.js";
import { withFileLock } from "./process-lock.js";
/**
 * API keys live in ~/.freevibe/keys.env (0600, folder 0700). Environment variables win
 * over the file, so CI and power users can keep using their own secret managers.
 */
const KEY_NAME = /^[A-Z][A-Z0-9_]*$/;
export function parseEnvFile(text) {
    const entries = {};
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#"))
            continue;
        const withoutExport = line.startsWith("export ") ? line.slice(7).trim() : line;
        const eq = withoutExport.indexOf("=");
        if (eq <= 0)
            continue;
        const name = withoutExport.slice(0, eq).trim();
        if (!KEY_NAME.test(name))
            continue;
        entries[name] = unquote(withoutExport.slice(eq + 1).trim());
    }
    return entries;
}
function unquote(value) {
    if (value.length >= 2) {
        const first = value[0];
        const last = value[value.length - 1];
        if (first === "'" && last === "'")
            return value.slice(1, -1);
        if (first === '"' && last === '"') {
            // We write values with JSON.stringify, so read escapes back the same way.
            try {
                const decoded = JSON.parse(value);
                if (typeof decoded === "string")
                    return decoded;
            }
            catch {
                // Hand-written file with a stray backslash: keep the raw inner text.
            }
            return value.slice(1, -1);
        }
    }
    return value;
}
export function serializeEnvFile(keys) {
    const header = [
        "# freevibe API keys. Keep this file private: it is readable only by your user (0600).",
        "# Never commit it or paste it anywhere. Remove a key with: freevibe keys remove <provider>",
        "",
    ];
    const lines = Object.keys(keys)
        .sort()
        .map((name) => `${name}=${JSON.stringify(keys[name])}`);
    return [...header, ...lines, ""].join("\n");
}
export async function readStoredKeys() {
    const text = await readTextIfExists(freevibePaths().keys);
    return text ? parseEnvFile(text) : {};
}
export async function writeStoredKeys(keys) {
    const paths = freevibePaths();
    await ensureDir(paths.home, 0o700);
    await writeFileAtomic(paths.keys, serializeEnvFile(keys), 0o600);
}
/**
 * Read-modify-write of keys.env under a cross-process lock (the TUI, the web daemon and the CLI all
 * write it). `change` returns the new map, or `undefined` to leave the file as it is. Not reentrant.
 */
export async function updateStoredKeys(change) {
    const paths = freevibePaths();
    await ensureDir(paths.home, 0o700);
    await withFileLock(paths.keys, async () => {
        const next = change(await readStoredKeys());
        if (next !== undefined)
            await writeStoredKeys(next);
    });
}
export async function setStoredKey(name, value) {
    if (!KEY_NAME.test(name))
        throw new Error(`Invalid key name: ${name}`);
    const clean = value.trim();
    if (clean.length === 0)
        throw new Error("Empty key");
    if (/[\r\n]/.test(clean))
        throw new Error("A key cannot contain line breaks");
    await updateStoredKeys((current) => ({ ...current, [name]: clean }));
}
export async function removeStoredKey(name) {
    let removed = false;
    await updateStoredKeys((current) => {
        removed = name in current;
        return removed ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== name)) : undefined;
    });
    return removed;
}
/**
 * Resolves only the requested variable names: a non-empty environment variable wins over
 * the stored file. Unrelated environment variables are never read into the result.
 */
export async function resolveKeys(names, env = process.env) {
    const stored = await readStoredKeys();
    const out = {};
    for (const name of new Set(names)) {
        const fromEnv = env[name]?.trim();
        if (fromEnv) {
            out[name] = { value: fromEnv, source: "env" };
            continue;
        }
        const fromFile = stored[name]?.trim();
        if (fromFile)
            out[name] = { value: fromFile, source: "file" };
    }
    return out;
}
/** Shows only the first 4 and last 4 characters of a secret. */
export function maskSecret(secret) {
    if (secret.length <= 10)
        return "•".repeat(Math.max(secret.length, 4));
    return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}
/** Replaces every occurrence of any secret in `text` with a mask. */
export function redactSecrets(text, secrets) {
    let out = text;
    for (const secret of secrets) {
        if (secret.length >= 8)
            out = out.split(secret).join("[redacted]");
    }
    return out;
}
