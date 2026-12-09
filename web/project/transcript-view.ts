/**
 * Transcript items as DOM (web spec §5.3): user message; the answer as safe markdown (SC-9, SC-10) with
 * its origin line (P69); a collapsed thought; tool cards (running or finished, the run_command tail, a
 * collapsible diff, "Aprobado por ti" / "Rechazado"); notice and info lines by tone (P72); advisor and
 * subtask lines; the turn summary; an error row with the next step; the handoff card, `!` output cards
 * and info cards (S6, tool-items.ts). Rendering is keyed:
 * an item whose object did not change keeps its node, so streaming text redraws one answer only.
 */
import { el } from "../dom.js";
import { formatElapsed } from "../format.js";
import { lang, localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import { renderRich } from "../md.js";
import { diffNode } from "./card-detail.js";
import { summaryParts } from "./labels.js";
import { thoughtFromEnd, type AnswerTag, type Item } from "./model.js";
import { revealText } from "./reveal.js";
import { cardNode, handoffNode, shellNode } from "./tool-items.js";

const TOOL_TAIL = 8;
/** Below this a thought's time would read "0.0 s": the block then says only "Pensamiento · Alt+T". */
const THOUGHT_SHOWN_MS = 100;

const PRIVACY_KEYS: Readonly<Record<string, MessageKey>> = {
  yes: "privacyYes", "opt-out": "privacyOptOut", unknown: "privacyUnknown", "leaves-machine": "privacyLeaves", no: "privacyNo", local: "privacyLocal",
};

/** `alpha › alpha-coder · gratis · en la nube, puede entrenar` (the TUI's answer tag plus its privacy line). */
function originText(origin: AnswerTag): string {
  const privacy = origin.privacy !== undefined ? PRIVACY_KEYS[origin.privacy] : undefined;
  return [`${origin.provider} › ${origin.served ?? origin.model}`, origin.free === true ? t("modelFree") : undefined, privacy !== undefined ? t(privacy) : undefined]
    .filter((part): part is string => part !== undefined)
    .join(" · ");
}

function originNode(origin: AnswerTag): HTMLElement {
  const tone = origin.privacy === "yes" || origin.privacy === "opt-out" || origin.privacy === "unknown" || origin.privacy === "leaves-machine" ? "warn" : "info";
  return el("p", { className: "origin", dataset: { privacy: origin.privacy ?? "", tone }, text: originText(origin) });
}

function assistantNode(item: Extract<Item, { kind: "assistant" }>): HTMLElement {
  const body = el("div", { className: "rich" });
  renderRich(body, item.text);
  return el("div", { className: "msg msg-ai" }, [body, item.origin !== undefined ? originNode(item.origin) : null]);
}

function toolStateText(item: Extract<Item, { kind: "tool" }>): string {
  if (item.state === "running") return t("toolRunning");
  if (item.state === "declined") return t("toolDeclined");
  const summary = item.summary !== undefined ? localized(item.summary) : "";
  if (item.state === "failed") return item.reason !== undefined ? localized(item.reason) : summary || t("toolFailed");
  return summary;
}

/** The tool whose whole output `GET /output` holds (the TUI's /salida: the last command run). */
const OUTPUT_TOOL = "run_command";

function toolNode(item: Extract<Item, { kind: "tool" }>): HTMLElement {
  const decision = item.decision === "approved" ? t("toolApproved") : item.decision === "denied" ? t("toolDenied") : "";
  const head = el("p", { className: "tool-head" }, [
    el("span", { className: "tool-name", text: item.name }),
    el("code", { className: "tool-target", text: revealText(item.target) }),
    el("span", { className: "tool-state", text: toolStateText(item) }),
    decision !== "" ? el("span", { className: "tool-decision", dataset: { decision: item.decision ?? "" }, text: decision }) : null,
  ]);
  const tail = item.output.slice(-TOOL_TAIL);
  const cut = item.output.length > TOOL_TAIL;
  const output = tail.length > 0 ? el("pre", { className: "tool-output", tabindex: "0", "aria-label": cut ? t("outputTail", { n: TOOL_TAIL }) : t("outputLabel") }, [el("code", { text: tail.join("\n") })]) : null;
  // "Salida completa" (P23, S6-R1-11) opens the output viewer; only the newest command's card shows it (see render).
  const full = cut && item.name === OUTPUT_TOOL ? el("p", { className: "out-actions out-latest" }, [el("button", { type: "button", className: "btn btn-ghost out-full", dataset: { output: "open" }, text: t("toolOutput") })]) : null;
  const diff = item.diff !== undefined ? el("details", { className: "tool-diff" }, [el("summary", { text: `${t("toolDiff")} · +${item.diff.added} −${item.diff.removed}` }), diffNode(item.diff)]) : null;
  return el("div", { className: "msg tool", dataset: { state: item.state } }, [head, output, full, diff]);
}

function summaryNode(item: Extract<Item, { kind: "summary" }>): HTMLElement {
  const text = summaryParts(item.summary)
    .map((part) => (part[0] === "ms" ? formatElapsed(part[1], lang()) : t(part[0], part[1])))
    .join(" · ");
  return el("p", { className: "msg turn-summary", text });
}

/** Every LoopError kind with its next step (P78; the TUI's loopErrorLines). */
const ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  rate_limited: "errorRate", all_failed: "errorAllFailed", no_providers: "errorNoProviders", http: "errorHttp", stream_broken: "errorBroken",
  stall: "errorStall", network: "errorNetwork", aborted: "errorAborted", malformed: "errorMalformed", empty: "errorEmpty",
};

