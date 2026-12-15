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
  readonly confirmAccount?: true;
  readonly paidRates?: readonly { readonly model: string; readonly inputPer1M: number; readonly outputPer1M: number }[];
}

export type ArenaFilter = "all" | "free" | "paid" | "premium" | "account";

export interface FormState {
  readonly filter?: ArenaFilter;
  readonly query?: string;
  /** Only the model choices fetched for this page. Never POST this information. */
  readonly accounts?: readonly ArenaModelWire[];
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
  const paid = state.picked.filter(ref => apiPaid(ref, models)).length;
  const perLane = Math.min(Math.floor((state.maxCostUsd / lanes) * 1_000_000) / 1_000_000, state.maxCostUsd);
  return Math.min(state.maxCostUsd, paid * perLane);
}

export function requestOf(state: FormState, models?: readonly ArenaModelWire[]): StartRequest {
  const check = state.check.trim();
  return {
    task: state.task.trim(), models: state.picked,
    ...(models && { paidRates: models.filter(row => !row.free && !row.account && state.picked.includes(row.ref))
      .map(row => ({ model: row.ref, inputPer1M: row.inPer1M, outputPer1M: row.outPer1M })) }),
    caps: { maxCostUsd: state.maxCostUsd, maxRequests: state.maxRequests, minutes: state.minutes },
    ...(check !== "" ? { check } : {}), ...(state.pid !== "" ? { pid: state.pid } : {}),
  };
}

/** A plan has a quota; it is neither a zero-price provider nor a paid API key. */
export function apiPaid(ref: string, models: readonly ArenaModelWire[]): boolean {
  const match = models.find(row => row.ref === ref);
  return match?.free !== true && !match?.account;
}

const normalize = (value: string): string => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function matchesModel(row: ArenaModelWire, filter: ArenaFilter, query: string): boolean {
  const paid = !row.account && !row.free;
  if (filter === "free" && !row.free || filter === "paid" && !paid || filter === "account" && !row.account
    || filter === "premium" && (!paid || !row.premium)) return false;
  const labels = row.account ? "cuenta mis cuentas suscripcion mi plan account my accounts subscription" :
    row.free ? "free gratis" : "api de pago paid" + (row.premium ? " premium" : "");
  const text = normalize([row.name, row.providerName, row.ref, labels].join(" "));
  return normalize(query).split(/\s+/u).every(word => text.includes(word));
}

export function remainingPicks(picked: readonly string[], rows: readonly ArenaModelWire[], max: number): readonly string[] {
  const known = new Set(rows.map(row => row.ref));
  return [...new Set(picked.filter(ref => known.has(ref)))].slice(0, max);
}
