/**
 * The child session behind `run_subtask`: a short session on the parent's executor, with its own step
 * cap, that answers its loop questions with "continue" itself (permissions go to the app's prompt). It bills
 * the parent's spend meter, so a subtask counts toward `/maxcost` and stops at it like the parent does, with the
 * app's free check (freeModel, paidModel, costOf: a model known to be paid is never free here either). The
 * one question it does ask is the app's $5 spend checkpoint, shared with the parent (review B-1: three subtasks in one
 * answer used to spend $15 before the first ask): it goes to the app's card, and the app ends the whole turn
 * on «Parar». A runner without `spendCheckpoint` (headless) builds children that never ask it.
 */
import { createAgentSession, type AgentSessionOptions } from "./loop.js";
import type { SubtaskToolDeps } from "./tools/subtask.js";
import type { SpendCheckpoint } from "./spend.js";
import type { AgentEvent, AgentHost, LoopAnswer, LoopQuestion } from "./types.js";

/** Requests a subtask may make. */
export const SUBTASK_STEP_CAP = 10;

export type SubtaskChildDeps = Pick<
  AgentSessionOptions,
  "executor" | "transport" | "upstream" | "globalSecrets" | "lang" | "shell" | "grants" | "changes" | "autoApproval" | "bench" | "window" | "freeModel" | "paidModel" | "routeCandidates" | "extraTools" | "spend" | "costOf"
> & {
  readonly askPermission: AgentHost["askPermission"];
  /** Every event of the child (the app records its request-done events as subtask usage). */
  readonly onEvent?: (event: AgentEvent) => void;
  /** The app's "$5 spent, go on?" checkpoint (shared with the parent) and who asks it; anything but continue stops the child. */
  readonly spendCheckpoint?: SubtaskSpendCheckpoint;
};

export interface SubtaskSpendCheckpoint {
  readonly checkpoint: SpendCheckpoint;
  readonly ask: (question: Extract<LoopQuestion, { kind: "spend-checkpoint" }>) => Promise<LoopAnswer>;
}

/** The app's checkpoint question for a child: anything but «Seguir» also ends the parent's turn (`endTurn`). */
export function turnEndingAsk(ask: SubtaskSpendCheckpoint["ask"], endTurn: () => void): SubtaskSpendCheckpoint["ask"] {
  return async (question) => {
    const answer = await ask(question);
    if (answer.kind !== "continue") endTurn();
    return answer;
  };
}

/** The last non-empty assistant text of the child, else a one-line status. */
function childReport(history: ReturnType<Awaited<ReturnType<typeof createAgentSession>>["history"]>, fallback: string): string {
  const last = [...history].reverse().find((entry) => entry.role === "assistant" && entry.text.trim().length > 0);
  return last !== undefined && last.role === "assistant" ? last.text : fallback;
}

/**
 * The app's permission prompt as a subtask's child asks it: a web address names the subtask that wants it
 * (web spec §3.4 F8, P50: "Lo pide: subtarea {n}"); other requests pass unchanged.
 */
export function subtaskAsk(askPermission: AgentHost["askPermission"], subtask: number): AgentHost["askPermission"] {
  return (request) => askPermission(request.kind === "web" ? { ...request, subtask } : request);
}

export function subtaskChildRunner(deps: SubtaskChildDeps): SubtaskToolDeps["runChild"] {
  const { askPermission, onEvent, spendCheckpoint: spend, ...shared } = deps;
  const ask = async (question: LoopQuestion): Promise<LoopAnswer> =>
    spend !== undefined && question.kind === "spend-checkpoint" ? spend.ask(question) : { kind: "continue" };
  /** Subtasks run so far by this runner (one per session): the next one's number. */
  let started = 0;
  return async ({ role, task, model, mode, signal }) => {
    started += 1;
    const host: AgentHost = {
      emit: (event) => onEvent?.(event),
      askPermission: subtaskAsk(askPermission, started),
      ask,
    };
    // A subtask stays short: its cap never grows, and its last request wraps up into the report.
    const checkpoint = spend === undefined ? {} : { spendCheckpoint: spend.checkpoint };
    const child = await createAgentSession({ ...shared, ...checkpoint, host, mode, model, stepCap: SUBTASK_STEP_CAP, stepCapHard: true });
    try {
      const summary = await child.runTurn(task, signal);
      const output = childReport(child.history(), `Subtask (${role}) finished (${summary.stoppedBy ?? "done"}).`);
      return { ok: summary.stoppedBy === "done" || summary.stoppedBy === undefined, model, output, requests: summary.requests };
    } finally {
      child.close();
    }
  };
}
