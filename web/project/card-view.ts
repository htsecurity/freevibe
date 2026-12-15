/**
 * One pending card on the page (web spec §5.4): title tinted by tone, the detail (card-detail.ts), the
 * body, the numbered options the server offered (never more), a note or name field when the chosen option
 * asks for one, and the hint. Keys and clicks go through the F3 guard (guard.ts); the host (cards.ts)
 * routes keys here and sends the answer.
 */
import { inheritedActivation, watchCardFocus } from "./card-intent.js";
import { describeApproval } from "./card-description.js";
import { planeGet } from "../api.js";
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import type { PromptWire, WirePromptOption } from "../../src/web/protocol.js";
import { detailView, diffNode } from "./card-detail.js";
import { clickCounts, deliberatePointer, guardKey, openGuard, restartGuard, type GuardCard, type GuardKey, type GuardState, type GuardTimes, type PointerFacts } from "./guard.js";
import { isRecord } from "./wire-check.js";

export interface CardAnswer {
  readonly value: string;
  readonly note?: string;
  readonly field?: string;
  /** §7.5: the ticked entries of the sandbox apply review. */
  readonly selection?: readonly number[];
}

/** What the host did with an answer: closed, kept open (425, 422, network) with a message, or gone. */
export type AnswerOutcome = "closed" | "kept";

export interface CardContext {
  readonly times: GuardTimes;
  readonly typing: boolean;
  readonly restored: boolean;
  /**
   * A hub card this tab did not ask for, or that arrived while the user typed (S5-R2-01): it opens unarmed
   * with the long guard; after the guard a ↓ or a click on the card arms it, and only then can it answer.
   */
  readonly foreign?: boolean;
  readonly answer: (answer: CardAnswer) => Promise<AnswerOutcome>;
  /** A key that was text for a message landed on the card: the user is typing. */
  readonly onTyped: () => void;
  /** What the user did on the same card before it was drawn again (UI-02-REG, `CardHandle.carry`). */
  readonly carry?: CardCarry;
}

/** What a card keeps when it is drawn again in another language: the ticked entries and an open note's text. */
export interface CardCarry {
  readonly selection?: readonly number[];
  readonly stage?: { readonly value: string; readonly text: string };
}

export interface CardHandle {
  readonly node: HTMLElement;
  readonly prompt: PromptWire;
  /** Applies a key; true when the card used it. */
  key(key: GuardKey): boolean;
  focus(): void;
  restart(): void;
  armed(): boolean;
  /** What to carry into the same card drawn again (cards.ts, on a language switch). */
  carry(): CardCarry;
}

const now = (): number => performance.now();
let counter = 0;

function optionText(index: number, option: WirePromptOption, label?: string): string {
  return `${index + 1}. ${label ?? localized(option.label)}`;
}

