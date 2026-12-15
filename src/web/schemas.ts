/**
 * zod request schemas of the app plane (web spec §2.10), all `.strict()`. This part holds the auth and
 * meta ones; later slices add theirs here. Errors are reduced to field paths and never echo a value
 * (§2.1): a body may hold a pasted secret.
 */
import { z } from "zod";
import { modelId, reasoningLevels, speedLevels } from "../direct/model-types.js";
import { chooseMcp } from "../addons/mcp.js";
import { isNativeMode, projectPermissions, validPermission } from "../direct/project-permissions.js";
import { acpAgents, acpValue, needsAcpModel } from "../direct/acp-types.js";
import { hasInvisible } from "../lib/sanitize.js";

/** 32 random bytes, base64url without padding: launch codes, app tokens, mint headers, challenge nonces. */
export const token32Schema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

/** `ts.random.mac` (base36 time, 16 random bytes, HMAC-SHA256), all checked by auth.ts. */
export const serverNonceSchema = z.string().regex(/^[0-9a-z]{1,12}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/u);

export const MAX_PATH_CHARS = 4_096;

/** An absolute folder path from the CLI (a realpath): no NUL, invisible or bidi characters. */
export const folderPathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_CHARS)
  .refine((value) => !value.includes("\u0000") && !hasInvisible(value), { message: "invalid characters" })
  .refine((value) => value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value), { message: "not absolute" });

/** The Linux/Windows launch redirect file (SC-1), named so the daemon can delete it after the exchange. */
export const redirectFileSchema = z.string().regex(/^open-[A-Za-z0-9_-]{22}\.html$/u);

export const challengeQuerySchema = z.object({ n: token32Schema }).strict();
export type ChallengeQuery = z.infer<typeof challengeQuerySchema>;

export const authMintBodySchema = z
  .object({ serverNonce: serverNonceSchema, folder: folderPathSchema.optional(), redirectFile: redirectFileSchema.optional() })
  .strict();
export type AuthMintBody = z.infer<typeof authMintBodySchema>;

export const authExchangeBodySchema = z.object({ code: token32Schema }).strict();
export type AuthExchangeBody = z.infer<typeof authExchangeBodySchema>;

/** Routes that take no fields: an empty object (or no body at all). */
export const emptyBodySchema = z.object({}).strict();

export const connectionTokenBodySchema = z.object({ purpose: z.enum(["page", "show"]) }).strict();
export type ConnectionTokenBody = z.infer<typeof connectionTokenBodySchema>;

/** Field paths of a zod error, never values or unknown key names (those can be pasted secrets too). */
export function issuePaths(error: z.ZodError): readonly string[] {
  const paths = error.issues.map((issue) => (issue.code === "unrecognized_keys" ? "(unknown field)" : issue.path.map(String).join(".") || "(body)"));
  return [...new Set(paths)];
}

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly paths: readonly string[] };

export function parseInput<T>(schema: z.ZodType<T>, value: unknown): ParseResult<T> {
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, paths: issuePaths(parsed.error) };
}

/** `PUT /app/api/settings` (P80): only the language in this slice; S8 widens it to SettingsPatchBody. */
export const settingsLangBodySchema = z.object({ lang: z.enum(["es", "en"]) }).strict();

/** A prompt id in a path: 128-bit random, base64url (§2.1). */
export const PROMPT_ANSWER_PATH = /^\/app\/api\/prompts\/([A-Za-z0-9_-]{22})\/answer$/u;

/* ───────────────────────── Projects, folders and the session (§2.3, §2.4, S5) ───────────────────────── */

/** A project id: sha256(realpath) cut to 16 hex characters (D20). */
export const pidSchema = z.string().regex(/^[0-9a-f]{16}$/u);

/** An opaque server id: 128-bit random, base64url (browse tokens, queue items, prompts). */
export const opaqueIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/u);

/** A folder typed or pasted by the user: absolute or `~/…`; no NUL, invisible or bidi characters. */
export const userFolderSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_CHARS)
  .refine((value) => !value.includes("\u0000") && !hasInvisible(value), { message: "invalid characters" })
  .refine((value) => value === "~" || value.startsWith("~/") || value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value), { message: "not absolute" });

const openOptions = {
  continueLast: z.boolean().optional(),
  chatOnly: z.literal(true).optional(),
  /** The page's id for the folder chain it starts (S5-R3-04): the chain's cards carry it. */
  chain: opaqueIdSchema.optional(),
  /** P87 (`--sandbox`): the project opens straight into the sandbox (saved network); refused in chat-only. */
  sandbox: z.literal(true).optional(),
};

export const openProjectBodySchema = z.union([
  z.object({ path: userFolderSchema, ...openOptions }).strict(),
  z.object({ browseToken: opaqueIdSchema, ...openOptions }).strict(),
  // A recent or closed project the page knows only by pid (D20: paths never come back from the page).
  z.object({ pid: pidSchema, ...openOptions }).strict(),
]);
export type OpenProjectBody = z.infer<typeof openProjectBodySchema>;

/** `createProjectFolder`'s name rule: one folder name, no path, no invisible characters. */
export const newProjectFolderBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((value) => value !== "." && value !== ".." && !/[/\\:]/u.test(value) && !value.includes("\u0000") && !hasInvisible(value), { message: "invalid name" }),
  })
  .strict();

export const fsBrowseQuerySchema = z.object({ token: opaqueIdSchema.optional(), hidden: z.enum(["0", "1"]).optional() }).strict();

