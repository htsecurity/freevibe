import { randomBytes } from "node:crypto";
import { z } from "zod";
import { closestName } from "./edit-distance.js";
import { tr } from "./lang.js";
import { freevibePaths } from "./paths.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "./fsx.js";
import { loopbackHost, type LoopbackIp } from "./loopback.js";
import { withFileLock } from "./process-lock.js";
import { modelTagSchema, routeCandidateSchema, type Localized } from "../catalog/schema.js";

export const DEFAULT_PORT = 4141;
export const DEFAULT_HOST = "127.0.0.1";

export const customModelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).optional(),
  tags: z.array(modelTagSchema).default(["coder", "tools"]),
});

/** As stored in config.json. Loading stays tolerant of entries saved before D23; runtime.ts refuses them. */
const storedCustomProviderSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  protocol: z.enum(["openai", "anthropic"]).default("openai"),
  baseUrl: z.string().regex(/^https?:\/\/\S+$/),
  keyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  tier: z.enum(["free", "paid", "hybrid", "local"]).default("paid"),
  models: z.array(customModelSchema).min(1),
});
export type CustomProviderConfig = z.infer<typeof storedCustomProviderSchema>;

export type CustomBaseUrlProblem = "invalid" | "local-needs-loopback" | "needs-https";

/**
 * D23: tier `local` needs a loopback URL (127.0.0.1, ::1, localhost), and any other URL must be https
 * (http only on loopback), so a remote endpoint is never treated as local (free and private), and no
 * key travels in clear text over a network.
 */
export function customBaseUrlProblem(baseUrl: string, tier: CustomProviderConfig["tier"]): CustomBaseUrlProblem | undefined {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return "invalid";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "invalid";
  const loopback = loopbackHost(url) !== undefined;
  if (tier === "local" && !loopback) return "local-needs-loopback";
  if (!loopback && url.protocol !== "https:") return "needs-https";
  return undefined;
}

/** What the connect flows tell the user (es/en) when D23 refuses a base URL. */
export const CUSTOM_BASE_URL_MESSAGES: Readonly<Record<CustomBaseUrlProblem, { readonly en: string; readonly es: string }>> = {
  invalid: { en: "Base URL must start with http:// or https://", es: "La Base URL debe empezar por http:// o https://" },
  "local-needs-loopback": {
    en: "A local server must use an address on this computer (127.0.0.1, ::1 or localhost).",
    es: "Un servidor local tiene que usar una dirección de este ordenador (127.0.0.1, ::1 o localhost).",
  },
  "needs-https": {
    en: "Base URL must start with https:// (http:// only for 127.0.0.1, ::1 or localhost).",
    es: "La Base URL debe empezar por https:// (http:// solo para 127.0.0.1, ::1 o localhost).",
  },
};

const BASE_URL_PROBLEM_TEXT: Readonly<Record<CustomBaseUrlProblem, string>> = {
  invalid: "baseUrl must be an http(s) URL",
  "local-needs-loopback": "a local provider needs a 127.0.0.1, ::1 or localhost URL",
  "needs-https": "baseUrl must use https:// (http:// only on 127.0.0.1, ::1 or localhost)",
};

/** A new custom provider (the /apis flow, `freevibe connect`, the web form): D23 applies. */
export const customProviderSchema = storedCustomProviderSchema.superRefine((value, ctx) => {
  const problem = customBaseUrlProblem(value.baseUrl, value.tier);
  if (problem) ctx.addIssue({ code: "custom", path: ["baseUrl"], message: BASE_URL_PROBLEM_TEXT[problem] });
});

export const userConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).default(DEFAULT_PORT),
  /** Only loopback addresses are accepted: the gateway spends your quotas. */
  host: z.enum(["127.0.0.1", "::1", "localhost"]).default(DEFAULT_HOST),
  /** Local token every tool sends as its "API key" to talk to the gateway. */
  token: z.string().min(20),
  /** Extra browser origins allowed to call the gateway (e.g. a web IDE you run locally). */
  allowedOrigins: z.array(z.url()).default([]),
  /** Per-alias candidate lists that replace the catalog defaults. */
  routes: z.record(z.string(), z.array(routeCandidateSchema).min(1)).default({}),
  disabledProviders: z.array(z.string()).default([]),
  /** User-connected custom OpenAI/Anthropic compatible APIs. */
  customProviders: z.array(storedCustomProviderSchema).default([]),
  /** Ollama model used for `@local` route candidates. Detected by `freevibe setup`. */
  localModel: z.string().min(1).optional(),
  maxAttempts: z.number().int().min(1).max(10).default(5),
  lang: z.enum(["es", "en"]).optional(),
  /**
   * D13: put the gateway token in `GET /` for the legacy pages. Off by default: with the app plane mounted
   * (serve, start) the page gets it from the app session instead, so another user cannot read it.
   */
  dashboardTokenInPage: z.boolean().default(false),
});
export type UserConfig = z.infer<typeof userConfigSchema>;

