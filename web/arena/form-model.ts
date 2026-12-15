/** The new-run form's state and what it sends, with no DOM (so vitest covers it). Pure. */
import type { ArenaModelWire, ArenaModelsWire } from "../../src/web/protocol-arena.js";

/** What POST /app/api/arena/runs takes (src/web/arena/schemas.ts). */
export interface StartRequest {
  readonly task: string;
  readonly models: readonly string[];
  readonly caps: { readonly maxCostUsd: number; readonly maxRequests: number; readonly minutes: number };
  readonly check?: string;
  readonly pid?: string;
  readonly confirmPaid?: true;
}

export interface FormState {
  readonly blind?: boolean;
  readonly task: string;
  readonly picked: readonly string[];
  readonly maxCostUsd: number;
  readonly maxRequests: number;
  readonly minutes: number;
  readonly check: string;
  readonly pid: string;
}

export function initialForm(models: ArenaModelsWire): FormState {
  return { task: "", picked: models.defaults.slice(0, models.maxLanes), maxCostUsd: models.caps.maxCostUsd, maxRequests: models.caps.maxRequests, minutes: models.caps.minutes, check: "", pid: "" };
}

/**
 * What the run can spend at most, as the server works it out (src/arena/models.ts estimateWorstCase): each
 * paid lane may spend its share of the cap (the cap split evenly, rounded down to a millionth), and all
 * together never more than the cap. Free lanes spend nothing.
 */
export function worstCase(state: FormState, models: readonly ArenaModelWire[]): number {
  const lanes = state.picked.length;
  if (lanes === 0) return 0;
  const paid = state.picked.filter((ref) => models.find((model) => model.ref === ref)?.free !== true).length;
  const perLane = Math.min(Math.floor((state.maxCostUsd / lanes) * 1_000_000) / 1_000_000, state.maxCostUsd);
  return Math.min(state.maxCostUsd, paid * perLane);
}

export function requestOf(state: FormState): StartRequest {
  const check = state.check.trim();
  return {
    task: state.task.trim(), models: state.picked,
    caps: { maxCostUsd: state.maxCostUsd, maxRequests: state.maxRequests, minutes: state.minutes },
    ...(check !== "" ? { check } : {}), ...(state.pid !== "" ? { pid: state.pid } : {}),
  };
}
