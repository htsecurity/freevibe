/**
 * The session tools of the project page (web spec §5.2, S6): the "Sesión" menu in the header (new
 * conversation, conversations, changes, undo, output, grants, reasoning, context, /init, commands), Alt+T
 * for the reasoning viewer (P09), and the panels a typed `/command` asks for through `ui-open`. Only the
 * tab that sent the command follows a `ui-open` (another tab of the same project keeps its screen). File
 * tools are hidden in chat-only (P109). Every value comes from the §2.4 routes.
 */
import { planePost } from "../api.js";
import { byId, closestFrom } from "../dom.js";
import { lang, localized, onLangChange, setLang, t } from "../i18n.js";
import type { WireLocalized } from "../../src/web/protocol.js";
import type { ProjectComposer } from "./composer.js";
import type { UiOpen } from "./model.js";
import { sessionRefusalKey } from "./session-refusal.js";
import { createToolPanel, type ToolPanel } from "./tool-panel.js";
import type { PanelKind } from "./tool-panel-kind.js";
import { followsUiOpen, uiOpenTarget } from "./ui-open.js";
import { actionResultOf } from "./wire-tools.js";

export interface ToolsHostDeps {
  readonly pid: () => string | undefined;
  readonly sessionId: () => string | undefined;
  readonly chatOnly: () => boolean;
  readonly notify: (text: string | undefined, tone?: "info" | "warn" | "error") => void;
  readonly composer: () => ProjectComposer;
  /** The project's close action (`/salir`). */
  readonly closeProject: () => void;
  /** S9b: a typed `/sandbox` opens the sandbox panel. */
  readonly openSandbox?: () => void;
}

export interface ToolsHost {
  /** A `ui-open` frame folded in by the page. */
  uiOpen(open: UiOpen): void;
  /** The live project changed (shown, closed, chat-only or not). */
  render(): void;
  /** Leaving the project: the panel and the menu close. */
  close(): void;
  panel(): ToolPanel;
}

export function initToolsHost(deps: ToolsHostDeps): ToolsHost {
  const button = byId("proj-tools", HTMLButtonElement);
  const changes = byId("proj-changes", HTMLButtonElement);
  /** "Nueva conversación" in the project header (P16, S6-R1-01). */
  const newButton = byId("proj-new", HTMLButtonElement);
  const menu = byId("proj-tools-menu", HTMLElement);
  const panel = createToolPanel({
    pid: deps.pid,
    sessionId: deps.sessionId,
    notify: deps.notify,
    insertCommand: (name) => deps.composer().insertCommand(name),
    composer: () => deps.composer().element(),
  });
  const api = (path: string): string => `/app/api/projects/${deps.pid() ?? ""}/${path}`;
  const items = (): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")].filter((node) => !node.hidden);

  function closeMenu(focusButton: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (focusButton) button.focus();
  }

  function openMenu(): void {
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    items()[0]?.focus();
  }

  async function startNew(focusComposer = false): Promise<void> {
    const result = await planePost(api("new"), {}, actionResultOf);
    if (result.ok && result.data.status !== "refused") {
      deps.notify(undefined);
      if (focusComposer) deps.composer().element().focus();
      return;
    }
    deps.notify(t(sessionRefusalKey(result.ok && result.data.status === "refused" ? result.data.code : undefined)), "warn");
  }

  async function runInit(): Promise<void> {
    const result = await planePost(api("init"), {}, (data) => data);
    if (result.ok) return deps.notify(undefined);
    if (result.message !== undefined) return deps.notify(localized(result.message as WireLocalized), "warn");
    deps.notify(t(deps.chatOnly() ? "initChatOnly" : "initFailed"), "warn");
  }

  function run(tool: string): void {
    // Focus goes back to "Sesión" first, so the panel returns it there when it closes (S6-R1-07).
    closeMenu(true);
    if (tool === "new") return void startNew();
    if (tool === "init") return void runInit();
    panel.open(tool as PanelKind);
  }

  button.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu(true)));
  newButton.addEventListener("click", () => void startNew(true));
  changes.addEventListener("click",()=>{closeMenu(false);panel.open("changes");});
  onLangChange(() => (newButton.title = t("toolNew")));
  menu.addEventListener("click", (event) => {
    const item = closestFrom(event.target, "[data-tool]");
    if (item !== null) run(item.dataset.tool ?? "");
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
    if (!menu.hidden && event.target instanceof Node && !menu.contains(event.target) && !button.contains(event.target)) closeMenu(false);
  });
  // Alt+T opens the reasoning viewer (P09); `code` because Alt+T types "†" on a Mac.
  window.addEventListener("keydown", (event) => {
    if (deps.pid() === undefined || byId("page-project", HTMLElement).hidden) return;
    if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== "KeyT") return;
    event.preventDefault();
    panel.open("thoughts");
  });

  return {
    uiOpen(open) {
      const composer = deps.composer();
      if (!followsUiOpen(open, composer.sentSlashIds(), composer.lastSlashAt(), performance.now())) return;
      const target = uiOpenTarget(open);
      switch (target.kind) {
        case "panel": return panel.open(target.panel, target.arg);
        case "route": window.location.hash = target.hash; return;
        case "mode-menu": return deps.composer().openModeMenu();
        case "lang": return setLang(target.lang ?? (lang() === "en" ? "es" : "en"));
        case "close": return deps.closeProject();
        case "stats-empty": return deps.notify(t("statsEmpty"), "info");
        case "not-yet": return panel.notYet(target.command);
        case "sandbox":
          if (panel.isOpen()) panel.close();
          return deps.openSandbox?.();
      }
    },
    render() {
      const chatOnly = deps.chatOnly();
      for (const node of menu.querySelectorAll<HTMLElement>("[data-files]")) node.hidden = chatOnly;
      changes.hidden = chatOnly || deps.pid() === undefined;
      button.hidden = deps.pid() === undefined;
      newButton.hidden = deps.pid() === undefined;
      newButton.title = t("toolNew");
    },
    close() {
      closeMenu(false);
      if (panel.isOpen()) panel.close();
    },
    panel: () => panel,
  };
}