export function newToken(): string {
  return `fv-local-${randomBytes(24).toString("base64url")}`;
}

/** config.json could not be used. The message is in the user's language, names the file and says what to do. */
export class ConfigFileError extends Error {
  /** `text` is the message in both languages (doctor's web view picks its own). */
  constructor(readonly text: Localized, readonly file: string) {
    super(tr(text));
    this.name = "ConfigFileError";
  }
}

const CONFIG_COPY = {
  notJson: { en: "{file} is not valid JSON. Fix it or delete it to start over.", es: "{file} no es JSON válido. Corrígelo o bórralo para empezar de cero." },
  invalid: {
    en: "{file} has a setting freevibe cannot use ({issues}). Fix that line, or delete the file and freevibe will create a new one.",
    es: "{file} tiene un ajuste que freevibe no puede usar ({issues}). Corrige esa línea, o borra el archivo y freevibe creará uno nuevo.",
  },
  unknown: { en: "Unknown setting «{k}» in config.json.", es: "Ajuste desconocido «{k}» en config.json." },
  unknownClose: { en: "Unknown setting «{k}» in config.json. Did you mean «{s}»?", es: "Ajuste desconocido «{k}» en config.json. ¿Quisiste decir «{s}»?" },
} as const;

const fill = (text: string, values: Readonly<Record<string, string>>): string => text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
const fillBoth = (text: Localized, en: Readonly<Record<string, string>>, es: Readonly<Record<string, string>> = en): Localized => ({ en: fill(text.en, en), es: fill(text.es, es) });

const KNOWN_KEYS: readonly string[] = Object.keys(userConfigSchema.shape);
/** A key name is shown as typed, minus anything that is not a plain printable character, and never long. */
const shownKey = (key: string): string => key.replace(/[^\p{L}\p{N}_.\-$ ]/gu, "?").slice(0, 40);
/** Most edits a misspelled key may be from a real one to get a suggestion. */
const MAX_KEY_DISTANCE = 2;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseJson(file: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ConfigFileError(fillBoth(CONFIG_COPY.notJson, { file }), file);
  }
}

/** The top-level keys of a config.json text that freevibe does not know (a typo such as `maxAtempts`); [] for a broken file. */
export function unknownConfigKeys(text: string): readonly string[] {
  try {
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? Object.keys(raw).filter((key) => !KNOWN_KEYS.includes(key)) : [];
  } catch {
    return [];
  }
}

/** One line per unknown key, in both languages, with the closest real key when one is near. */
export function unknownConfigKeyTexts(text: string): readonly Localized[] {
  return unknownConfigKeys(text).map((key) => {
    const close = closestName(key, KNOWN_KEYS, MAX_KEY_DISTANCE);
    return close === undefined ? fillBoth(CONFIG_COPY.unknown, { k: shownKey(key) }) : fillBoth(CONFIG_COPY.unknownClose, { k: shownKey(key), s: close });
  });
}

/** unknownConfigKeyTexts in the user's language. */
export function unknownConfigKeyNotes(text: string): readonly string[] {
  return unknownConfigKeyTexts(text).map(tr);
}

/** The notes for the saved config.json (doctor and the app's start), in both languages; [] when there is no file. */
export async function configFileTexts(): Promise<readonly Localized[]> {
  const text = await readTextIfExists(freevibePaths().config);
  return text === undefined ? [] : unknownConfigKeyTexts(text);
}

/** configFileTexts in the user's language. */
export async function configFileNotes(): Promise<readonly string[]> {
  return (await configFileTexts()).map(tr);
}

