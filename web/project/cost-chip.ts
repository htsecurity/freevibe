/**
 * The cost chip (web spec §8.8, §5.2): the composer's "Gasto" control shows `~$spent` and `/ $cap` when a
 * cap is set (live from the status frames); its popover sets the cap (`PUT /budget`: empty removes it, 0
 * is free models only, as /maxcost), the goal (`PUT /goal`, optionally starting a turn with it; a goal
 * starting with ! or / is refused by the server) and shows the session's statistics (`GET /spending`).
 */
import { planeGet, planePut } from "../api.js";
import { byId } from "../dom.js";
import { checks } from "../envelope.js";
import { lang, localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { StatusWire } from "../../src/web/protocol.js";
import { spendingOf, type SpendingView } from "./model-data.js";
import { spendUsd } from "./model-format.js";

const MAX_CAP = 10_000;

export interface CostDeps {
  readonly pid: () => string | undefined;
}

const pop = (): HTMLElement => byId("cost-pop", HTMLElement);
const control = (): HTMLButtonElement => byId("ctl-cost", HTMLButtonElement);

function count(value: number): string {
  return value.toLocaleString(lang() === "es" ? "es-ES" : "en");
}

/** The chip's live value from the status snapshot: `~$x` and `/ $cap`. */
export function renderCostChip(status: StatusWire | undefined): void {
  const spent = status?.sessionCostUsd ?? 0;
  const cap = status?.budgetUsd;
  byId("ctl-cost-value", HTMLElement).textContent = chipText(spent, cap);
}

/** A $0 cap means free models only (as /maxcost 0 and /goal say), never "$0.00 / $0.00". */
function chipText(spent: number, cap: number | undefined): string {
  if (cap === 0) return spent > 0 ? `~${spendUsd(spent)} · ${t("costFreeOnly")}` : t("costFreeOnly");
  return cap !== undefined ? `~${spendUsd(spent)} / ${spendUsd(cap)}` : `~${spendUsd(spent)}`;
}

function capText(cap: number | undefined): string {
  if (cap === undefined) return t("costNoCap");
  return cap === 0 ? t("costFreeOnly") : t("costCap", { c: spendUsd(cap) });
}

function say(key: MessageKey | undefined): void {
  byId("cost-note", HTMLElement).textContent = key === undefined ? "" : t(key);
}

function fill(view: SpendingView): void {
  byId("cost-summary", HTMLElement).textContent = `${t("costSpent", { c: spendUsd(view.spentUsd) })} · ${capText(view.budgetUsd)}`;
  byId("cost-cap", HTMLInputElement).value = view.budgetUsd !== undefined ? String(view.budgetUsd) : "";
  byId("cost-goal", HTMLTextAreaElement).value = view.goal ?? "";
  byId("cost-goal-start", HTMLInputElement).checked = false;
  byId("cost-stats", HTMLElement).textContent = [
    t("costRequests", { n: count(view.requests) }), t("costTokens", { n: count(view.tokens) }), t("costSavings", { c: spendUsd(view.savingsUsd) }),
  ].join(" · ");
}

async function refresh(pid: string): Promise<void> {
  const result = await planeGet(`/app/api/projects/${pid}/spending`, spendingOf);
  if (result.ok) fill(result.data);
}

export function closeCostPop(restoreFocus: boolean): boolean {
  if (pop().hidden) return false;
  pop().hidden = true;
  control().setAttribute("aria-expanded", "false");
  if (restoreFocus) control().focus();
  return true;
}

async function saveCap(pid: string, value: number | null): Promise<void> {
  const result = await planePut(`/app/api/projects/${pid}/budget`, { usd: value }, checks.any);
  say(result.ok ? "costSaved" : "costFailed");
  if (result.ok) await refresh(pid);
}

async function saveGoal(pid: string, goal: string | null, start: boolean): Promise<void> {
  const result = await planePut(`/app/api/projects/${pid}/goal`, { goal, start }, checks.any);
  say(result.ok ? "costSaved" : "costFailed");
  // The server's reason (409 busy while a turn runs, a goal that reads as a command) replaces the generic line.
  if (!result.ok && result.message !== undefined) byId("cost-note", HTMLElement).textContent = localized(result.message);
  if (result.ok && start) closeCostPop(true);
}

function capValue(): number | null | undefined {
  const raw = byId("cost-cap", HTMLInputElement).value.trim().replace(",", ".");
  if (raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= MAX_CAP ? value : undefined;
}

export function initCostChip(deps: CostDeps): void {
  const withPid = (work: (pid: string) => Promise<void>): void => {
    const pid = deps.pid();
    if (pid !== undefined) void work(pid);
  };
  control().addEventListener("click", () => {
    if (!pop().hidden) {
      closeCostPop(true);
      return;
    }
    say(undefined);
    pop().hidden = false;
    control().setAttribute("aria-expanded", "true");
    withPid(async (pid) => {
      await refresh(pid);
      byId("cost-cap", HTMLInputElement).focus();
    });
  });
  byId("cost-cap-form", HTMLFormElement).addEventListener("submit", (event) => {
    event.preventDefault();
    const value = capValue();
    if (value === undefined) {
      say("costInvalid");
      return;
    }
    withPid((pid) => saveCap(pid, value));
  });
  byId("cost-cap-remove", HTMLButtonElement).addEventListener("click", () => withPid((pid) => saveCap(pid, null)));
  byId("cost-goal-form", HTMLFormElement).addEventListener("submit", (event) => {
    event.preventDefault();
    const goal = byId("cost-goal", HTMLTextAreaElement).value.trim();
    const start = goal !== "" && byId("cost-goal-start", HTMLInputElement).checked;
    withPid((pid) => saveGoal(pid, goal === "" ? null : goal, start));
  });
  byId("cost-goal-clear", HTMLButtonElement).addEventListener("click", () => withPid((pid) => saveGoal(pid, null, false)));
  pop().addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeCostPop(true);
  });
  document.addEventListener("click", (event) => {
    if (event.target instanceof Node && !pop().contains(event.target) && !control().contains(event.target)) closeCostPop(false);
  });
}
