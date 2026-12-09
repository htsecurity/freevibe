/** The sandbox routes' bodies (web spec §2.5): every body is checked here before a handler reads it. */
import { z } from "zod";
const networkSchema = z.enum(["online", "offline"]);
export const sandboxEnterBodySchema = z.object({ network: networkSchema.optional(), fresh: z.boolean().optional() }).strict();
export const sandboxNetworkBodySchema = z.object({ network: networkSchema }).strict();
/** `POST /sandbox/exec` (P61): one command for the sandbox, at most 8k characters, no NUL. */
export const sandboxExecBodySchema = z.object({
    command: z.string().trim().min(1).max(8_000).refine((value) => !value.includes("\u0000"), { message: "invalid characters" }),
}).strict();
/** `POST /sandbox/apply/diff` (P64): a file of the open review card, by that card's id and index (never a path). */
export const sandboxApplyDiffBodySchema = z.object({
    promptId: z.string().regex(/^[A-Za-z0-9_-]{22}$/u),
    index: z.number().int().min(0).max(1_000_000),
}).strict();
