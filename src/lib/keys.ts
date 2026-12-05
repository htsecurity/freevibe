import { freevibePaths } from "./paths.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "./fsx.js";

/**
 * API keys live in ~/.freevibe/keys.env (0600, folder 0700). Environment variables win
 * over the file, so CI and power users can keep using their own secret managers.
 */

const KEY_NAME = /^[A-Z][A-Z0-9_]*$/;

export type KeyMap = Readonly<Record<string, string>>;

export function parseEnvFile(text: string): KeyMap {
  const entries: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const name = withoutExport.slice(0, eq).trim();
    if (!KEY_NAME.test(name)) continue;
    entries[name] = unquote(withoutExport.slice(eq + 1).trim());
  }
  return entries;
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if (first === "'" && last === "'") return value.slice(1, -1);
    if (first === '"' && last === '"') {
      // We write values with JSON.stringify, so read escapes back the same way.
      try {
        const decoded: unknown = JSON.parse(value);
        if (typeof decoded === "string") return decoded;
      } catch {
        // Hand-written file with a stray backslash: keep the raw inner text.
      }
      return value.slice(1, -1);
    }
  }
  return value;
}

export function serializeEnvFile(keys: KeyMap): string {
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

export async function readStoredKeys(): Promise<KeyMap> {
  const text = await readTextIfExists(freevibePaths().keys);
  return text ? parseEnvFile(text) : {};
}

export async function writeStoredKeys(keys: KeyMap): Promise<void> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  await writeFileAtomic(paths.keys, serializeEnvFile(keys), 0o600);
}

export async function setStoredKey(name: string, value: string): Promise<void> {
  if (!KEY_NAME.test(name)) throw new Error(`Invalid key name: ${name}`);
  const clean = value.trim();
  if (clean.length === 0) throw new Error("Empty key");
  if (/[\r\n]/.test(clean)) throw new Error("A key cannot contain line breaks");
  const current = await readStoredKeys();
  await writeStoredKeys({ ...current, [name]: clean });
}

export async function removeStoredKey(name: string): Promise<boolean> {
  const current = await readStoredKeys();
  if (!(name in current)) return false;
  const next = Object.fromEntries(Object.entries(current).filter(([key]) => key !== name));
  await writeStoredKeys(next);
  return true;
}

export type KeySource = "env" | "file";

export interface ResolvedKey {
  value: string;
  source: KeySource;
}

/**
 * Resolves only the requested variable names: a non-empty environment variable wins over
 * the stored file. Unrelated environment variables are never read into the result.
 */
export async function resolveKeys(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<Readonly<Record<string, ResolvedKey>>> {
  const stored = await readStoredKeys();
  const out: Record<string, ResolvedKey> = {};
  for (const name of new Set(names)) {
    const fromEnv = env[name]?.trim();
    if (fromEnv) {
      out[name] = { value: fromEnv, source: "env" };
      continue;
    }
    const fromFile = stored[name]?.trim();
    if (fromFile) out[name] = { value: fromFile, source: "file" };
  }
  return out;
}

/** Shows only the first 4 and last 4 characters of a secret. */
export function maskSecret(secret: string): string {
  if (secret.length <= 10) return "•".repeat(Math.max(secret.length, 4));
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

/** Replaces every occurrence of any secret in `text` with a mask. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 8) out = out.split(secret).join("[redacted]");
  }
  return out;
}
