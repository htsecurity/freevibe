/**
 * The Modo control of the composer (web spec §5.2, P44, D16, D18, F18): a menu with the four saved modes
 * and, set apart in amber, «Permisos completos» (its detail says "solo esta sesión") (on the host the server answers with its consent
 * card, Cancel preselected), then «Aceptar todo» in red (spec 2026-12-11: its own danger card on the host,
 * refused in the sandbox with its own toast); Shift+Tab in the composer cycles the saved modes through the server's
 * `nextMode` (never Full), announces the new mode in an aria-live line and offers "Deshacer" for 8 s,
 * which goes back through the same `PUT /mode` rule. Shift+Tab is focus navigation, not a mode change,
 * when a card waits for an answer or right after Esc (F18). Values come only from the live snapshot.
 */
import { planePost, planePut } from "../api.js";
import { byId, el } from "../dom.js";
import { localized, onLangChange, t } from "../i18n.js";
import type { PermissionModeWire, StatusWire } from "../../src/web/protocol.js";
import { MODE_KEYS } from "./labels.js";
import { modeDetails, type ModeDetails } from "./meta.js";
import { actionResultOf, modeCycleOf } from "./wire-tools.js";

/** How long the "Deshacer" of a Shift+Tab change stays (§5.2). */
export const MODE_UNDO_MS = 8_000;

const SAVED: readonly PermissionModeWire[] = ["ask", "auto-edit", "auto", "plan"];

export interface ModeControlDeps {
  readonly pid: () => string | undefined;
  readonly cardPending: () => boolean;
  readonly notify: (text: string | undefined, tone?: "info" | "warn" | "error") => void;
}

export interface ModeControl {
  render(status: StatusWire | undefined, chatOnly: boolean): void;
  /** The composer's keydown: true when it was Shift+Tab and changed the mode. */
  onComposerKey(event: KeyboardEvent): boolean;
}

export function initModeControl(deps: ModeControlDeps): ModeControl {
  const control = byId("ctl-mode", HTMLButtonElement);
  const menu = byId("ctl-mode-menu", HTMLElement);
  const live = byId("proj-mode-live", HTMLElement);
  const toast = byId("proj-mode-toast", HTMLElement);
  const toastText = byId("proj-mode-toast-text", HTMLElement);
  let current: PermissionModeWire | undefined;
  let afterEscape = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let undoTo: PermissionModeWire | undefined;
  /** Each mode's line from `/meta` (the TUI picker's words, S6-R1-08); none until it has loaded. */
  let details: ModeDetails | undefined;

  /** Loads the lines once a project is shown (signed in; `/meta` before that answers 401). */
  function loadDetails(): void {
    if (details !== undefined || deps.pid() === undefined) return;
    void modeDetails().then((loaded) => {
      if (loaded === undefined || details !== undefined) return;
      details = loaded;
      if (!menu.hidden) drawMenu();
    });
  }

  const api = (path: string): string => `/app/api/projects/${deps.pid() ?? ""}/${path}`;

  function items(): HTMLElement[] {
    return [...menu.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
  }

  function closeMenu(focusControl: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    control.setAttribute("aria-expanded", "false");
    if (focusControl) control.focus();
  }

  async function choose(mode: PermissionModeWire): Promise<void> {
    closeMenu(true);
    if (mode === current) return;
    const result = await planePut(api("mode"), { mode }, actionResultOf);
    if (result.ok && result.data.status === "refused" && result.data.code === "host-only") return deps.notify(t("modeHostOnly"), "warn");
    if (!result.ok || result.data.status === "refused") return deps.notify(t("modeRefused"), "warn");
    deps.notify(result.data.status === "awaiting-consent" ? t("modeAsked") : undefined, "info");
  }

  function item(mode: PermissionModeWire): HTMLElement {
    const node = el("button", { type: "button", className: "menu-item mode-item", role: "menuitemradio", "aria-checked": String(mode === current), tabindex: "-1", dataset: { mode } }, [
      el("span", { className: "mode-item-text" }, [
        el("span", { className: "mode-item-name", text: t(MODE_KEYS[mode]) }),
        details !== undefined ? el("span", { className: "mode-item-detail", text: localized(details[mode]) }) : null,
      ]),
    ]);
    node.addEventListener("click", () => void choose(mode));
    return node;
  }

  function drawMenu(): void {
    menu.replaceChildren(
      el("p", { className: "menu-label", text: t("modeMenuLabel") }),
      ...SAVED.map(item),
      el("hr", { className: "menu-sep" }),
      item("full"),
      item("accept-all"),
    );
  }

  function openMenu(): void {
    drawMenu();
    menu.hidden = false;
    control.setAttribute("aria-expanded", "true");
    const checked = items().find((node) => node.getAttribute("aria-checked") === "true") ?? items()[0];
    checked?.focus();
  }

  function announce(mode: PermissionModeWire, previous: PermissionModeWire | undefined): void {
    const text = t("modeChanged", { m: t(MODE_KEYS[mode]) });
    live.textContent = text;
    toastText.textContent = text;
    undoTo = previous;
    byId("proj-mode-undo", HTMLButtonElement).hidden = previous === undefined;
    toast.hidden = false;
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      undoTo = undefined;
    }, MODE_UNDO_MS);
  }

  async function cycle(): Promise<void> {
    const previous = current;
    const result = await planePost(api("mode/cycle"), {}, modeCycleOf);
    if (!result.ok || result.data.result.status === "refused" || result.data.mode === undefined) return deps.notify(t("modeRefused"), "warn");
    announce(result.data.mode, previous);
  }

  control.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu(true)));
  control.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    openMenu();
  });
  menu.addEventListener("keydown", (event) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const move = (index: number): void => list[(index + list.length) % list.length]?.focus();
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Escape" || event.key === "Tab") closeMenu(event.key === "Escape");
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  document.addEventListener("click", (event) => {
    if (!menu.hidden && event.target instanceof Node && !menu.contains(event.target) && !control.contains(event.target)) closeMenu(false);
  });
  byId("proj-mode-undo", HTMLButtonElement).addEventListener("click", () => {
    const back = undoTo;
    toast.hidden = true;
    undoTo = undefined;
    if (back !== undefined) void choose(back);
  });

  onLangChange(() => {
    if (!menu.hidden) drawMenu();
    if (!toast.hidden && current !== undefined) toastText.textContent = t("modeChanged", { m: t(MODE_KEYS[current]) });
  });

  return {
    render(status) {
      current = status?.mode;
      loadDetails();
      // Always shown, chat-only too (owner rule, S6-R1-05): selectable as in the TUI, where it has nothing to allow yet.
      control.hidden = false;
      control.setAttribute("aria-haspopup", "menu");
      if (control.getAttribute("aria-expanded") === null) control.setAttribute("aria-expanded", "false");
      if (!menu.hidden) {
        for (const node of items()) node.setAttribute("aria-checked", String(node.dataset.mode === current));
      }
    },
    onComposerKey(event) {
      if (event.key === "Escape") {
        afterEscape = true;
        return false;
      }
      const shiftTab = event.key === "Tab" && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      if (!shiftTab || afterEscape || deps.cardPending() || control.hidden || deps.pid() === undefined) {
        if (event.key !== "Shift") afterEscape = false;
        return false;
      }
      event.preventDefault();
      void cycle();
      return true;
    },
  };
}
