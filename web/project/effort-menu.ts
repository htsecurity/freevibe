/**
 * The composer's Esfuerzo menu (web spec §8.5, owner rule §12): the four TUI levels with their details,
 * the current one checked; a choice is `PUT /projects/:pid/effort` and the control relabels from the next
 * status frame. Arrow keys move, Esc closes and returns focus to the control.
 */
import { planePut } from "../api.js";
import { byId, closestFrom, el, iconSpan } from "../dom.js";
import { checks } from "../envelope.js";
import { localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { EffortWire } from "../../src/web/protocol.js";

const LEVELS: readonly { readonly value: EffortWire; readonly label: MessageKey; readonly detail: MessageKey }[] = [
  { value: "low", label: "effortLow", detail: "effortLowDetail" },
  { value: "medium", label: "effortMedium", detail: "effortMediumDetail" },
  { value: "high", label: "effortHigh", detail: "effortHighDetail" },
  { value: "max", label: "effortMax", detail: "effortMaxDetail" },
];

export interface MenuDeps {
  readonly pid: () => string | undefined;
  readonly current: () => EffortWire | undefined;
  readonly notify: (text: string | undefined, tone?: "warn" | "error") => void;
}

const menu = (): HTMLElement => byId("effort-menu", HTMLElement);
const button = (): HTMLButtonElement => byId("ctl-effort", HTMLButtonElement);
const items = (): HTMLElement[] => [...menu().querySelectorAll<HTMLElement>(".menu-item")];

export function closeEffortMenu(restoreFocus: boolean): boolean {
  if (menu().hidden) return false;
  menu().hidden = true;
  button().setAttribute("aria-expanded", "false");
  if (restoreFocus) button().focus();
  return true;
}

function open(deps: MenuDeps): void {
  const current = deps.current();
  menu().replaceChildren(
    el("p", { className: "menu-label", "aria-hidden": "true", text: t("effortTitle") }),
    ...LEVELS.map((level) => el("button", { type: "button", className: "menu-item", role: "menuitemradio", "aria-checked": String(level.value === current), tabindex: "-1", dataset: { effort: level.value } }, [
      iconSpan("check"),
      el("span", { className: "menu-text" }, [el("span", { text: t(level.label) }), el("span", { className: "menu-detail", text: t(level.detail) })]),
    ])),
  );
  menu().hidden = false;
  button().setAttribute("aria-expanded", "true");
  const list = items();
  (list.find((node) => node.getAttribute("aria-checked") === "true") ?? list[0])?.focus();
}

async function choose(deps: MenuDeps, effort: string): Promise<void> {
  const pid = deps.pid();
  closeEffortMenu(true);
  if (pid === undefined || effort === deps.current()) return;
  const result = await planePut(`/app/api/projects/${pid}/effort`, { effort }, checks.any);
  if (!result.ok) deps.notify(result.message !== undefined ? localized(result.message) : t("effortFailed"), "error");
}

function keys(event: KeyboardEvent): void {
  const list = items();
  const index = list.indexOf(document.activeElement as HTMLElement);
  const focusAt = (next: number): void => list[(next + list.length) % list.length]?.focus();
  if (event.key === "ArrowDown") focusAt(index + 1);
  else if (event.key === "ArrowUp") focusAt(index - 1);
  else if (event.key === "Home") focusAt(0);
  else if (event.key === "End") focusAt(list.length - 1);
  else if (event.key === "Escape") closeEffortMenu(true);
  else if (event.key === "Tab") {
    closeEffortMenu(false);
    return;
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

export function initEffortMenu(deps: MenuDeps): void {
  button().addEventListener("click", () => {
    if (menu().hidden) open(deps);
    else closeEffortMenu(true);
  });
  menu().addEventListener("click", (event) => {
    const item = closestFrom(event.target, ".menu-item");
    if (item?.dataset.effort !== undefined) void choose(deps, item.dataset.effort);
  });
  menu().addEventListener("keydown", keys);
  document.addEventListener("click", (event) => {
    if (event.target instanceof Node && !menu().contains(event.target) && !button().contains(event.target)) closeEffortMenu(false);
  });
}
