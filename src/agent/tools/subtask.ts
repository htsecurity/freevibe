import { z } from "zod";
import type { Lang } from "../../lib/lang.js";
import type { AgentEvent, AgentHost, Executor, PermissionMode, PreparedCall, Tool, ToolContext, ToolResult, Transport } from "../types.js";
import type { GrantStore } from "../permissions/grants.js";
import { uniqueModels } from "../session-route.js";
import { reachableModels, type Billing } from "../spend.js";
import type { SandboxCommandAutoApproval } from "../sandbox/types.js";

export type SubtaskRole = "explore" | "implement" | "test" | "review";

const subtaskSchema = z.object({
  role: z.enum(["explore", "implement", "test", "review"]).default("explore"),
  task: z.string().min(1).max(3_000),
  model: z.string().min(1).optional(),
});
type SubtaskArgs = z.infer<typeof subtaskSchema>;

export interface SubtaskRunnerInput {
  readonly role: SubtaskRole;
  readonly task: string;
  readonly model: string;
  readonly executor: Executor;
  readonly transport: Transport;
  readonly host: AgentHost;
  readonly lang: Lang;
  readonly globalSecrets: readonly string[];
  readonly grants: GrantStore;
  readonly autoApproval?: SandboxCommandAutoApproval;
  readonly signal: AbortSignal;
}

export interface SubtaskToolDeps {
  readonly resolveModel: (role: SubtaskRole, override?: string) => string | undefined;
  readonly runChild: (input: {
    readonly role: SubtaskRole;
    readonly task: string;
    readonly model: string;
    readonly mode: PermissionMode;
    readonly signal: AbortSignal;
  }) => Promise<{ readonly ok: boolean; readonly model: string; readonly output: string; readonly requests: number }>;
  readonly emit: (event: AgentEvent) => void;
  /** With `sessionModel`: from a free session with no cap above $0 no paid model runs (spend.ts paidLinksAllowed). */
  readonly billing?: Billing;
  readonly sessionModel?: () => string;
}

/** Shown to the model when no free model could run the subtask of a free session: nothing was started. */
export const SUBTASK_PAID_TEXT = "Not started: the worker model is paid, this session uses only free models with no /maxcost spending cap, and no free model is available.";

interface WorkerPick {
  readonly model: string | undefined;
  /** The paid model asked for (by the agent or the worker role) that a free session did not run. */
  readonly replaced?: string;
}

/**
 * The worker model: the agent's pick or the worker role's. From a free session with no cap a paid one
 * is replaced by the first free one among the role's model and the session model itself.
 */
function pickWorker(deps: SubtaskToolDeps, role: SubtaskRole, override: string | undefined): WorkerPick {
  const wanted = deps.resolveModel(role, override);
  const head = deps.sessionModel?.();
  if (wanted === undefined || deps.billing === undefined || head === undefined) return { model: wanted };
  const reachable = reachableModels(deps.billing, head, uniqueModels([wanted, deps.resolveModel(role), head]))[0];
  return reachable === wanted ? { model: wanted } : { model: reachable, replaced: wanted };
}

const replacedNote = (pick: WorkerPick): string =>
  pick.replaced === undefined ? "" : `(${pick.replaced} is paid and this session uses only free models with no /maxcost spending cap: ran on ${pick.model ?? "?"} instead.)\n`;

export function createRunSubtaskTool(deps: SubtaskToolDeps): Tool<SubtaskArgs> {
  return {
    name: "run_subtask",
    kind: "read",
    def: {
      type: "function",
      function: {
        name: "run_subtask",
        description: "Delegate a focused subtask (explore codebase, implement isolated module, run/write tests, or review diff) to a specialized worker model so the main model preserves quota.",
        parameters: {
          type: "object",
          properties: {
            role: { type: "string", enum: ["explore", "implement", "test", "review"], description: "Subtask specialization" },
            task: { type: "string", description: "Clear self-contained instructions for the subtask" },
            model: { type: "string", description: "Optional explicit provider/model override" },
          },
          required: ["task"],
        },
      },
    },
    parse(raw) {
      const parsed = subtaskSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
      return parsed.success ? { ok: true, args: parsed.data } : { ok: false, error: "Expected {task: string, role?: 'explore'|'implement'|'test'|'review', model?: string}." };
    },
    async prepare(args, context): Promise<PreparedCall<SubtaskArgs>> {
      const pick = pickWorker(deps, args.role, args.model);
      if (!pick.model) {
        return { name: "run_subtask", args, refusal: pick.replaced === undefined ? "No worker model is available for subtasks." : SUBTASK_PAID_TEXT };
      }
      if (context.mode === "plan" && (args.role === "implement" || args.role === "test")) {
        return { name: "run_subtask", args, refusal: "Plan mode only allows explore or review subtasks." };
      }
      return { name: "run_subtask", args };
    },
    async execute(args, context: ToolContext): Promise<ToolResult> {
      const pick = pickWorker(deps, args.role, args.model);
      const model = pick.model;
      if (!model) {
        return pick.replaced === undefined
          ? { ok: false, content: "No worker model available.", summary: { en: "no worker", es: "sin worker" } }
          : { ok: false, content: SUBTASK_PAID_TEXT, summary: { en: "subtask skipped (paid, free session)", es: "subtarea omitida (de pago, sesión gratis)" } };
      }
      deps.emit({ type: "subtask-start", role: args.role, model, task: args.task.slice(0, 140) });
      const mode: PermissionMode = args.role === "explore" || args.role === "review" ? "plan" : context.mode;
      const result = await deps.runChild({
        role: args.role,
        task: args.task,
        model,
        mode,
        signal: context.signal,
      });
      const summaryEn = `${args.role} (${result.model}, ${result.requests} req)`;
      const summaryEs = `${args.role} (${result.model}, ${result.requests} pet.)`;
      deps.emit({
        type: "subtask-end",
        role: args.role,
        model: result.model,
        ok: result.ok,
        summary: result.output.slice(0, 200),
      });
      return {
        ok: result.ok,
        content: context.redactor.redact(`[Subtask ${args.role} · ${result.model}]\n${replacedNote(pick)}${result.output}`),
        summary: { en: summaryEn, es: summaryEs },
        // The child's requests come out of the same quota: the turn summary adds them.
        helper: { role: "subtask", requests: result.requests },
      };
    },
  };
}
