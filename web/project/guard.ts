/**
 * The type-ahead model of a pending card (web spec §5.4 F3), a port of the TUI's select-list.ts
 * (openSelect, selectKey, arm) and rich-screen.ts (typingAhead, guardTyping) over browser keys. Pure:
 * `now` is passed in, so tests drive it with a fake clock.
 *
 * - A card opened while the user is typing ahead starts unarmed: nothing highlighted, Enter and digits do
 *   nothing; the first arrow after the guard arms it on the cancel option when offered (else the first).
 * - While armed, a lone digit answers that option, Enter the highlighted one; any other text (or a paste)
 *   unarms it, because the user is typing a message.
 * - Esc answers the cancel value at any time; it is the safe answer.
 * - A click counts only when the card is armed, its pointerdown came after arming and after the guard,
 *   and, for a mouse, the pointer moved inside the card after arming.
 */

export interface GuardTimes {
  readonly keyGuardMs: number;
  readonly typingPauseMs: number;
  readonly typingKeyGuardMs: number;
}

/** The card as the guard sees it: the option values shown, in order. */
export interface GuardCard {
  readonly values: readonly string[];
  readonly defaultValue: string;
  readonly cancelValue: string;
  /** 0: an unguarded card (not a permission or consent); it opens armed and answers at once. */
  readonly keyGuardMs: number;
}

export interface GuardState {
  /** The highlighted option; -1 while unarmed. */
  readonly index: number;
  readonly armed: boolean;
  /** When the guard (re)started. */
  readonly openedAt: number;
  readonly guardMs: number;
  /** When the card was armed (its opening for a card that opened armed). */
  readonly armedAt: number;
}

export type GuardKey =
  | { readonly type: "arrow"; readonly dir: 1 | -1 }
  | { readonly type: "enter" }
  | { readonly type: "escape" }
  | { readonly type: "char"; readonly text: string }
  | { readonly type: "paste" }
  /** A deliberate act that arms the card (opening its full diff, the TUI's `d`). */
  | { readonly type: "deliberate" };

export interface GuardStep {
  readonly state: GuardState;
  readonly chosen?: string;
  /** The first arrow armed the card: focus moves into it. */
  readonly focusCard?: true;
  /** The key was text for a message, not an answer: it counts as typing ahead. */
  readonly typed?: true;
}

export interface PointerFacts {
  readonly downAt: number;
  readonly moved: boolean;
  readonly pointerType: string;
}

const MAX_DIGIT = 9;

/** §5.4 rule 1: the composer holds text, or a key went into it (or into a card) within the typing pause. */
export function isTypingAhead(composerText: string, lastTypedAt: number | undefined, now: number, typingPauseMs: number): boolean {
  return composerText !== "" || (lastTypedAt !== undefined && now - lastTypedAt < typingPauseMs);
}

function defaultIndex(card: GuardCard): number {
  return Math.max(0, card.values.indexOf(card.defaultValue));
}

export interface OpenHow {
  readonly typing: boolean;
  readonly restored: boolean;
  /**
   * A hub card this tab did not ask for (another tab or session opened a folder), or one that arrived while
   * the user typed: it opens unarmed with the long guard even when the card itself is unguarded (S5-R2-01).
   */
  readonly foreign?: boolean;
}

/** Opens a card: unarmed while typing; the long guard while typing or for a prompt restored at boot. */
export function openGuard(card: GuardCard, now: number, how: OpenHow, times: GuardTimes): GuardState {
  const foreign = how.foreign === true;
  if (card.keyGuardMs === 0 && !foreign) return { index: defaultIndex(card), armed: true, openedAt: now, guardMs: 0, armedAt: now };
  const guardMs = how.typing || how.restored || foreign ? Math.max(card.keyGuardMs, times.typingKeyGuardMs) : card.keyGuardMs;
  if (how.typing || foreign) return { index: -1, armed: false, openedAt: now, guardMs, armedAt: Number.POSITIVE_INFINITY };
  return { index: defaultIndex(card), armed: true, openedAt: now, guardMs, armedAt: now };
}

/** §5.4 rule 4: the guard starts again at first paint, on window focus and when the page becomes visible. */
export function restartGuard(state: GuardState, now: number): GuardState {
  return { ...state, openedAt: now };
}

function arm(card: GuardCard, state: GuardState, now: number): GuardState {
  const cancel = card.values.indexOf(card.cancelValue);
  return { ...state, armed: true, index: cancel >= 0 ? cancel : 0, armedAt: now };
}

const unarm = (state: GuardState): GuardState => ({ ...state, armed: false, index: -1, armedAt: Number.POSITIVE_INFINITY });

function digitValue(card: GuardCard, text: string): string | undefined {
  if (!/^[1-9]$/u.test(text)) return undefined;
  const digit = Number(text);
  return digit <= Math.min(MAX_DIGIT, card.values.length) ? card.values[digit - 1] : undefined;
}

function armedKey(card: GuardCard, state: GuardState, key: GuardKey): GuardStep {
  const last = Math.max(0, card.values.length - 1);
  switch (key.type) {
    case "char": {
      const chosen = [...key.text].length === 1 ? digitValue(card, key.text) : undefined;
      return chosen !== undefined ? { state, chosen } : { state: unarm(state), typed: true };
    }
    case "arrow":
      return { state: { ...state, index: Math.min(last, Math.max(0, state.index + key.dir)) } };
    case "enter": {
      const chosen = card.values[state.index];
      return chosen !== undefined ? { state, chosen } : { state };
    }
    default:
      return { state };
  }
}

/** Applies one key at `now`. */
export function guardKey(card: GuardCard, state: GuardState, key: GuardKey, now: number): GuardStep {
  if (key.type === "escape") return { state, chosen: card.cancelValue };
  if (key.type === "paste") return { state: unarm(state) };
  if (key.type === "deliberate") return { state: state.armed ? state : arm(card, state, now) };
  if (now < state.openedAt + state.guardMs) return key.type === "char" ? { state, typed: true } : { state };
  if (!state.armed) {
    if (key.type === "arrow") return { state: arm(card, state, now), focusCard: true };
    return key.type === "char" ? { state, typed: true } : { state };
  }
  return armedKey(card, state, key);
}

/** §5.4 rule 5: whether a click on an option answers. `pointer` is undefined for keyboard or assistive activation. */
export function clickCounts(state: GuardState, pointer: PointerFacts | undefined, now: number): boolean {
  if (!state.armed) return false;
  const since = Math.max(state.armedAt, state.openedAt + state.guardMs);
  if (pointer === undefined) return now >= since;
  if (pointer.downAt < since) return false;
  return pointer.pointerType !== "mouse" || pointer.moved;
}

/** Fresh pointer intent is independent from unfinished typing. It never arms the keyboard.
 * A foreign card still requires the separate arming press. Checked for the same option at down and up. */
export function deliberatePointer(state:GuardState, pointer:PointerFacts | undefined, now:number, guardMs:number, foreign:boolean):boolean {
  if(!pointer || pointer.downAt > now || now-pointer.downAt > 8000) return false;
  if(foreign) return clickCounts(state,pointer,now);
  const since=Math.max(state.openedAt+Math.min(state.guardMs,guardMs),state.armed?state.armedAt:0);
  return pointer.downAt>=since && (pointer.pointerType==="mouse"?pointer.moved:pointer.pointerType==="touch"||pointer.pointerType==="pen");
}
