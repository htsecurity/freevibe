/**
 * The web's sandbox apply review on the `confirm/sandbox-apply` card (web spec §7.5 step 3, F5, P64): every
 * entry in five groups (J0): blocked and flagged ones with the classifier's reasons and their risky lines,
 * then code (can run on your computer) and media. Code and media files start ticked, flagged ones unticked,
 * blocked and deleted ones have no box. The answer carries the ticked indices (`selection`); past 2,000
 * entries there are no boxes and only the group options apply. With boxes, each option names what it
 * writes (S9a-R1-03): "Aplicar {n} archivos" the ticked code and media files, "Aplicar también {k}
 * marcados" the ticked flagged ones too, and an
 * option with nothing ticked for it cannot be chosen (the danger option never writes the same as the safe
 * one). Paths and risky lines are the copy's text: every invisible character is spelled out.
 * Under the code header go the card's run lines (J0 §4.2: what freevibe couldn't read, what the project runs on
 * its own). J29: while a hook source is unreadable (`codeHeld`), code starts unticked, "Aplicar n archivos"
 * counts media only, "Aplicar también n archivos de código" writes the ticked code, and "Marcar todo" ticks
 * the whole code group.
 */
import { planePost } from "../api.js";
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import { diffNode, type DetailOwner, type OptionState } from "./card-detail.js";
import { fileDiffOf } from "./sandbox-model.js";
import type { WireLocalized } from "../../src/web/protocol.js";
import { revealText } from "./reveal.js";
import { isRecord, type Rec } from "./wire-check.js";

type Group = "blocked" | "flagged" | "code" | "media" | "deleted";

interface Entry {
  readonly index: number;
  readonly path: string;
  readonly kind: string;
  readonly group: Group;
  readonly applicable: boolean;
  readonly reasons: readonly WireLocalized[];
  readonly riskyLines: readonly string[];
}

export interface ApplyReviewView {
  readonly node: HTMLElement;
  /** The ticked indices, or undefined when per-file selection is not offered. */
  readonly selection: () => readonly number[] | undefined;
  /** The apply options worded by the ticked counts; undefined without boxes (the server's words stand). */
  readonly optionState: (value: string) => OptionState | undefined;
  readonly onChange: (listener: () => void) => void;
  /** Ticks exactly `indices` (UI-02-REG: a language switch draws the card again with the user's ticks). */
  readonly restore: (indices: readonly number[]) => void;
}

interface OptionWords {
  readonly many: MessageKey;
  readonly one: MessageKey;
  readonly none: MessageKey;
  readonly groups: readonly Group[];
  /** J29: the groups counted while code is held (default: `groups`). */
  readonly heldGroups?: readonly Group[];
}

/** The apply options' words by count: one, several, or none ticked (then it cannot be chosen). */
const OPTION_WORDS: Readonly<Record<string, OptionWords>> = {
  "apply-normal": { many: "applyOptNormal", one: "applyOptNormalOne", none: "applyOptNormalNone", groups: ["code", "media"], heldGroups: ["media"] },
  "apply-code": { many: "applyOptCode", one: "applyOptCodeOne", none: "applyOptCodeNone", groups: ["code"] },
  "apply-flagged": { many: "applyOptFlagged", one: "applyOptFlaggedOne", none: "applyOptFlaggedNone", groups: ["flagged"] },
};

function optionWords(value: string, ticked: (group: Group) => number, held: boolean): OptionState | undefined {
  const words = OPTION_WORDS[value];
  if (words === undefined) return undefined;
  const groups = held ? (words.heldGroups ?? words.groups) : words.groups;
  const count = groups.reduce((sum, group) => sum + ticked(group), 0);
  if (count === 0) return { label: t(words.none), disabled: true };
  return { label: count === 1 ? t(words.one) : t(words.many, { n: count, k: count }), disabled: false };
}

