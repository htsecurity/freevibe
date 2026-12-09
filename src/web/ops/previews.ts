/**
 * Server-held configure and IDE plans (web spec §2.6, security-first's graft): the preview route keeps
 * the plan it showed under a random `previewId`, and apply writes exactly that plan, once. The client
 * never sends a plan. Plans expire after 10 minutes; outcomes are kept as long, for the page to read.
 */
import { randomToken } from "../auth.js";
import type { SpawnPlan } from "../../configure/ide/editors.js";
import type { Plan } from "../../configure/types.js";
import type { ApplyOutcomeWire } from "../protocol-admin.js";

export const PREVIEW_TTL_MS = 10 * 60_000;
const MAX_HELD = 64;

export type HeldPlan =
  | { readonly kind: "configure"; readonly tool: string; readonly toolName: string; readonly plan: Plan }
  | { readonly kind: "ide"; readonly editor: string; readonly editorName: string; readonly extensionName: string; readonly spawn: SpawnPlan | undefined };

interface Entry<T> {
  readonly value: T;
  readonly at: number;
}

export interface PreviewStore {
  hold(plan: HeldPlan): string;
  peek(id: string): HeldPlan | undefined;
  /** Removes and returns the plan: a preview is applied at most once. */
  take(id: string): HeldPlan | undefined;
  setOutcome(id: string, outcome: ApplyOutcomeWire): void;
  outcome(id: string): ApplyOutcomeWire | undefined;
}

export function createPreviewStore(clock: () => number): PreviewStore {
  let plans = new Map<string, Entry<HeldPlan>>();
  let outcomes = new Map<string, Entry<ApplyOutcomeWire>>();
  const fresh = <T>(map: Map<string, Entry<T>>): Map<string, Entry<T>> => new Map([...map].filter(([, entry]) => clock() - entry.at < PREVIEW_TTL_MS).slice(-MAX_HELD));
  return {
    hold(plan) {
      const id = randomToken(16);
      plans = new Map([...fresh(plans), [id, { value: plan, at: clock() }]]);
      return id;
    },
    peek(id) {
      plans = fresh(plans);
      return plans.get(id)?.value;
    },
    take(id) {
      plans = fresh(plans);
      const found = plans.get(id)?.value;
      plans = new Map([...plans].filter(([key]) => key !== id));
      return found;
    },
    setOutcome(id, outcome) {
      outcomes = new Map([...fresh(outcomes), [id, { value: outcome, at: clock() }]]);
    },
    outcome(id) {
      outcomes = fresh(outcomes);
      return outcomes.get(id)?.value;
    },
  };
}
