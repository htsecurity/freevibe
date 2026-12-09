import type { Runtime } from "../../lib/runtime.js";
import { reachableModels, type Billing } from "../spend.js";
import type { SessionStatsTracker } from "../stats.js";
import { consultAdvisor, type AdvisorConsultation, type ConsultRequestDone } from "../tools/advisor.js";
import type { Transport } from "../types.js";
import type { ActionRefusal } from "./action-result.js";
import { helperModelFor, type HelperSeams } from "./helper-privacy.js";

/**
 * `/advisor <pregunta>` (web spec §1.4 askAdvisor, P32), moved out of the TUI's /advisor command: the
 * question goes to the advisor model the session's privacy allows (a local session asks locally, a private
 * one privately), runs as the service's one `advisor` activity, and is billed through the session's meter,
 * so it counts towards /maxcost and the $5 checkpoint and is an `advisor` row in the stats. A free session
 * with no cap never reaches a paid advisor (§3.4, the ask_advisor tool's rule): refused `paid-advisor`.
 */

/** The session's side of a consult (createAdvisorPort builds it for both clients). */
export interface AdvisorPort {
  /** A session is open. */
  open(): boolean;
  /** The advisor model kept within the session's privacy; undefined when none is ready. */
  model(): string | undefined;
  /** Whether the session may reach `model` without spending it may not (reachableModels); default yes. */
  reachable?(model: string): boolean;
  /** One consult, billed and counted. */
  consult(model: string, question: string, signal: AbortSignal): Promise<AdvisorConsultation>;
  /** Runs the consult as the one activity (the TUI's wrapper adds Esc and its ticker); default: the service's. */
  activity?<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export type AdvisorResult =
  | { readonly status: "answered"; readonly model: string; readonly advice: string }
  | { readonly status: "failed"; readonly model: string; readonly failure: string }
  | { readonly status: "refused"; readonly code: Extract<ActionRefusal, "no-session" | "closed" | "no-advisor" | "budget" | "paid-advisor"> };

export interface AdvisorControlDeps {
  readonly port: AdvisorPort;
  /** The service's runActivity: rejects with ActivityBusyError while another activity runs. */
  readonly run: <T>(work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
}

export function createAdvisorControl(deps: AdvisorControlDeps): { readonly ask: (question: string) => Promise<AdvisorResult> } {
  const { port } = deps;
  return {
    async ask(question) {
      if (!port.open()) return { status: "refused", code: "no-session" };
      const model = port.model();
      if (model === undefined) return { status: "refused", code: "no-advisor" };
      if (port.reachable?.(model) === false) return { status: "refused", code: "paid-advisor" };
      const work = (signal: AbortSignal): Promise<AdvisorConsultation> => port.consult(model, question, signal);
      const result = await (port.activity ? port.activity(work) : deps.run(work));
      if (result.failure === "budget") return { status: "refused", code: "budget" };
      if (result.ok) return { status: "answered", model: result.model, advice: result.advice };
      return { status: "failed", model: result.model, failure: result.failure ?? "error" };
    },
  };
}

export interface AdvisorPortSources {
  readonly open: () => boolean;
  readonly sessionModel: () => string;
  /** The advisor role's model (saved or automatic). */
  readonly advisorRole: () => string | undefined;
  readonly runtime: () => Runtime;
  /** The gateway's privacy resolver and local probe (gatewayPrivacyInput, localInfo). */
  readonly seams?: () => HelperSeams;
  readonly transport: Transport;
  readonly billing: () => Billing;
  readonly stats: Pick<SessionStatsTracker, "recordRequestDone" | "observeEvent">;
  readonly activity?: AdvisorPort["activity"];
}

/** The consult both clients run: helper privacy, the meter, and the stats row (only when it answered). */
export function createAdvisorPort(sources: AdvisorPortSources): AdvisorPort {
  return {
    open: sources.open,
    model: () => helperModelFor(sources.sessionModel(), sources.advisorRole(), sources.runtime(), sources.seams?.() ?? {}),
    reachable: (model) => reachableModels(sources.billing(), sources.sessionModel(), [model]).length > 0,
    async consult(model, question, signal) {
      const onRequestDone = (event: ConsultRequestDone): void => sources.stats.recordRequestDone(event, "advisor");
      const result = await consultAdvisor({ transport: sources.transport, model, question, signal, billing: sources.billing(), onRequestDone });
      // Counted like an ask_advisor consult; recorded directly, since an `advisor` event would also print a line.
      if (result.ok) sources.stats.observeEvent({ type: "advisor", model: result.model, reason: "/advisor", advice: result.advice });
      return result;
    },
    ...(sources.activity ? { activity: sources.activity } : {}),
  };
}
