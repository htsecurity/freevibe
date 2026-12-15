import type { Quota } from "../../catalog/schema.js";
import type { Runtime } from "../../lib/runtime.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { Meter, PrivacyClass } from "../../usage/types.js";
import { entryChars, estimateTokens } from "../context.js";
import { refPrivacy } from "../model-privacy.js";
import type { SessionTarget } from "../session-window.js";
import type { AnswerOrigin, EffortLevel, HistoryEntry, Notice, PermissionMode, TurnSummary } from "../types.js";

/**
 * The status the TUI footer shows, as data (web spec §1.2 status.ts, §2.7 `status`): the model and its
 * live facts, the context meter, requests, mode, effort, cost and cap, sandbox, notice and stop reason.
 * Both clients render the same snapshot; the TUI footer formats it (views/footer.ts). Pure.
 */

/**
 * What the app knows about one model from the live catalog: the API's display name, its price per
 * 1M tokens and its context. Looked up here; views only format it.
 */
export interface ModelFacts {
  readonly name?: string;
  readonly isFree: boolean;
  readonly inputPer1M: number;
  readonly outputPer1M: number;
  /** No list publishes the price: shown with `~`, never as a real price. */
  readonly priceGuessed?: boolean;
  readonly contextLength?: number;
}

/** The last answer's origin and privacy class. */
export interface LastAnswer {
  readonly origin: AnswerOrigin;
  readonly privacy: PrivacyClass;
}

/** One provider's first usage meter. */
export interface StatusMeter {
  readonly provider: string;
  readonly meter: Meter;
  readonly quota?: Quota;
}

export interface StatusSnapshot {
  readonly vision?:true;
  readonly last?: LastAnswer;
  readonly model: string;
  /** Live facts (display name, price) of the model the line names: the last answer's, else `model`. */
  readonly facts?: ModelFacts;
  readonly context?: { readonly estimate: number; readonly limit?: number };
  readonly turnRequests: number;
  readonly meters: readonly StatusMeter[];
  readonly mode: PermissionMode;
  readonly chatOnly: boolean;
  readonly sandbox?: "online" | "offline";
  readonly effort?: EffortLevel;
  readonly sessionCostUsd?: number;
  readonly budgetUsd?: number;
  readonly running: boolean;
  readonly notice?: Notice;
  readonly stoppedBy?: TurnSummary["stoppedBy"];
}

/** What a client knows when it builds the snapshot. */
export interface StatusInput extends Omit<StatusSnapshot, "last" | "facts" | "context" | "model"> {
  readonly sessionModel: string;
  readonly last?: LastAnswer;
  readonly liveModels: readonly LiveModelInfo[];
  readonly runtime: Runtime;
  /** The local model's num_ctx, once read. */
  readonly localWindow?: number;
  /** The window the loop prunes against (session-window.ts). */
  readonly sessionWindow: (target: SessionTarget) => number | undefined;
  readonly history: readonly HistoryEntry[];
}

/**
 * Live facts (display name, price, context) of a model: by `provider/model` ref, else by the bare
 * model id. Unknown models get none, so no price is ever invented (a guessed one carries `~`).
 */
export function factsFor(live: readonly LiveModelInfo[], provider: string | undefined, model: string): ModelFacts | undefined {
  const ref = provider !== undefined ? `${provider}/${model}` : model;
  const found = live.find((item) => item.ref === ref)
    ?? live.find((item) => item.modelId === model && (provider === undefined || item.providerId === provider));
  if (!found) return undefined;
  return {
    name: found.displayName, isFree: found.isFree, inputPer1M: found.inputPer1M, outputPer1M: found.outputPer1M,
    ...(found.priceGuessed ? { priceGuessed: true } : {}),
    ...(found.contextLength !== undefined ? { contextLength: found.contextLength } : {}),
  };
}

/** The last answer came from this machine; before any answer, the session model itself is local (its own id). */
export function runsLocally(last: LastAnswer | undefined, sessionModel: string, runtime: Runtime): boolean {
  if (last) return last.privacy === "local";
  return refPrivacy(sessionModel, runtime) === "local";
}

/**
 * The window the context meter fills. A model on this machine runs with the local num_ctx, so it never
 * uses the catalog's context (a market match of the same id); until num_ctx is read the meter shows only
 * the estimate. Other models use the window the loop prunes against (the session model's, capped at
 * 200k free / 128k paid), else the catalog's context, else the local window.
 */
export function contextLimit(input: Pick<StatusInput, "sessionModel" | "last" | "liveModels" | "runtime" | "localWindow" | "sessionWindow">, facts: ModelFacts | undefined): number | undefined {
  if (runsLocally(input.last, input.sessionModel, input.runtime)) return input.localWindow;
  const target = { model: input.sessionModel, ...(input.last ? { lastProvider: input.last.origin.provider } : {}) };
  return input.sessionWindow(target) ?? facts?.contextLength ?? factsFor(input.liveModels, undefined, input.sessionModel)?.contextLength ?? input.localWindow;
}

/** The run's own fields, copied as given (absent ones stay absent). */
function runFacts(input: StatusInput): Omit<StatusSnapshot, "last" | "facts" | "context" | "model"> {
  return {
    turnRequests: input.turnRequests, meters: input.meters, mode: input.mode, chatOnly: input.chatOnly, running: input.running,
    ...(input.sandbox !== undefined ? { sandbox: input.sandbox } : {}),
    ...(input.effort !== undefined ? { effort: input.effort } : {}),
    ...(input.sessionCostUsd !== undefined ? { sessionCostUsd: input.sessionCostUsd } : {}),
    ...(input.budgetUsd !== undefined ? { budgetUsd: input.budgetUsd } : {}),
    ...(input.notice !== undefined ? { notice: input.notice } : {}),
    ...(input.stoppedBy !== undefined ? { stoppedBy: input.stoppedBy } : {}),
  };
}

/** The snapshot a client renders: the TUI footer's inputs, computed once for both clients. */
export function buildStatusSnapshot(input: StatusInput): StatusSnapshot {
  const { sessionModel, last, liveModels, history } = input;
  const facts = last
    ? factsFor(liveModels, last.origin.provider, last.origin.served ?? last.origin.model)
    : factsFor(liveModels, undefined, sessionModel);
  const limit = contextLimit(input, facts);
  const estimate = estimateTokens(history.reduce((sum, entry) => sum + entryChars(entry), 0));
  return {
    ...(last ? { last } : {}),
    model: sessionModel,
    ...(facts ? { facts } : {}),
    context: { estimate, ...(limit !== undefined ? { limit } : {}) },
    ...runFacts(input),
  };
}
