import { randomBytes } from "node:crypto";
import { z } from "zod";
import { freevibePaths } from "./paths.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "./fsx.js";
import { modelTagSchema, routeCandidateSchema } from "../catalog/schema.js";

export const DEFAULT_PORT = 4141;
export const DEFAULT_HOST = "127.0.0.1";

export const customModelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).optional(),
  tags: z.array(modelTagSchema).default(["coder", "tools"]),
});

export const customProviderSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  protocol: z.enum(["openai", "anthropic"]).default("openai"),
  baseUrl: z.string().regex(/^https?:\/\/\S+$/),
  keyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  tier: z.enum(["free", "paid", "hybrid", "local"]).default("paid"),
  models: z.array(customModelSchema).min(1),
});
export type CustomProviderConfig = z.infer<typeof customProviderSchema>;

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
  customProviders: z.array(customProviderSchema).default([]),
  /** Ollama model used for `@local` route candidates. Detected by `freevibe setup`. */
  localModel: z.string().min(1).optional(),
  maxAttempts: z.number().int().min(1).max(10).default(5),
  lang: z.enum(["es", "en"]).optional(),
});
export type UserConfig = z.infer<typeof userConfigSchema>;

export function newToken(): string {
  return `fv-local-${randomBytes(24).toString("base64url")}`;
}

/** Loads ~/.freevibe/config.json, creating it with a fresh local token on first use. */
export async function loadConfig(): Promise<UserConfig> {
  const paths = freevibePaths();
  const text = await readTextIfExists(paths.config);
  if (text === undefined) {
    const fresh = userConfigSchema.parse({ token: newToken() });
    await saveConfig(fresh);
    return fresh;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${paths.config} is not valid JSON. Fix it or delete it to start over.`);
  }
  const parsed = userConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`${paths.config} has invalid settings: ${issues.join("; ")}`);
  }
  return parsed.data;
}

export async function saveConfig(config: UserConfig): Promise<void> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  await writeFileAtomic(paths.config, `${JSON.stringify(config, null, 2)}\n`, 0o600);
}

export async function updateConfig(patch: Partial<UserConfig>): Promise<UserConfig> {
  const current = await loadConfig();
  const next = userConfigSchema.parse({ ...current, ...patch });
  await saveConfig(next);
  return next;
}

export function gatewayBaseUrl(config: Pick<UserConfig, "host" | "port">): string {
  const host = config.host === "::1" ? "[::1]" : config.host;
  return `http://${host}:${config.port}/v1`;
}