const GROUPS: readonly (readonly [Group, MessageKey])[] = [["blocked", "applyBlocked"], ["flagged", "applyFlagged"], ["code", "applyCode"], ["media", "applyMedia"], ["deleted", "applyDeleted"]];
const APPLICABLE: ReadonlySet<Group> = new Set<Group>(["flagged", "code", "media"]);
/** Ticked when the card opens: what the main option writes (media only while code is held, J29). */
const PRESELECTED: ReadonlySet<Group> = new Set<Group>(["code", "media"]);
const PRESELECTED_HELD: ReadonlySet<Group> = new Set<Group>(["media"]);
const KIND_MARK: Readonly<Record<string, string>> = { added: "+", modified: "~", deleted: "−" };
const isGroup = (value: unknown): value is Group => GROUPS.some(([group]) => group === value);
const strings = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const localizedList = (value: unknown): readonly WireLocalized[] =>
  Array.isArray(value) ? value.flatMap((item: unknown) => (isRecord(item) && typeof item.es === "string" && typeof item.en === "string" ? [{ es: item.es, en: item.en }] : [])) : [];

function entriesOf(review: Rec): readonly Entry[] {
  if (!Array.isArray(review.entries)) return [];
  return review.entries.flatMap((raw: unknown): Entry[] => {
    if (!isRecord(raw) || typeof raw.index !== "number" || typeof raw.path !== "string" || typeof raw.kind !== "string" || !isGroup(raw.group)) return [];
    const applicable = APPLICABLE.has(raw.group) && typeof raw.sha256 === "string";
    return [{ index: raw.index, path: raw.path, kind: raw.kind, group: raw.group, applicable, reasons: localizedList(raw.reasons), riskyLines: strings(raw.riskyLines) }];
  });
}

interface Box {
  readonly input: HTMLInputElement;
  readonly group: Group;
}

const UNAVAILABLE_KEY: Readonly<Record<"too-large" | "binary" | "unreadable", MessageKey>> = {
  "too-large": "applyDiffTooLarge",
  binary: "applyDiffBinary",
  unreadable: "applyDiffUnreadable",
};

/**
 * P64: "Ver cambios" fetches this entry's diff by the card's id and the entry's index (F13: the page never
 * names a path), once, and toggles it under the row.
 */
function diffToggle(entry: Entry, owner: Required<DetailOwner>): { readonly button: HTMLElement; readonly body: HTMLElement } {
  const body = el("div", { className: "apply-diff" });
  body.hidden = true;
  const button = el("button", { type: "button", className: "apply-diff-toggle", "aria-expanded": "false", text: t("applyDiffShow") });
  let loaded = false;
  const show = (open: boolean): void => {
    body.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    button.textContent = t(open ? "applyDiffHide" : "applyDiffShow");
  };
  const load = async (): Promise<void> => {
    body.replaceChildren(el("p", { className: "pcard-meta", text: t("applyDiffLoading") }));
    const result = await planePost(`/app/api/projects/${owner.pid}/sandbox/apply/diff`, { promptId: owner.id, index: entry.index }, fileDiffOf);
    if (!result.ok) {
      body.replaceChildren(el("p", { className: "pcard-meta", text: t("applyDiffFailed") }));
      return;
    }
    loaded = true;
    const view = result.data;
    body.replaceChildren(view.status === "ok" ? diffNode({ lines: view.lines }) : el("p", { className: "pcard-meta", text: t(UNAVAILABLE_KEY[view.reason]) }));
  };
  button.addEventListener("click", (event) => {
    event.preventDefault();
    const open = body.hidden === true;
    show(open);
    if (open && !loaded) void load();
  });
  return { button, body };
}

