/**
 * The welcome card's live rows (S7-R2-05, owner rule §12 "project screens show live values"): the card is
 * read once from `GET /state`, so its mode, model (name and "gratis"), effort, where and cap follow every
 * status frame instead (the model picker, the effort menu and the cost chip change them in place), and so does
 * R2's «Sin modelo»: picking a model ends it without a new `GET /state`. Pure.
 */
import type { StatusWire, WelcomeWire } from "../../src/web/protocol.js";

/** The optional rows the status decides (absent there: absent on the card, e.g. no cap, on this computer). */
type FromStatus = "modelName" | "free" | "effort" | "sandbox" | "budgetUsd" | "noModel";
const FROM_STATUS: ReadonlySet<string> = new Set<FromStatus>(["modelName", "free", "effort", "sandbox", "budgetUsd", "noModel"]);

/** `welcome` with the session's live facts from `status`, when a status frame has arrived. */
export function liveWelcome(welcome: WelcomeWire, status: StatusWire | undefined): WelcomeWire {
  if (status === undefined) return welcome;
  const rest = Object.fromEntries(Object.entries(welcome).filter(([key]) => !FROM_STATUS.has(key))) as Omit<WelcomeWire, FromStatus>;
  const sameModel = status.model === welcome.model;
  const name = status.facts?.name ?? (sameModel ? welcome.modelName : undefined);
  const free = status.facts?.isFree ?? (sameModel ? welcome.free : undefined);
  return {
    ...rest,
    model: status.model,
    mode: status.mode,
    ...(name !== undefined ? { modelName: name } : {}),
    ...(free !== undefined ? { free } : {}),
    ...(status.effort !== undefined ? { effort: status.effort } : {}),
    ...(status.sandbox !== undefined ? { sandbox: status.sandbox } : {}),
    ...(status.budgetUsd !== undefined ? { budgetUsd: status.budgetUsd } : {}),
    ...(status.noModel === true ? { noModel: true as const } : {}),
  };
}
