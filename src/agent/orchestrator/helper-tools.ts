/**
 * The helper tools of a session, built in one place for the terminal app (AppController#buildExtraTools),
 * the web app (web/project/tools.ts) and headless `-p` (agent/headless.ts): ask_advisor when the advisor
 * is switched on, run_subtask when subtasks are. Before this the three callers each built their own and
 * `-p` built none, while its system prompt still told the model to use them.
 *
 * Every helper request reaches `onHelperRequest` with its role, so /stats counts an ask_advisor consult
 * as an advisor row and a subtask's requests as subtask rows: the same numbers the meter billed.
 */
import type { Billing } from "../spend.js";
import { subtaskChildRunner, type SubtaskChildDeps } from "../subtask-child.js";
import { createAskAdvisorTool, type ConsultRequestDone } from "../tools/advisor.js";
import { createRunSubtaskTool } from "../tools/subtask.js";
import type { AgentEvent, Tool, Transport } from "../types.js";
import type { HelperModels } from "../service/helper-privacy.js";

/** The role a helper request is counted under in /stats. */
export type HelperRole = "advisor" | "subtask";

export interface HelperToolDeps {
  /** /advisor on: offer ask_advisor. */
  readonly autoAdvisor: boolean;
  /** /subtasks on: offer run_subtask. */
  readonly autoSubtasks: boolean;
  readonly transport: Transport;
  /** The advisor and worker models, already kept within the session's privacy (helper-privacy.ts). */
  readonly helpers: HelperModels;
  /** The session's one meter and prices: a helper obeys /maxcost and a free session never pays for one. */
  readonly billing: Billing;
  readonly sessionModel: () => string;
  /** Other advisors to ask, in order, when the advisor role is paid and the session is free. */
  readonly loopAdvisors: (coder: string) => readonly string[];
  /** The session host's emit (advisor, subtask-start and subtask-end events). */
  readonly emit: (event: AgentEvent) => void;
  /** One billed helper request (a consult, or one request of a subtask's child). */
  readonly onHelperRequest?: (event: ConsultRequestDone, role: HelperRole) => void;
  /** What a subtask's child session runs on; its permission prompt is the parent's, never a wider one. */
  readonly child: Omit<SubtaskChildDeps, "onEvent">;
}

export function helperTools(deps: HelperToolDeps): readonly Tool<unknown>[] {
  const advisor = deps.autoAdvisor
    ? [createAskAdvisorTool({
        transport: deps.transport,
        resolveModel: deps.helpers.advisor,
        billing: deps.billing,
        // A free session with no cap never asks a paid advisor: a free one of the loop's list, or none.
        sessionModel: deps.sessionModel,
        alternatives: () => deps.loopAdvisors(deps.sessionModel()),
        onConsult: (info) => deps.emit({ type: "advisor", model: info.model, reason: info.reason, advice: info.advice }),
        onRequestDone: (event) => deps.onHelperRequest?.(event, "advisor"),
      })]
    : [];
  const subtasks = deps.autoSubtasks
    ? [createRunSubtaskTool({
        resolveModel: deps.helpers.subtask,
        billing: deps.billing,
        sessionModel: deps.sessionModel,
        emit: deps.emit,
        runChild: subtaskChildRunner({
          ...deps.child,
          onEvent: (event) => {
            if (event.type === "request-done") deps.onHelperRequest?.(event, "subtask");
          },
        }),
      })]
    : [];
  return [...advisor, ...subtasks] as readonly Tool<unknown>[];
}