/** A config.json that is a JSON object with no `token` at all (a hand-written file with only, say, a port). */
function lacksToken(raw: unknown): raw is Record<string, unknown> {
  return isRecord(raw) && raw.token === undefined;
}

const issueList = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");

function parseConfigValue(file: string, raw: unknown): UserConfig {
  const parsed = userConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const spanish = userConfigSchema.safeParse(raw, { error: z.locales.es().localeError });
  throw new ConfigFileError(fillBoth(CONFIG_COPY.invalid, { file, issues: issueList(parsed.error) }, { file, issues: issueList(spanish.error ?? parsed.error) }), file);
}

function parseConfigText(file: string, text: string): UserConfig {
  return parseConfigValue(file, parseJson(file, text));
}

/**
 * The saved config, or a fresh one (new local token) when there is no file yet. A hand-written file
 * without a token gets a new one and keeps everything else. Call under the lock.
 */
async function readOrCreate(): Promise<UserConfig> {
  const paths = freevibePaths();
  const text = await readTextIfExists(paths.config);
  if (text === undefined) {
    const fresh = userConfigSchema.parse({ token: newToken() });
    await saveConfig(fresh);
    return fresh;
  }
  const raw = parseJson(paths.config, text);
  if (!lacksToken(raw)) return parseConfigValue(paths.config, raw);
  const completed = parseConfigValue(paths.config, { ...raw, token: newToken() });
  await saveConfig(completed);
  return completed;
}

/** Runs `fn` holding config.json's cross-process lock (the TUI, the web daemon and the CLI all write it). */
async function withConfigLock<T>(fn: () => Promise<T>): Promise<T> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  return withFileLock(paths.config, fn);
}

/**
 * Loads ~/.freevibe/config.json, creating it with a fresh local token on first use. The creation runs
 * under the config lock, so two processes starting at once agree on one token.
 */
export async function loadConfig(): Promise<UserConfig> {
  const paths = freevibePaths();
  const text = await readTextIfExists(paths.config);
  if (text !== undefined && !lacksToken(parseJson(paths.config, text))) return parseConfigText(paths.config, text);
  return withConfigLock(readOrCreate);
}

export async function saveConfig(config: UserConfig): Promise<void> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  await writeFileAtomic(paths.config, `${JSON.stringify({ ...(await unknownSavedEntries(paths.config)), ...config }, null, 2)}\n`, 0o600);
}

/** Keys of the saved file that freevibe does not know: kept on save, so a typo or a newer version's setting is not erased. */
async function unknownSavedEntries(file: string): Promise<Record<string, unknown>> {
  const text = await readTextIfExists(file);
  if (text === undefined) return {};
  try {
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter(([key]) => !KNOWN_KEYS.includes(key))) : {};
  } catch {
    return {};
  }
}

/** Applies `patch` to the latest saved config under the cross-process lock. */
export function updateConfig(patch: Partial<UserConfig>): Promise<UserConfig> {
  return withConfigLock(async () => {
    const next = userConfigSchema.parse({ ...(await readOrCreate()), ...patch });
    await saveConfig(next);
    return next;
  });
}

/**
 * Runs `change` on the latest saved config, read under the cross-process lock, and saves its result. Use
 * it when the new value depends on the old one (adding to a list), so a change another process saved
 * meanwhile is kept.
 */
export function updateConfigWith(change: (current: UserConfig) => UserConfig): Promise<UserConfig> {
  return withConfigLock(async () => {
    const next = userConfigSchema.parse(change(await readOrCreate()));
    await saveConfig(next);
    return next;
  });
}

/** The loopback address to bind: a saved `localhost` is read as 127.0.0.1, without rewriting the file (D29). */
export function bindHost(config: Pick<UserConfig, "host">): LoopbackIp {
  return config.host === "::1" ? "::1" : "127.0.0.1";
}

/**
 * The canonical origin (D29): the bound IP literal, never a host name. Every URL the CLI prints or opens
 * for the dashboard and the app uses it.
 */
export function appOrigin(config: Pick<UserConfig, "host" | "port">): string {
  const host = bindHost(config);
  return `http://${host === "::1" ? "[::1]" : host}:${config.port}`;
}

export function gatewayBaseUrl(config: Pick<UserConfig, "host" | "port">): string {
  return `${appOrigin(config)}/v1`;
}
