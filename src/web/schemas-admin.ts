/**
 * zod request schemas of the S8 routes (web spec §2.10), all `.strict()`. Values never come back in an
 * error (issuePaths): a key body holds secrets.
 */
import { z } from "zod";
import { MAX_STEP_USD, MIN_STEP_USD } from "../app/app-state.js";
import { customProviderSchema } from "../lib/config.js";

/** A provider id in a path, as the catalog and custom providers spell them. */
const PROVIDER_ID = "[a-z0-9][a-z0-9-]{0,63}";
export const PROVIDER_KEY_PATH = new RegExp(`^/app/api/providers/(${PROVIDER_ID})/key$`, "u");
export const PROVIDER_CUSTOM_PATH = new RegExp(`^/app/api/providers/custom/(${PROVIDER_ID})$`, "u");
/** 128-bit random, base64url: previews and consent ids. */
export const OPAQUE_ID = /^[A-Za-z0-9_-]{22}$/u;
export const PREVIEW_OUTCOME_PATH = /^\/app\/api\/tools\/outcome\/([A-Za-z0-9_-]{22})$/u;

export const MAX_KEY_CHARS = 4_096;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/u;

/** One secret value: 1–4,096 characters, no line breaks or NUL (the keys.env rule). */
// eslint-disable-next-line no-control-regex -- refusing NUL is the point
const FORBIDDEN_IN_SECRET = /[\r\n\u0000]/u;
const secretValueSchema = z
  .string()
  .min(1)
  .max(MAX_KEY_CHARS)
  .refine((value) => !FORBIDDEN_IN_SECRET.test(value), { message: "line break" });

export const providerKeyBodySchema = z
  .object({
    values: z.record(z.string().regex(ENV_NAME), secretValueSchema).refine((values) => Object.keys(values).length <= 8, { message: "too many" }),
    consentId: z.string().regex(OPAQUE_ID).optional(),
  })
  .strict();
export type ProviderKeyBody = z.infer<typeof providerKeyBodySchema>;

/** §9.4: the web form; D23 is the shared `customProviderSchema` rule, checked again when it is built. */
export const customProviderBodySchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    baseUrl: z.string().min(1).max(2_048),
    protocol: z.enum(["openai", "anthropic"]),
    tier: z.enum(["paid", "free", "local"]),
    key: secretValueSchema.optional(),
    models: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
    /** "Comprobar": probe the endpoint (keyed requests never follow redirects, SC-25) before saving. */
    check: z.boolean().optional(),
  })
  .strict();
export type CustomProviderBody = z.infer<typeof customProviderBodySchema>;
export { customProviderSchema };

export const providersTestBodySchema = z.object({ provider: z.string().regex(new RegExp(`^${PROVIDER_ID}$`, "u")).optional(), chat: z.boolean().optional() }).strict();
export type ProvidersTestBody = z.infer<typeof providersTestBodySchema>;

/** SC-16: `auto` or an absolute path; the route checks it against the server's own list. */
const shellSchema = z.string().min(1).max(1_024);

export const settingsPatchBodySchema = z
  .object({
    lang: z.enum(["es", "en"]).optional(),
    // Never `full` (appSchema.mode): Full is per session and always asks on the host.
    mode: z.enum(["ask", "auto-edit", "auto", "plan"]).optional(),
    stepCap: z.number().int().min(1).max(200).optional(),
    localNumCtx: z.number().int().min(4_096).max(1_048_576).optional(),
    thinking: z.boolean().optional(),
    shell: shellSchema.optional(),
    sandboxNetwork: z.enum(["online", "offline"]).optional(),
    autoAdvisor: z.boolean().optional(),
    autoSubtasks: z.boolean().optional(),
    spanishOffered: z.boolean().optional(),
    webShell: z.boolean().optional(),
    conversationView: z.enum(["steps","simple"]).optional(),
    webOnboarded: z.boolean().optional(),
    dashboardTokenInPage: z.boolean().optional(),
    maxStepUsd: z.number().min(MIN_STEP_USD).max(MAX_STEP_USD).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "empty" });
export type SettingsPatchBody = z.infer<typeof settingsPatchBodySchema>;

const TOOL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export const configurePreviewBodySchema = z
  .object({ tool: z.string().regex(TOOL_ID), model: z.enum(["coder", "fast", "reasoning"]).optional(), default: z.boolean().optional() })
  .strict();
export type ConfigurePreviewBody = z.infer<typeof configurePreviewBodySchema>;

export const previewIdBodySchema = z.object({ previewId: z.string().regex(OPAQUE_ID) }).strict();

export const idePreviewBodySchema = z.object({ editor: z.string().regex(TOOL_ID), extension: z.string().regex(TOOL_ID).optional() }).strict();
export type IdePreviewBody = z.infer<typeof idePreviewBodySchema>;
