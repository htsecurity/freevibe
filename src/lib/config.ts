import { randomBytes } from "node:crypto";
import { z } from "zod";
import { freevibePaths } from "./paths.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "./fsx.js";
import { loopbackHost, type LoopbackIp } from "./loopback.js";
import { withFileLock } from "./process-lock.js";
import { modelTagSchema, routeCandidateSchema } from "../catalog/schema.js";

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

function parseConfigText(file: string, text: string): UserConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON. Fix it or delete it to start over.`);
  }
  const parsed = userConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`${file} has invalid settings: ${issues.join("; ")}`);
  }
  return parsed.data;
}

/** The saved config, or a fresh one (new local token) when there is no file yet. Call under the lock. */
async function readOrCreate(): Promise<UserConfig> {
  const paths = freevibePaths();
  const text = await readTextIfExists(paths.config);
  if (text !== undefined) return parseConfigText(paths.config, text);
  const fresh = userConfigSchema.parse({ token: newToken() });
  await saveConfig(fresh);
  return fresh;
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
  if (text !== undefined) return parseConfigText(paths.config, text);
  return withConfigLock(readOrCreate);
}

export async function saveConfig(config: UserConfig): Promise<void> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  await writeFileAtomic(paths.config, `${JSON.stringify(config, null, 2)}\n`, 0o600);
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
