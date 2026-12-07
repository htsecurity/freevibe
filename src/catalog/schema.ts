import { z } from "zod";
import { hasNoControl, hasNoControlExceptNewline } from "../lib/sanitize.js";

/**
 * The catalog is the single source of truth for providers, routes and the free-tools list.
 * Every number in it carries a source URL and a verification date. It is validated with
 * these schemas when loaded, both from the bundled files and from `freevibe update`.
 */

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/** Catalog text is printed to terminals and may come from `freevibe update`: no control characters. */
const text = z.string().min(1).refine(hasNoControlExceptNewline, "control characters are not allowed");
const label = z.string().min(1).refine(hasNoControl, "control characters are not allowed");

export const localizedSchema = z.object({
  en: text,
  es: text,
});
export type Localized = z.infer<typeof localizedSchema>;

const confidenceSchema = z.enum(["high", "medium", "low"]);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
/** Links are opened in the browser and printed: HTTPS only, no control characters. */
const httpsUrl = z.url({ protocol: /^https$/ }).refine(hasNoControl, "control characters are not allowed");
const sourcesSchema = z.array(httpsUrl).min(1);
/** API endpoints may be plain HTTP (a local Ollama) and may hold {ENV_NAME} placeholders. */
const endpointUrl = z.string().regex(/^https?:\/\/\S+$/).refine(hasNoControl, "control characters are not allowed");

export const modelTagSchema = z.enum([
  "coder",
  "fast",
  "reasoning",
  "vision",
  "tools",
  "long-context",
]);
export type ModelTag = z.infer<typeof modelTagSchema>;

/**
 * Spec §8.1. A free quota as the provider publishes it. Display-only: freevibe never blocks a
 * request because of it. An unpublished number has no entry (shown as unknown, never guessed).
 */
const quotaResetSchema = z.discriminatedUnion("kind", [
  /** Resets at midnight (day) or on the 1st (month) in this time zone. */
  z.object({ kind: z.literal("calendar"), timeZone: z.enum(["UTC", "America/Los_Angeles"]) }),
  z.object({ kind: z.literal("rolling") }),
  z.object({ kind: z.literal("unspecified") }),
]);
export type QuotaReset = z.infer<typeof quotaResetSchema>;

export const quotaSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    unit: z.enum(["requests", "tokens", "input-tokens", "output-tokens", "neurons", "calls"]),
    limit: z.number().int().positive(),
    window: z.enum(["minute", "hour", "day", "month"]),
    reset: quotaResetSchema,
    /** Anything but "key" means other traffic (same account, organisation or network) spends it too. */
    scope: z.enum(["key", "account", "organization", "project", "ip"]),
    counter: z.enum(["each-model", "shared"]),
    /** Absent: every free model of the provider. */
    models: z.array(label).optional(),
    /** e.g. Kilo's anonymous limit applies only without a key. */
    keyState: z.enum(["any", "without-key", "with-key"]).default("any"),
    /** A condition only a human can check: the quota is shown as text, never as a fraction. */
    condition: localizedSchema.optional(),
    basis: z.enum(["official-docs", "official-staff"]),
    sources: sourcesSchema,
    verifiedAt: isoDate,
    confidence: confidenceSchema,
  })
  .refine((quota) => quota.basis !== "official-staff" || quota.confidence !== "high", {
    message: "a number only posted by staff cannot have high confidence",
  });
export type Quota = z.infer<typeof quotaSchema>;

const quotasSchema = z
  .array(quotaSchema)
  .default([])
  .refine((quotas) => new Set(quotas.map((quota) => quota.id)).size === quotas.length, {
    message: "duplicate quota id",
  });

/**
 * Which built-in parser reads live usage for a provider. Enums only: a downloaded catalog never
 * supplies header names, URLs or patterns, and `pin.ts` keeps the bundled value anyway.
 */
export const liveUsageSchema = z.object({
  headers: z.enum(["groq-ratelimit", "openrouter-429"]).optional(),
  keyInfo: z.enum(["openrouter-key"]).optional(),
  errorBody: z.enum(["google-rpc", "zai-code", "cloudflare-code", "kilo"]).optional(),
});
export type LiveUsage = z.infer<typeof liveUsageSchema>;

/** What one model costs out of a compute budget (Cloudflare neurons). */
export const modelCostSchema = z.object({
  unit: z.literal("neurons"),
  perMillionInput: z.number().nonnegative(),
  perMillionOutput: z.number().nonnegative(),
  perMillionCachedInput: z.number().nonnegative().optional(),
  sources: sourcesSchema,
  verifiedAt: isoDate,
});
export type ModelCost = z.infer<typeof modelCostSchema>;

export const providerModelSchema = z.object({
  id: label,
  label: label.optional(),
  tags: z.array(modelTagSchema).default([]),
  context: z.number().int().positive().optional(),
  limits: label.optional(),
  cost: modelCostSchema.optional(),
});
export type ProviderModel = z.infer<typeof providerModelSchema>;

export const extraEnvSchema = z.object({
  name: z.string().regex(ENV_NAME),
  label: localizedSchema,
  secret: z.boolean().default(false),
});