function entryNode(entry: Entry, selectable: boolean, boxes: Map<number, Box>, preselected: ReadonlySet<Group>, owner: DetailOwner | undefined): HTMLElement {
  const path = revealText(entry.path);
  const label = el("span", { className: "apply-path" }, [el("span", { className: "apply-kind", "aria-hidden": "true", text: KIND_MARK[entry.kind] ?? "·" }), el("code", { text: path })]);
  const head = selectable && entry.applicable
    ? (() => {
      const box = el("input", { type: "checkbox", className: "apply-box", "aria-label": t("applySelect", { path }) });
      box.checked = preselected.has(entry.group);
      boxes.set(entry.index, { input: box, group: entry.group });
      return el("label", { className: "apply-row-head" }, [box, label]);
    })()
    : el("div", { className: "apply-row-head" }, [label]);
  const reasons = entry.reasons.length > 0 ? el("p", { className: "apply-reasons", text: entry.reasons.map((reason) => localized(reason)).join(" · ") }) : null;
  const risky = entry.riskyLines.length > 0
    ? el("pre", { className: "apply-risky", tabindex: "0", "aria-label": t("applyRisky") }, [el("code", { text: entry.riskyLines.map(revealText).join("\n") })])
    : null;
  // The toggle shares the path's line, so a row is no taller than without it (the list keeps its rows readable).
  const diff = owner?.pid !== undefined && entry.kind !== "deleted" ? diffToggle(entry, { id: owner.id, pid: owner.pid }) : undefined;
  const top = diff === undefined ? head : el("div", { className: "apply-row-top" }, [head, diff.button]);
  return el("li", { className: "apply-row", dataset: { group: entry.group } }, [top, reasons, risky, diff?.body ?? null]);
}

/** The review list for the card, or undefined when the detail carries none. */
export function applyReviewView(detail: Rec | undefined, owner?: DetailOwner): ApplyReviewView | undefined {
  const review = detail !== undefined && isRecord(detail.applyReview) ? detail.applyReview : undefined;
  if (review === undefined) return undefined;
  const entries = entriesOf(review);
  const selectable = review.selectable === true;
  const held = review.codeHeld === true;
  const preselected = held ? PRESELECTED_HELD : PRESELECTED;
  const boxes = new Map<number, Box>();
  const codeExtras = (): HTMLElement[] => {
    const lines = localizedList(review.runLines).map((line) => el("p", { className: "apply-run-line", text: revealText(localized(line)) }));
    const markAll = held && selectable && entries.some((entry) => entry.group === "code" && entry.applicable)
      ? [el("button", { type: "button", className: "apply-mark-all", text: t("applyMarkAll") })]
      : [];
    return [...lines, ...markAll];
  };
  const sections = GROUPS.flatMap(([group, key]) => {
    const members = entries.filter((entry) => entry.group === group);
    if (members.length === 0) return [];
    return [el("section", { className: "apply-group", dataset: { group } }, [
      el("p", { className: "apply-group-title", text: t(key, { n: members.length }) }),
      ...(group === "code" ? codeExtras() : []),
      el("ul", { className: "apply-list" }, members.map((entry) => entryNode(entry, selectable, boxes, preselected, owner))),
    ])];
  });
  // S9a-R3-06: the list is the cards' scroller's content since R2-03, so it is no Tab stop of its own.
  const node = el("div", { className: "pcard-detail apply-review" }, [
    ...(selectable ? [] : [el("p", { className: "pcard-meta", text: t("applyTooMany") })]),
    ...sections,
  ]);
  const ticked = (group: Group): number => [...boxes.values()].filter((box) => box.group === group && box.input.checked).length;
  // "Marcar todo" (J29): ticks every code box, then tells the card its options changed.
  node.querySelector(".apply-mark-all")?.addEventListener("click", () => {
    for (const box of boxes.values()) if (box.group === "code") box.input.checked = true;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return {
    node,
    selection: () => (selectable ? [...boxes].filter(([, box]) => box.input.checked).map(([index]) => index) : undefined),
    optionState: (value) => (selectable ? optionWords(value, ticked, held) : undefined),
    onChange: (listener) => node.addEventListener("change", listener),
    restore: (indices) => {
      const ticked = new Set(indices);
      for (const [index, box] of boxes) box.input.checked = ticked.has(index);
    },
  };
}