export const stateQuerySchema = z.object({}).strict();

/** A transcript cursor: the index of the first item already shown. */
export const transcriptQuerySchema = z.object({ before: z.string().regex(/^\d{1,7}$/u) }).strict();
export const optionalTranscriptQuerySchema = z.object({ before: z.string().regex(/^\d{1,7}$/u).optional() }).strict();

export const MAX_INPUT_CHARS = 100_000;
const projectAgentSchema = z.enum(["claude", "codex"]);
export const agentModelsSchema = z.strictObject({ agent: projectAgentSchema });
const permissionSchema = z.enum(projectPermissions);
export const agentAccessSchema = z.strictObject({
  agent: projectAgentSchema, permission: permissionSchema, confirm: z.literal(true), sessionId: z.string().min(1).max(128),
}).refine(({ agent, permission }) => isNativeMode(permission) && validPermission(agent, permission));
export const abortBodySchema=z.strictObject({sessionId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u).optional(),at:z.number().int().safe().nonnegative().optional()});
export const steerBodySchema=z.strictObject({
  sessionId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
  turn:z.string().uuid(),
  clientMsgId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
  acp:z.strictObject({who:z.literal("grok"),grant:token32Schema,model:z.string().regex(acpValue).optional(),level:z.string().regex(acpValue).optional()}),
  text:z.string().trim().min(1).max(8000).optional(),
  itemId:z.string().regex(/^[A-Za-z0-9_-]{22}$/u).optional(),
}).refine(v=>(v.itemId===undefined)!==(v.text===undefined));
export const inputBodySchema = z.strictObject({
  assignmentDraft:z.literal(true).optional(),
  sessionId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u).optional(),
  acp:z.strictObject({who:z.enum(acpAgents),grant:token32Schema,model:z.string().regex(acpValue).optional(),level:z.string().regex(acpValue).optional()}).optional(),
  skill: z.string().regex(/^[a-f0-9]{32}$/u).optional(), mcp: chooseMcp.optional(),
  model: z.strictObject({ id: z.string().regex(modelId), effort: z.enum(reasoningLevels).optional(), speed: z.enum(speedLevels).optional(), advisor:z.enum(["claude-opus-5-5","claude-sonnet-5-5"]).optional(), ultracode: z.enum(["session", "xhigh"]).optional() }).optional(),
  agent: projectAgentSchema.optional(), permission: permissionSchema.optional(), grant: token32Schema.optional(),
  text: z.string().min(1).max(MAX_INPUT_CHARS), clientMsgId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
}).refine(({ agent, permission, grant, model, acp, mcp }) => {
  if (acp) return !agent && !permission && !grant && !model && !mcp && (!!acp.model || (!acp.level && !needsAcpModel(acp.who)));
  if (model && !agent) return false;
  if (model?.advisor && (agent!=="claude"||model.id===model.advisor)) return false;
  if (model?.ultracode && (agent !== "claude" || (model.ultracode === "xhigh" && model.effort !== "xhigh"))) return false;
  if (!permission) return grant === undefined;
  return !!agent && validPermission(agent, permission) && isNativeMode(permission) === (grant !== undefined);
});

/** `POST /projects/:pid/files` (F13: the text may hold a pasted secret, so it rides in the body). */
export const fileCompleteBodySchema = z
  .object({ text: z.string().max(MAX_INPUT_CHARS), cursor: z.number().int().min(0) })
  .strict()
  .refine((body) => body.cursor <= body.text.length, { message: "cursor past the text" });

/** `x-fv-last-event`: the last seq a client saw. */
export const lastEventHeaderSchema = z.string().regex(/^\d{1,15}$/u);

/** `/app/api/projects/<pid>…` paths. */
export const PROJECT_PATH = /^\/app\/api\/projects\/([0-9a-f]{16})$/u;
export const projectPath = (suffix: string): RegExp => new RegExp(`^/app/api/projects/([0-9a-f]{16})/${suffix}$`, "u");
export const PROMPT_DIFF_PATH = /^\/app\/api\/prompts\/([A-Za-z0-9_-]{22})\/diff$/u;

/* ───────────────────────── Session tools and composer controls (§2.4, S6) ───────────────────────── */

/** `PUT /mode` (P44): the four saved modes or Full (session-only, confirmed on the host). */
export const modeBodySchema = z.object({ mode: z.enum(["ask", "auto-edit", "auto", "plan", "full", "accept-all"]) }).strict();
export type ModeBody = z.infer<typeof modeBodySchema>;

/** `POST /resume` (P17): a stored session's id (session-store's own rule decides the rest). */
export const resumeBodySchema = z.object({ sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u) }).strict();

/** `POST /changes/diff` (P21, F13): an index `GET /changes` issued; never a path. */
export const diffBodySchema = z.object({ index: z.number().int().min(0).max(1_000_000_000), current:z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional() }).strict();

/** `POST /undo` (P22): the plan id `GET /undo` returned. */
export const undoBodySchema = z.object({ turnId: z.string().min(1).max(200) }).strict();

/** `DELETE /grants` (P47): a grant as `GET /grants` listed it (redacted). */
export const grantRevokeBodySchema = z.object({ command: z.string().min(1).max(MAX_INPUT_CHARS) }).strict();

/** `GET /thoughts?n=` (P09): 1 is the last thought. */
export const thoughtQuerySchema = z.object({ n: z.string().regex(/^[1-9]\d{0,3}$/u).optional() }).strict();