function errorNode(item: Extract<Item, { kind: "error" }>): HTMLElement {
  const key = ERROR_KEYS[item.errorKind];
  const tone = item.errorKind === "aborted" ? "warn" : "error";
  return el("p", { className: "msg line", dataset: { tone, errorKind: item.errorKind }, role: tone === "error" ? "alert" : "status", text: key !== undefined ? t(key) : t("errorGeneric", { k: item.errorKind }) });
}

/** "Pensamiento · 2.3 s · Alt+T" (the TUI's "Pensó 2,3 s · Ctrl+T", P09): a button that opens this thought. */
function thoughtNode(item: Extract<Item, { kind: "thought" }>): HTMLElement {
  const label = item.ms >= THOUGHT_SHOWN_MS ? t("thoughtLine", { s: formatElapsed(item.ms, lang()) }) : t("thoughtLineNoTime");
  const button = el("button", { type: "button", className: "thought-btn", title: t("thoughtOpen"), dataset: { thought: item.id } }, [
    el("span", { className: "thought-glyph", "aria-hidden": "true", text: "✻" }),
    el("span", { text: label }),
  ]);
  return el("p", { className: "msg line thought" }, [button]);
}

export function itemNode(item: Item): HTMLElement {
  switch (item.kind) {
    case "user":
      return el("div", { className: "msg msg-user" }, [el("div", { className: "bubble", text: item.text })]);
    case "assistant":
      return assistantNode(item);
    case "tool":
      return toolNode(item);
    case "thought":
      return thoughtNode(item);
    case "notice":
      return el("p", { className: "msg line", dataset: { tone: item.tone }, text: localized(item.text) });
    case "info":
      return el("p", { className: "msg line", dataset: { tone: item.tone }, text: localized(item.text) });
    case "summary":
      return summaryNode(item);
    case "error":
      return errorNode(item);
    case "line":
      return el("p", { className: "msg line", text: t(item.key, item.vars) });
    case "handoff":
      return handoffNode(item);
    case "shell":
      return shellNode(item);
    case "card":
      return cardNode(item);
  }
}

export interface TranscriptView {
  render(items: readonly Item[]): void;
  /** Redraws every item (a language switch). */
  refresh(): void;
}

export interface TranscriptActions {
  /** A thought block was clicked; `n` counts from the newest (1), as Alt+T and /pensamiento do. */
  readonly openThought: (n: number) => void;
  /** "Salida completa" on the newest command's card. */
  readonly openOutput: () => void;
}

const NO_ACTIONS: TranscriptActions = { openThought: () => undefined, openOutput: () => undefined };

/** The newest item whose output `GET /output` holds: a `!` card or a run_command card. */
function latestOutputId(items: readonly Item[]): string | undefined {
  return [...items].reverse().find((item) => item.kind === "shell" || (item.kind === "tool" && item.name === OUTPUT_TOOL))?.id;
}

export function createTranscriptView(column: HTMLElement, actions: TranscriptActions = NO_ACTIONS): TranscriptView {
  let drawn = new Map<string, { readonly item: Item; readonly node: HTMLElement }>();
  let last: readonly Item[] = [];
  column.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const thought = event.target.closest<HTMLElement>("[data-thought]");
    if (thought !== null) actions.openThought(thoughtFromEnd(last, thought.dataset.thought ?? ""));
    else if (event.target.closest("[data-output=open]") !== null) actions.openOutput();
  });
  const view: TranscriptView = {
    render(items) {
      last = items;
      const next = new Map<string, { readonly item: Item; readonly node: HTMLElement }>();
      const nodes = items.map((item) => {
        const old = drawn.get(item.id);
        const node = old !== undefined && old.item === item ? old.node : itemNode(item);
        next.set(item.id, { item, node });
        return node;
      });
      drawn = next;
      // Items are appended or changed in place, so only the nodes that differ move (no replayed fade-in).
      nodes.forEach((node, index) => {
        const present = column.children[index];
        if (present === node) return;
        if (present === undefined) column.append(node);
        else column.replaceChild(node, present);
      });
      while (column.children.length > nodes.length) column.lastElementChild?.remove();
      // The output viewer shows the newest command's output, so only that card offers it.
      const latest = latestOutputId(items);
      for (const [id, { node }] of drawn) node.toggleAttribute("data-latest-output", id === latest);
    },
    refresh() {
      drawn = new Map();
      view.render(last);
    },
  };
  return view;
}
