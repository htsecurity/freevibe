/**
 * The project composer (web spec §5.2, D27, P06): Enter sends (`POST /input` with a client message id),
 * Shift+Enter is a new line, the box stays live during a turn so the next message queues, Send turns into
 * Stop while a turn runs and the box is empty. Above it: the live line and the queue strip (× removes an
 * item); inside it: the four controls labelled from the live snapshot (owner rule §12; Modo is live since
 * S6, the others are read-only until their slice), the slash palette, the input history and the `!` hint;
 * below it: the status line. Send is Stop while any activity runs (a turn, a `!`, a compaction). A refused
 * input keeps its text in the box.
 */
import { planeDelete, planePost } from "../api.js";
import { byId, el, setIcon } from "../dom.js";
import { checks } from "../envelope.js";
import { formatElapsed } from "../format.js";
import { lang, localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { StatusWire, WireLocalized } from "../../src/web/protocol.js";
import { onPhoneChange, placeholderKey } from "./composer-placeholder.js";
import { renderCostChip } from "./cost-chip.js";
import { initFileComplete } from "./file-complete.js";
import { initInputHistory } from "./input-history.js";
import { controlsOf, type ModelLabel } from "./labels.js";
import { liveSayKey, nextLiveSay, type LiveSay } from "./live-say.js";
import { initModeControl, type ModeControl } from "./mode-control.js";
import { statusMeterTexts } from "../usage-format.js";
import { spendUsd } from "./model-format.js";
import type { ProjectModel } from "./model.js";
import { initSlashPalette } from "./slash-palette.js";
import { inputAcceptedOf } from "./wire-check.js";

/** The second click of a double-click on Send would land on Stop (the Chat rápido rule). */
const STOP_GUARD_MS = 400;
const QUEUE_PREVIEW = 80;

export interface ComposerDeps {
  readonly pid: () => string | undefined;
  /** A banner above the transcript: a refused input, a held draft. */
  readonly notify: (text: string | undefined, tone?: "info" | "warn" | "error") => void;
  /** A card waits for an answer: its keys come before the `@` list's (§5.4). */
  readonly cardPending: () => boolean;
  /** R2: a message refused because no model can run opens the model picker on this tab. */
  readonly openModels: () => void;
}

export interface ProjectComposer {
  render(model: ProjectModel, chatOnly: boolean): void;
  text(): string;
  lastTypedAt(): number | undefined;
  noteTyped(): void;
  element(): HTMLTextAreaElement;
  /** Puts a held draft back in the box (§2.8 abort: queued input comes back as a draft). */
  restoreDraft(text: string): void;
  abort(): void;
  running(): boolean;
  /** When this tab last sent a `/command`: only that tab opens the panel a `ui-open` asks for. */
  lastSlashAt(): number | undefined;
  /** The composer ids of the `/commands` this tab sent, newest last (their `ui-open` names one, S6-R1-09). */
  sentSlashIds(): readonly string[];
  /** Puts `/name ` in the box and focuses it. */
  insertCommand(name: string): void;
  /** Opens the Modo menu (a bare `/modo`). */
  openModeMenu(): void;
}

const prompt = (): HTMLTextAreaElement => byId("proj-prompt", HTMLTextAreaElement);

/** `/commands` whose ids this tab keeps for their `ui-open` (more than a queue holds). */
const SLASH_IDS_KEPT = 50;

function clientMsgId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function grow(): void {
  const input = prompt();
  input.style.height = "auto";
  input.style.height = input.value ? `${input.scrollHeight}px` : "";
}

function modelText(label: ModelLabel | undefined): string {
  if (label === undefined) return t("ctlNone");
  return "key" in label ? t(label.key) : label.text;
}

function setControl(id: string, what: MessageKey, value: string, live = false): void {
  byId(`${id}-value`, HTMLElement).textContent = value;
  // S7: Modelo and Esfuerzo are selectable here; Modo has its own menu (S6); the others still say where to change them.
  byId(id, HTMLElement).title = id === "ctl-mode" ? t("modeTitle", { value }) : t(live ? "ctlNow" : "ctlSoon", { what: t(what), value });
}

function renderControls(status: StatusWire | undefined, mode: ModeControl): void {
  const controls = controlsOf(status);
  const label = (key: MessageKey | undefined): string => (key === undefined ? t("ctlNone") : t(key));
  setControl("ctl-model", "ctlModel", modelText(controls.model), true);
  setControl("ctl-mode", "ctlMode", label(controls.mode));
  // The mode the control shows, for its colour (Accept all in red, spec 2026-12-11).
  byId("ctl-mode", HTMLElement).dataset.mode = status?.mode ?? "";
  mode.render(status, status?.chatOnly === true);
  setControl("ctl-effort", "ctlEffort", label(controls.effort), true);
  renderCostChip(status);
  setControl("ctl-where", "ctlWhere", label(controls.where));
  byId("ctl-autohost", HTMLElement).hidden = !controls.autoHost;
  byId("ctl-where", HTMLElement).dataset.where = status === undefined ? "" : status.sandbox === undefined ? "host" : "sandbox";
  const chip = byId("proj-loc", HTMLElement);
  chip.textContent = label(controls.where);
  chip.title = t("secChipTitle", { value: label(controls.where) });
  chip.dataset.where = byId("ctl-where", HTMLElement).dataset.where ?? "";
  // Chat-only works on no folder: no sandbox control and no location chip (P109).
  chip.hidden = controls.where === undefined || status?.chatOnly === true;
  byId("ctl-where", HTMLElement).hidden = status?.chatOnly === true;
}

function statusText(status: StatusWire | undefined): string {
  if (status === undefined) return "";
  const origin = status.last?.origin;
  const parts = [origin !== undefined ? `${origin.provider} › ${origin.served ?? origin.model}` : status.model];
  if (status.turnRequests > 0) parts.push(status.turnRequests === 1 ? t("statusRequest") : t("statusRequests", { n: status.turnRequests }));
  if (status.sessionCostUsd !== undefined && status.sessionCostUsd > 0) {
    parts.push(status.budgetUsd !== undefined ? t("statusCostCap", { c: spendUsd(status.sessionCostUsd), cap: spendUsd(status.budgetUsd) }) : t("statusCost", { c: spendUsd(status.sessionCostUsd) }));
  }
  if (status.context !== undefined) {
    const used = status.context.estimate.toLocaleString(lang() === "es" ? "es-ES" : "en");
    parts.push(status.context.limit !== undefined ? t("statusContext", { u: used, l: status.context.limit.toLocaleString(lang() === "es" ? "es-ES" : "en") }) : t("statusContextNoLimit", { u: used }));
  }
  // P76: a provider's meter near its limit, as the TUI footer shows it; the rest live in Sistema › Uso.
  parts.push(...statusMeterTexts(status.meters, { t, locale: lang() === "es" ? "es-ES" : "en-GB" }));
  return parts.join(" · ");
}

export function initProjectComposer(deps: ComposerDeps): ProjectComposer {
  let typedAt: number | undefined;
  let model: ProjectModel | undefined;
  let turnSince: number | undefined;
  let stopSince = 0;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let liveSay: LiveSay = "";
  let livePid: string | undefined;
  /** A message is on its way to the server: Enter and Send wait for it. */
  let sending = false;

  // A conversation switch (S6-R2-01) is an activity too, but brief and not stoppable: no Parar for it.
  const running = (): boolean => model?.turnActive === true || (model?.activity !== undefined && model.activity !== "session");
  let chatOnlyNow = false;
  let slashAt: number | undefined;
  let slashIds: readonly string[] = [];

  /** `!` runs on the host unless a sandbox is on (P03): the hint says so while the box starts with `!`. */
  function renderShellHint(): void {
    const shell = !chatOnlyNow && model?.status?.sandbox === undefined && prompt().value.trimStart().startsWith("!");
    byId("proj-shell-hint", HTMLElement).hidden = !shell;
  }

  /**
   * The live region (a2#0): written only when the state changes (working, waiting, finished), so a screen
   * reader never hears the clock of the visible line, which is aria-hidden and ticks every second.
   */
  function renderLiveSay(): void {
    // Another project's turn is not this one's: opening an idle project must not say "finished".
    const pid = deps.pid();
    if (pid !== livePid) liveSay = "";
    livePid = pid;
    const next = nextLiveSay(liveSay, model === undefined ? undefined : { turnActive: model.turnActive, pending: model.pending.length });
    const text = next === "" ? "" : t(liveSayKey(next));
    liveSay = next;
    const region = byId("proj-live-say", HTMLElement);
    if (region.textContent !== text) region.textContent = text;
  }

  function renderLive(): void {
    renderLiveSay();
    const live = byId("proj-live", HTMLElement);
    if (model === undefined || (!model.turnActive && model.pending.length === 0)) {
      live.textContent = "";
      return;
    }
    if (model.pending.length > 0) live.textContent = t("liveWaiting");
    else live.textContent = t("liveWorking", { s: formatElapsed(performance.now() - (turnSince ?? performance.now()), lang()) });
  }

  function renderSend(): void {
    const button = byId("proj-send", HTMLButtonElement);
    const stop = running() && prompt().value.trim() === "";
    if ((button.dataset.state === "stop") !== stop && stop) stopSince = performance.now();
    button.dataset.state = stop ? "stop" : "send";
    button.dataset.i18nAria = stop ? "stop" : "send";
    button.setAttribute("aria-label", t(stop ? "stop" : "send"));
    setIcon(button.querySelector(".ic"), stop ? "stop" : "up");
    prompt().placeholder = t(placeholderKey(running(), chatOnlyNow));
  }

  function renderQueue(): void {
    const items = model?.queue ?? [];
    byId("proj-queue", HTMLElement).hidden = items.length === 0;
    byId("proj-queue-count", HTMLElement).textContent = t("queueCount", { n: items.length });
    byId("proj-queue-list", HTMLElement).replaceChildren(
      ...items.map((item) => {
        const preview = item.text.length > QUEUE_PREVIEW ? `${item.text.slice(0, QUEUE_PREVIEW)}…` : item.text;
        const remove = el("button", { type: "button", className: "icon-btn queue-del", "aria-label": t("queueRemove", { text: preview }) }, [el("span", { className: "ic", dataset: { icon: "close" } })]);
        setIcon(remove.querySelector(".ic"), "close");
        remove.addEventListener("click", () => {
          const pid = deps.pid();
          if (pid !== undefined) void planeDelete(`/app/api/projects/${pid}/queue/${item.id}`, checks.any);
        });
        return el("li", { className: "queue-item" }, [el("span", { className: "queue-text", text: preview }), remove]);
      }),
    );
  }

  /** The box changed under the user (sent, or a failed send put back): the `@` list, height, Send and the `!` hint follow. */
  function boxChanged(): void {
    files.refresh();
    grow();
    renderSend();
    renderShellHint();
  }

  /**
   * Enter empties the box at once, as the TUI's input does (S5-R3-05): a second Enter while the message is
   * on its way sends nothing, and keys typed meanwhile start the next message. A refused or failed send
   * puts its text back in front of anything typed since.
   */
  async function send(): Promise<void> {
    const pid = deps.pid();
    const input = prompt();
    const text = input.value.trim();
    if (pid === undefined || text === "" || sending) return;
    sending = true;
    input.value = "";
    boxChanged();
    const id = clientMsgId();
    // Known before the POST: the command's `ui-open` frame can arrive on the stream before the reply does.
    if (text.startsWith("/")) {
      slashAt = performance.now();
      slashIds = [...slashIds, id].slice(-SLASH_IDS_KEPT);
    }
    const result = await planePost(`/app/api/projects/${pid}/input`, { text, clientMsgId: id }, inputAcceptedOf).finally(() => {
      sending = false;
    });
    if (!result.ok) {
      const typed = input.value;
      input.value = typed === "" ? text : `${text}\n${typed}`;
      boxChanged();
      deps.notify(result.message !== undefined ? localized(result.message as WireLocalized) : t("sendFailed"), "error");
      if (result.detail?.openModels === true) deps.openModels();
      return;
    }
    deps.notify(undefined);
  }

  function abort(): void {
    const pid = deps.pid();
    if (pid !== undefined) void planePost(`/app/api/projects/${pid}/abort`, {}, checks.any);
  }

  const files = initFileComplete({
    pid: deps.pid,
    chatOnly: () => chatOnlyNow,
    cardPending: deps.cardPending,
    changed: () => {
      grow();
      renderSend();
    },
  });
  const input = prompt();
  onPhoneChange(renderSend);
  const changed = (): void => {
    grow();
    renderSend();
    renderShellHint();
  };
  const palette = initSlashPalette(input, changed);
  const mode = initModeControl({ pid: deps.pid, cardPending: deps.cardPending, notify: deps.notify });
  const history = initInputHistory({
    pid: deps.pid, box: input, changed, cardPending: deps.cardPending,
    listOpen: () => palette.isOpen() || !byId("proj-files", HTMLElement).hidden,
  });
  input.addEventListener("input", () => {
    typedAt = performance.now();
    changed();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") mode.onComposerKey(event);
    if (event.defaultPrevented || event.key === "Escape") return;
    if (mode.onComposerKey(event) || history.onKey(event)) return;
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  });
  byId("proj-send", HTMLButtonElement).addEventListener("click", () => {
    if (byId("proj-send", HTMLButtonElement).dataset.state !== "stop") return void send();
    if (performance.now() - stopSince >= STOP_GUARD_MS) abort();
  });

  return {
    render(next, chatOnly) {
      const started = next.turnActive && model?.turnActive !== true;
      model = next;
      if (started) turnSince = performance.now();
      if (!next.turnActive) turnSince = undefined;
      if (next.turnActive && ticker === undefined) ticker = setInterval(renderLive, 1_000);
      if (!next.turnActive && ticker !== undefined) {
        clearInterval(ticker);
        ticker = undefined;
      }
      byId("proj-composer", HTMLElement).dataset.chatOnly = String(chatOnly);
      if (chatOnly !== chatOnlyNow) {
        chatOnlyNow = chatOnly;
        files.refresh();
        files.close();
      }
      renderControls(next.status, mode);
      byId("proj-status", HTMLElement).textContent = statusText(next.status);
      renderQueue();
      renderLive();
      renderSend();
      renderShellHint();
    },
    text: () => prompt().value,
    lastTypedAt: () => typedAt,
    noteTyped: () => {
      typedAt = performance.now();
    },
    element: prompt,
    restoreDraft(text) {
      const box = prompt();
      box.value = box.value.trim() === "" ? text : `${text}\n${box.value}`;
      files.refresh();
      grow();
      renderSend();
    },
    abort,
    running,
    lastSlashAt: () => slashAt,
    sentSlashIds: () => slashIds,
    insertCommand(name) {
      const box = prompt();
      box.value = `${name} `;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      changed();
    },
    openModeMenu() {
      const control = byId("ctl-mode", HTMLButtonElement);
      if (!control.hidden && control.getAttribute("aria-expanded") !== "true") control.click();
    },
  };
}
