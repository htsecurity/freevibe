/**
 * The pinned card region of a page (web spec §5.4): the first pending prompt is shown above the composer
 * (project cards) or at the top of the page (hub cards: folder gate, consents). It applies the F3 rules
 * around the card: focus moves to the card only when the user is not typing ahead; ↑↓ reach the card from
 * the composer (a hub card: from any text field or the page); Esc cancels the card from anywhere; the
 * guard restarts at first paint, on window focus and when the page becomes visible. Answers go to `POST /app/api/prompts/:id/answer`; a 425 or 422 keeps the
 * card open, a 409 or 404 drops it (another tab answered, or it closed).
 */
import { planePost } from "../api.js";
import { checks } from "../envelope.js";
import type { PromptWire } from "../../src/web/protocol.js";
import { mountCard, type AnswerOutcome, type CardAnswer, type CardCarry, type CardHandle } from "./card-view.js";
import { isTypingAhead } from "./guard.js";
import { foldedForeignCard } from "./hub-bar.js";
import { guardTimes } from "./meta.js";
import { onLangChange } from "../i18n.js";

export interface TypingSource {
  readonly composerText: () => string;
  readonly lastTypedAt: () => number | undefined;
  readonly noteTyped: () => void;
  /** The composer element, for the ↑↓ rule. */
  readonly composer: () => HTMLElement | undefined;
  /** Where else ↑↓ reach the card from (the hub cards: any text field or the page itself, S5-R3-02). */
  readonly arrowsFrom?: (target: EventTarget | null) => boolean;
}

export interface CardHost {
  /**
   * Shows the first of `pending` (with `owned`, this tab's own card first); `restored` marks prompts that were
   * already pending when the page loaded.
   */
  sync(pending: readonly PromptWire[], restored: ReadonlySet<string>): void;
  /** Routes a page-level key to the card; true when it was used. */
  routeKey(event: KeyboardEvent): boolean;
  /** Closes the card locally (its answer was accepted, or it was answered elsewhere). */
  drop(id: string): void;
  current(): CardHandle | undefined;
  /** The shown card is one this tab did not ask for (see `owned`). */
  foreign(): boolean;
  /** Mounts the shown card again as this tab's own when `owned` now says it is (S5-R3-04). */
  reclaim(): void;
  /** Folds the shown card into its bar when it is another tab's (S5-R3-01). */
  foldForeign(): void;
  clear(): void;
}

/** The shown page's main heading (each page's h1 takes focus, tabindex -1). */
function shownHeading(): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>("h1[tabindex='-1']")].find((heading) => heading.getClientRects().length > 0);
}

/**
 * `onAnswer` runs as an answer leaves, before the server can report what it led to. `owned`, for hub cards
 * (S5-R2-01), says whether this tab asked for a card: one it did not ask for, or one that arrives while the
 * user types, opens unarmed with the long guard, never takes focus, and Esc from outside it leaves it alone.
 */