export const providerSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: label,
  kind: z.enum(["cloud", "local"]),
  /** Wire protocol: standard OpenAI chat/completions or native Anthropic /v1/messages. */
  protocol: z.enum(["openai", "anthropic"]).default("openai"),
  /** Pricing/tier category for planning & advisor selection. */
  tier: z.enum(["free", "paid", "hybrid", "local"]).default("free"),
  /** Older downloaded catalogs omit billing. Missing information never permits an unattended request. */
  billing: z.enum(["never", "possible", "unknown"]).default("unknown"),
  /** OpenAI-compatible base URL. May contain {ENV_NAME} placeholders filled from extraEnv. */
  baseUrl: endpointUrl,
  keyEnv: z.string().regex(ENV_NAME).optional(),
  /** The provider also works without a key (anonymous, IP-limited). A key, if set, is still sent. */
  keyOptional: z.boolean().default(false),
  /** Optional regex (source) a pasted key should match, to catch copy-paste mistakes. */
  keyPattern: z.string().optional(),
  extraEnv: z.array(extraEnvSchema).default([]),
  urls: z.object({
    signup: httpsUrl,
    keys: httpsUrl,
    docs: httpsUrl,
    limits: httpsUrl.optional(),
  }),
  modelsPath: z.string().startsWith("/").default("/models"),
  /** Absolute models-list URL (may use {ENV} placeholders) when it does not live under baseUrl. */
  modelsUrl: endpointUrl.optional(),
  /** How to recognise free models in the provider's live /models list. */
  freeFilter: z.enum(["all", "openrouter-free", "curated"]).default("all"),
  /** Whether a 429 benches one model or the whole provider (e.g. a shared daily cap). */
  rateLimitScope: z.enum(["model", "provider"]).default("model"),
  headers: z.record(z.string(), z.string()).default({}),
  /** Request fields this provider rejects; removed before forwarding. */
  dropParams: z.array(z.string()).default([]),
  models: z.array(providerModelSchema).default([]),
  /** Published free quotas (§8.1); `freevibe update` may change them. */
  quotas: quotasSchema,
  /** Pinned to the bundled catalog: it selects code paths (§8.1). */
  liveUsage: liveUsageSchema.default({}),
  summary: localizedSchema,
  limits: localizedSchema,
  requiresCard: z.enum(["yes", "no", "unknown"]),
  requiresPhone: z.enum(["yes", "no", "unknown"]),
  privacy: z.object({
    trainsOnFreeTier: z.enum(["yes", "no", "opt-out", "unknown"]),
    note: localizedSchema,
  }),
  /** Lower ranks are tried first and listed first: more useful free coding usage per day. */
  rank: z.number().int().nonnegative(),
  sources: sourcesSchema,
  verifiedAt: isoDate,
  confidence: confidenceSchema,
});
export type Provider = z.infer<typeof providerSchema>;

/** Model alias candidates. `@local` means "the local model chosen in config". */
export const routeCandidateSchema = z.object({
  provider: label,
  model: label,
});
export type RouteCandidate = z.infer<typeof routeCandidateSchema>;

export const routeSchema = z.object({
  alias: z.string().regex(/^freevibe\/[a-z0-9-]+$/),
  description: localizedSchema,
  candidates: z.array(routeCandidateSchema).min(1),
});
export type Route = z.infer<typeof routeSchema>;

export const toolCategorySchema = z.enum([
  "agent-cli",
  "ide",
  "extension",
  "app-builder",
  "local-runtime",
]);
export type ToolCategory = z.infer<typeof toolCategorySchema>;

export const toolSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: label,
  category: toolCategorySchema,
  url: httpsUrl,
  free: localizedSchema,
  /** Accepts a custom OpenAI-compatible endpoint, so freevibe can power it. */
  byok: z.boolean(),
  openSource: z.boolean(),
  platforms: z.array(label).min(1),
  /** Shown to the user as text; freevibe never runs it. */
  install: label.optional(),
  /** `freevibe configure <id>` exists for this tool. */
  configurator: label.optional(),
  notes: localizedSchema,
  sources: sourcesSchema,
  verifiedAt: isoDate,
  confidence: confidenceSchema,
});
export type Tool = z.infer<typeof toolSchema>;

export const serviceCategorySchema = z.enum([
  "hosting",
  "database",
  "auth",
  "storage",
  "email",
  "compute",
  "dev",
]);

export const serviceSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: label,
  category: serviceCategorySchema,
  url: httpsUrl,
  free: localizedSchema,
  gotchas: localizedSchema,
  requiresCard: z.enum(["yes", "no", "unknown"]),
  sources: sourcesSchema,
  verifiedAt: isoDate,
  confidence: confidenceSchema,
});
export type Service = z.infer<typeof serviceSchema>;

export const localModelSchema = z.object({
  id: label,
  name: label,
  minMemoryGb: z.number().positive(),
  downloadGb: z.number().positive().optional(),
  context: z.number().int().positive().optional(),
  toolCalling: z.enum(["good", "ok", "poor", "unknown"]),
  bestFor: localizedSchema,
  sources: sourcesSchema,
});
export type LocalModel = z.infer<typeof localModelSchema>;

export const catalogSchema = z.object({
  version: z.number().int().positive(),
  verifiedAt: isoDate,
  providers: z.array(providerSchema).min(1),
  routes: z.array(routeSchema).min(1),
  tools: z.array(toolSchema),
  services: z.array(serviceSchema),
  localModels: z.array(localModelSchema),
});
export type Catalog = z.infer<typeof catalogSchema>;