export function mountCard(prompt: PromptWire, context: CardContext): CardHandle {
  watchCardFocus(document);
  counter += 1;
  const titleId = `pcard-title-${counter}`;
  const detail = detailView(prompt.kind, prompt.detail, { id: prompt.id, ...(prompt.scope.kind === "project" ? { pid: prompt.scope.pid } : {}) });
  let fullDiff = !detail.truncated;
  let pointer: (PointerFacts & { id:number; target:HTMLButtonElement; released:boolean }) | undefined;
  let movedSinceArm = false;
  let busy = false;
  let stage: WirePromptOption | undefined;
  /** The open note or name field, while `stage` is set. */
  let stageInput: HTMLInputElement | HTMLTextAreaElement | undefined;
  /** The pointer press that armed a foreign card: its own click answers nothing. */
  let armingPress = false;

  const visible = (): readonly WirePromptOption[] => prompt.card.options.filter((option) => option.requires !== "full-diff" || fullDiff);
  const guardCard = (): GuardCard => ({ values: visible().map((option) => option.value), defaultValue: prompt.card.defaultValue, cancelValue: prompt.card.cancelValue, keyGuardMs: prompt.card.keyGuardMs });
  let state: GuardState = openGuard(guardCard(), now(), { typing: context.typing, restored: context.restored, foreign: context.foreign === true }, context.times);

  const options = el("div", { className: "pcard-options", role: "group", "aria-labelledby": titleId });
  const hint = el("p", { className: "pcard-hint", role:"status" });
  const message = el("p", { className: "pcard-msg", role: "alert", hidden: true });
  const extra = el("div", { className: "pcard-extra", hidden: true });
  const detailHost = el("div", { className: "pcard-detail-host" }, detail.node !== undefined ? [detail.node] : []);
  const body = detail.replacesBody === true ? [] : prompt.card.body.map((line) => el("p", { className: "pcard-body", text: localized(line) }));
  // S9a-R1-09: a reset's deleted files follow the body line that introduces them, so both sit above the foot.
  const bodyInFoot = detail.trailing === undefined;
  // DOM order is reading and Tab order (S5-R2-04): the title, the cut-diff warning and an answer error, the
  // command or diff, then the foot (the question, the options, a note field and the hint), which the project
  // page pins to the bottom of a card taller than its region (S5-R2-03, the apply review S9a-R2-03).
  const foot = el("div", { className: "pcard-foot" }, [
    ...(bodyInFoot ? body : []),
    detail.values,
    options,
    extra,
    hint,
  ]);
  const node = el("section", { className: "pcard", tabindex: "-1", role: "group", "aria-labelledby": titleId, dataset: { tone: prompt.card.tone, promptId: prompt.id, kind: prompt.kind } }, [
    el("p", { className: "pcard-title", id: titleId, text: localized(prompt.card.title) }),
    partialNote(),
    message,
    detailHost,
    ...(bodyInFoot ? [] : [...body, ...(detail.trailing !== undefined ? [detail.trailing] : [])]),
    foot,
  ]);
  describeApproval<HTMLElement>(node,detailHost,body,detail.values,hint,titleId);

  function partialNote(): HTMLElement | null {
    if (detail.diff === undefined) return null;
    const open = el("button", { type: "button", className: "btn", dataset: { fullDiff: "1" }, text: t("cardDiffOpen") });
    open.addEventListener("click", () => void loadFullDiff(open));
    return el("div", { className: "pcard-partial" }, [el("p", { text: t("cardDiffPartial", { shown: detail.diff.shown, total: detail.diff.total }) }), open]);
  }

  async function loadFullDiff(button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    const result = await planeGet(`/app/api/prompts/${prompt.id}/diff`, (data) => (isRecord(data) && Array.isArray(data.lines) ? data : undefined));
    if (!result.ok) {
      button.disabled = false;
      return say(t("cardDiffFailed"));
    }
    fullDiff = true;
    detailHost.replaceChildren(diffNode({ lines: result.data.lines as never }));
    button.closest(".pcard-partial")?.remove();
    // Opening the whole change is a deliberate act: it arms the card (the TUI's `d`).
    state = guardKey(guardCard(), state, { type: "deliberate" }, now()).state;
    renderOptions();
    node.focus();
  }

  function say(text: string | undefined): void {
    message.hidden = text === undefined;
    message.textContent = text ?? "";
  }

  function optionButton(option: WirePromptOption, index: number): HTMLButtonElement {
    const button = el("button", { type: "button", className: "pcard-opt", dataset: { value: option.value, tone: option.tone ?? "normal" }, text: optionText(index, option, detail.optionState?.(option.value)?.label) });
    button.addEventListener("pointerdown", (event) => {
      pointer = event.isPrimary && event.isTrusted && event.button===0
        ? { downAt: now(), moved: movedSinceArm, pointerType: event.pointerType, id:event.pointerId, target:button, released:false }
        : undefined;
    });
    button.addEventListener("pointercancel", () => {pointer=undefined;});
    button.addEventListener("pointerup", (event) => {
      if(!pointer||!event.isTrusted||pointer.id!==event.pointerId||pointer.target!==button||event.button!==0
        ||!button.contains(document.elementFromPoint(event.clientX,event.clientY))) {pointer=undefined;return;}
      pointer.released=true;
    });
    button.addEventListener("click", (event) => onClick(option, event));
    return button;
  }

  /**
   * The option buttons are built once per set of shown options and updated in place, so a focused option
   * survives a key (S5-R2-02). When an option held focus, focus follows the highlight: Enter on a focused
   * option is that option's own click, so it must be the highlighted one.
   */
  function renderOptions(): void {
    const shown = visible();
    const optionFocused = document.activeElement instanceof HTMLElement && options.contains(document.activeElement);
    // An option's label and state can follow the detail (the apply review's ticks, S9): the set is rebuilt when they change.
    const signature = (option: WirePromptOption, index: number): string => `${option.value}\t${optionText(index, option, detail.optionState?.(option.value)?.label)}`;
    const built = [...options.querySelectorAll<HTMLButtonElement>(".pcard-opt")].map((button) => `${button.dataset.value ?? ""}\t${button.textContent}`);
    if (built.join("\n") !== shown.map(signature).join("\n")) options.replaceChildren(...shown.map(optionButton));
    const buttons = [...options.querySelectorAll<HTMLButtonElement>(".pcard-opt")];
    buttons.forEach((button, index) => {
      button.disabled = detail.optionState?.(button.dataset.value ?? "")?.disabled === true;
      if (index === state.index) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
    if (optionFocused) (buttons[state.index] ?? buttons.find((button) => button === document.activeElement) ?? node).focus();
    hint.textContent = state.armed ? t("cardHint", { n: shown.length }) : t(context.foreign === true && !context.typing ? "cardForeignHint" : "cardTypingHint");
    node.dataset.armed = String(state.armed);
  }

  function onClick(option: WirePromptOption, event: MouseEvent): void {
    // A click with no pointer (Enter or Space on a focused button, assistive tech) has detail 0.
    const facts = event.detail === 0 ? undefined : pointer;
    pointer = undefined;
    if (event.detail !== 0 && armingPress) {
      armingPress = false;
      return;
    }
    if(!node.isConnected || busy || stage || document.hidden) return;
    if(event.detail!==0) {
      if(!event.isTrusted||!facts?.released||event.currentTarget!==facts.target||
        !deliberatePointer(state,facts,now(),context.times.keyGuardMs,context.foreign===true)){
        hint.textContent=t("cardClickGuard");
        return;
      }
    } else {
      // A focused option can be explicitly activated with Tab + Enter or a screen reader.
      const tabbed=event.isTrusted && document.activeElement===event.currentTarget && !context.foreign
        &&now()>=state.openedAt+state.guardMs;
      if(!tabbed && (!event.isTrusted||!clickCounts(state,undefined,now()))) {hint.textContent=t("cardClickGuard");return;}
    }
    choose(option.value);
  }

  function choose(value: string): void {
    // An option the detail's state rules out now (nothing ticked for it) is not sent, by click or by key.
    if (detail.optionState?.(value)?.disabled === true) return say(t("applyOptUnavailable"));
    const option = prompt.card.options.find((item) => item.value === value);
    if (option?.note !== undefined || option?.field !== undefined) return openStage(option);
    const selection = value === prompt.card.cancelValue ? undefined : detail.selection?.();
    void send({ value, ...(selection !== undefined ? { selection } : {}) });
  }

  function openStage(option: WirePromptOption, text?: string): void {
    stage = option;
    const label = option.note !== undefined ? localized(option.note.prompt) : localized(option.field?.label);
    const input = option.note !== undefined
      ? el("textarea", { className: "text-input pcard-note", rows: "2", maxlength: "4000", "aria-label": label })
      : el("input", { type: "text", className: "text-input pcard-note", maxlength: String(option.field?.maxLength ?? 120), "aria-label": label, autocomplete: "off" });
    if (text !== undefined) input.value = text;
    stageInput = input;
    const submit = el("button", { type: "button", className: "btn btn-primary", text: t("cardNoteSend") });
    const go = (): void => {
      const text = input.value.trim();
      if ((option.note?.required === true || option.field !== undefined) && text === "") return;
      void send(option.note !== undefined ? { value: option.value, ...(text !== "" ? { note: text } : {}) } : { value: option.value, field: text });
    };
    submit.addEventListener("click", go);
    input.addEventListener("keydown", (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        go();
      }
    });
    extra.replaceChildren(el("label", { className: "field-label", text: label }), input, submit);
    extra.hidden = false;
    input.focus();
  }

  async function send(answer: CardAnswer): Promise<void> {
    if (busy) return;
    busy = true;
    say(undefined);
    const outcome = await context.answer(answer);
    busy = false;
    if (outcome === "kept") say(t("cardFailed"));
  }

  /** Puts back what `carry` kept: the ticks (the options' words follow them), then an open note and its text. */
  function restoreCarry(carry: CardCarry | undefined): void {
    if (carry === undefined) return;
    if (carry.selection !== undefined) detail.restoreSelection?.(carry.selection);
    const kept = carry.stage;
    const option = kept !== undefined ? prompt.card.options.find((item) => item.value === kept.value) : undefined;
    if (kept !== undefined && option !== undefined) openStage(option, kept.text);
  }

  // A foreign card is armed by a press on it after its guard (the mouse's ↓); that press answers nothing.
  node.addEventListener("pointerdown", () => {
    armingPress = false;
    if (context.foreign !== true || state.armed || now() < state.openedAt + state.guardMs) return;
    state = guardKey(guardCard(), state, { type: "deliberate" }, now()).state;
    movedSinceArm = false;
    armingPress = true;
    renderOptions();
  });
  const detailInput = (target: EventTarget | null): boolean => target instanceof HTMLInputElement && detailHost.contains(target);
  node.addEventListener("pointermove", (event) => {
    if (event.isTrusted && event.buttons===0) movedSinceArm = true;
  });
  node.addEventListener("keydown", (event) => {
    if (inheritedActivation(event, state.armed)) {
      event.preventDefault();
      hint.textContent = t("cardClickGuard");
      return;
    }
    if(event.isComposing)return;
    if(event.repeat && (event.key==="Enter"||event.key===" "||/^[1-9]$/u.test(event.key)) && !stage){event.preventDefault();return;}
    const inNote = stage !== undefined && event.target instanceof HTMLElement && event.target.classList.contains("pcard-note");
    // Typing a note is text; Esc still cancels the card from there (§5.4 rule 2).
    if (inNote && event.key !== "Escape") return;
    // Space or Enter on a focused button is that button's own click: an option answers itself (keyboard
    // activation, guarded in onClick), never the highlighted one; the full-diff and note buttons do their job.
    if ((event.key === " " || event.key === "Enter") && event.target instanceof HTMLButtonElement) return;
    // Space and Enter on a form control of the detail (a per-file box of the apply review) are that
    // control's own: Space ticks the box, Enter never answers the card from there (S9a-R2-02). Digits,
    // arrows and Esc still reach the guard.
    if ((event.key === " " || event.key === "Enter") && detailInput(event.target)) return;
    const key = keyOf(event);
    if (key === undefined) return;
    if (handle.key(key)) event.preventDefault();
  });
  node.addEventListener("paste", (event) => {
    if (stage !== undefined) return;
    event.preventDefault();
    handle.key({ type: "paste" });
  });

  const handle: CardHandle = {
    node, prompt,
    key(key) {
      const wasArmed = state.armed;
      const step = guardKey(guardCard(), state, key, now());
      state = step.state;
      if (!wasArmed && state.armed) movedSinceArm = false;
      if (step.typed === true) context.onTyped();
      renderOptions();
      // S7-R3-02, S9a-R2-03: the highlight never moves to an answer out of sight (the cards region scrolls).
      if (key.type === "arrow") options.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
      if (step.focusCard === true) node.focus();
      if (step.chosen !== undefined) choose(step.chosen);
      return key.type !== "char" || step.chosen !== undefined || step.typed === true;
    },
    focus: () => node.focus(),
    restart() {
      movedSinceArm=false;
      pointer=undefined;
      state = restartGuard(state, now());
    },
    armed: () => state.armed,
    carry() {
      const selection = detail.selection?.();
      return {
        ...(selection !== undefined ? { selection } : {}),
        ...(stage !== undefined && stageInput !== undefined ? { stage: { value: stage.value, text: stageInput.value } } : {}),
      };
    },
  };
  restoreCarry(context.carry);
  detail.onChange?.(() => {
    say(undefined);
    renderOptions();
  });
  renderOptions();
  return handle;
}

/** The guard's view of a key event; undefined for keys the card leaves alone (Tab, modifiers…). */
export function keyOf(event: KeyboardEvent): GuardKey | undefined {
  if (event.isComposing || event.metaKey || event.altKey) return undefined;
  // Ctrl+P / Ctrl+N move like ↑ / ↓, as in the TUI's select lists (P108); other Ctrl keys stay with the browser.
  if (event.ctrlKey) return event.key === "p" || event.key === "n" ? { type: "arrow", dir: event.key === "n" ? 1 : -1 } : undefined;
  if (event.key === "Escape") return { type: "escape" };
  if (event.key === "ArrowDown") return { type: "arrow", dir: 1 };
  if (event.key === "ArrowUp") return { type: "arrow", dir: -1 };
  if (event.key === "Enter" && !event.shiftKey) return { type: "enter" };
  return event.key.length === 1 ? { type: "char", text: event.key } : undefined;
}