export function createCardHost(region: HTMLElement, typing: TypingSource, onAnswer?: (id: string, value: string, prompt: PromptWire) => void, owned?: (prompt: PromptWire) => boolean): CardHost {
  let handle: CardHandle | undefined;
  /** The shown card is one this tab did not ask for. */
  let unasked = false;
  let mounting: string | undefined;
  /** Folds the shown card when it is another tab's (hub-bar.ts). */
  let fold: (() => void) | undefined;
  const gone = new Set<string>();
  /** The last pending list and restored ids `sync` got, so a closed card makes way for the next (S5-R4-01). */
  let lastPending: readonly PromptWire[] = [];
  let lastRestored: ReadonlySet<string> = new Set();

  /** The card to show: this tab's own hub card before another tab's (S5-R4-01), else the first pending. */
  function pick(pending: readonly PromptWire[]): PromptWire | undefined {
    const open = pending.filter((prompt) => !gone.has(prompt.id));
    return (owned !== undefined ? open.find(owned) : undefined) ?? open[0];
  }

  async function answer(prompt: PromptWire, value: CardAnswer): Promise<AnswerOutcome> {
    if(!handle?.node.isConnected || handle.prompt.id!==prompt.id || gone.has(prompt.id)
      || !lastPending.some(item=>item.id===prompt.id)) return "closed";
    onAnswer?.(prompt.id, value.value, prompt);
    const result = await planePost(`/app/api/prompts/${prompt.id}/answer`, value, checks.closed);
    if (result.ok || result.status === 409 || result.status === 404) {
      host.drop(prompt.id);
      return "closed";
    }
    return "kept";
  }

  /**
   * `focus`: whether the card takes focus once shown (default: unless the user types or it is another tab's).
   * `carry`: what the user did on this same card before it is drawn again (a language switch, UI-02-REG).
   */
  async function mount(prompt: PromptWire, restored: boolean, focus?: boolean, carry?: CardCarry): Promise<void> {
    mounting = prompt.id;
    const times = await guardTimes();
    if (times === undefined || mounting !== prompt.id || gone.has(prompt.id)) return;
    const typingNow = isTypingAhead(typing.composerText(), typing.lastTypedAt(), performance.now(), times.typingPauseMs);
    unasked = owned !== undefined && !owned(prompt);
    const foreign = unasked || (owned !== undefined && typingNow);
    // A card this tab did not ask for is folded into a bar (S5-R3-01) and its hint is the foreign one: the
    // page's ↑↓ never reach it, whether or not the user was typing (S5-R3-03).
    handle = mountCard(prompt, { times, typing: typingNow && !unasked, foreign, restored, answer: (value) => answer(prompt, value), onTyped: typing.noteTyped, ...(carry !== undefined ? { carry } : {}) });
    const folded = unasked ? foldedForeignCard(prompt, handle.node) : undefined;
    fold = folded?.fold;
    region.replaceChildren(...(folded?.nodes ?? [handle.node]));
    region.hidden = false;
    // S9a-R3-04: the region is the one scroller; a new card starts at its title, not at the last card's offset.
    region.scrollTop = 0;
    const mounted = handle;
    requestAnimationFrame(() => mounted.restart());
    if (focus ?? (!typingNow && !unasked)) mounted.focus();
  }

  // UI-02: a card's words (title, options, hint, the folded bar) are drawn once in the language of the
  // moment, so a switch mounts the shown card again; it keeps focus only if it had it, and keeps what the
  // user did on it: the apply review's ticks and a note being typed (UI-02-REG).
  onLangChange(() => {
    if (handle === undefined) return;
    const prompt = handle.prompt;
    const hadFocus = handle.node.contains(document.activeElement);
    const carry = handle.carry();
    handle = undefined;
    void mount(prompt, lastRestored.has(prompt.id), hadFocus && !unasked, carry);
  });

  const restartAll = (): void => handle?.restart();
  window.addEventListener("focus", restartAll);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") restartAll();
  });

  const host: CardHost = {
    sync(pending, restored) {
      lastPending = pending;
      lastRestored = restored;
      const first = pick(pending);
      if (first === undefined) return host.clear();
      if (handle?.prompt.id === first.id || mounting === first.id) return;
      handle = undefined;
      void mount(first, restored.has(first.id));
    },
    routeKey(event) {
      if (handle === undefined || event.defaultPrevented) return false;
      const inCard = event.target instanceof Node && handle.node.contains(event.target);
      if (inCard) return false;
      if (event.key === "Escape") return unasked ? false : handle.key({ type: "escape" });
      const composer = typing.composer();
      const fromComposer = (composer !== undefined && event.target === composer) || typing.arrowsFrom?.(event.target) === true;
      // A card this tab did not ask for takes no page keys (S5-R2-01): it is armed from inside it.
      if (fromComposer && !unasked && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        handle.key({ type: "arrow", dir: event.key === "ArrowDown" ? 1 : -1 });
        // A deliberate arrow on an armed card (an unguarded question, or one armed after its guard) takes
        // the keys that follow, as the TUI's open prompt does: Enter then answers the highlighted option.
        if (handle.armed()) handle.focus();
        return true;
      }
      return false;
    },
    drop(id) {
      gone.add(id);
      if (handle?.prompt.id !== id && mounting !== id) return;
      host.clear();
      // The next pending card shows at once (S5-R4-01), not only when another frame arrives.
      host.sync(lastPending, lastRestored);
    },
    current: () => handle,
    foreign: () => handle !== undefined && unasked,
    foldForeign() {
      if (unasked) fold?.();
    },
    reclaim() {
      if (handle !== undefined && unasked && owned?.(handle.prompt) === true) {
        const prompt = handle.prompt;
        handle = undefined;
        void mount(prompt, false);
        return;
      }
      // This tab's own card may wait behind another tab's (S5-R4-01): show it now.
      host.sync(lastPending, lastRestored);
    },
    clear() {
      const hadFocus = handle !== undefined && handle.node.contains(document.activeElement);
      handle = undefined;
      mounting = undefined;
      fold = undefined;
      region.replaceChildren();
      region.hidden = true;
      // The hub host has no composer: focus goes to the page's heading, never to <body> (S5-R4-07).
      if (hadFocus) (typing.composer() ?? shownHeading())?.focus({ preventScroll: true });
    },
  };
  return host;
}
