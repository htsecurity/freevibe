/**
 * The web card's type-ahead model (web spec §5.4 F3), pure: each case of tests/tui-type-ahead-prompt.test.ts
 * mirrored 1:1 against web/project/guard.ts with a fake clock, plus the web-only rules (paste unarms, Esc
 * cancels inside the guard, clicks need a pointerdown after arming and a move for a mouse). The browser
 * suite tests/e2e/typeahead.spec.ts runs the same matrix in Chromium.
 */
import { describe, expect, it } from "vitest";
import { clickCounts, deliberatePointer, guardKey, isTypingAhead, openGuard, restartGuard, type GuardCard, type GuardKey, type GuardState } from "../web/project/guard.js";

const TIMES = { keyGuardMs: 250, typingPauseMs: 1_500, typingKeyGuardMs: 1_000 };
const ordinary: GuardCard = { values: ["allow", "allow-session", "deny-tell"], defaultValue: "allow", cancelValue: "deny", keyGuardMs: 250 };
const dangerous: GuardCard = { values: ["deny", "allow", "deny-tell"], defaultValue: "deny", cancelValue: "deny", keyGuardMs: 250 };
const ENTER: GuardKey = { type: "enter" };
const DOWN: GuardKey = { type: "arrow", dir: 1 };
const ESC: GuardKey = { type: "escape" };
const char = (text: string): GuardKey => ({ type: "char", text });

/** Feeds keys in order at `at` ms; the first answer, or "unanswered". */
function feed(card: GuardCard, state: GuardState, keys: readonly (readonly [number, GuardKey])[]): { value: string; state: GuardState } {
  let current = state;
  for (const [at, key] of keys) {
    const step = guardKey(card, current, key, at);
    if (step.chosen !== undefined) return { value: step.chosen, state: step.state };
    current = step.state;
  }
  return { value: "unanswered", state: current };
}

describe("a card that opens while the user is typing ahead", () => {
  it.each([
    [dangerous, ENTER],
    [dangerous, char("2")],
    [ordinary, char("2")],
    [ordinary, char("1")],
    [ordinary, ENTER],
  ])("a typed key does not answer it (%#)", (card, key) => {
    const state = openGuard(card, 10_000, { typing: true, restored: false }, TIMES);
    expect(state.armed).toBe(false);
    expect(feed(card, state, [[10_300, key], [15_000, key]]).value).toBe("unanswered");
    expect(feed(card, state, [[10_300, key], [15_000, ESC]]).value).toBe("deny");
  });

  it("answers after a deliberate arrow key, starting on No when the card offers it", () => {
    const red = openGuard(dangerous, 0, { typing: true, restored: false }, TIMES);
    const armed = guardKey(dangerous, red, DOWN, 1_500);
    expect(armed.focusCard).toBe(true);
    expect(armed.state.index).toBe(0);
    expect(feed(dangerous, armed.state, [[1_600, ENTER]]).value).toBe("deny");
    const amber = openGuard(ordinary, 0, { typing: true, restored: false }, TIMES);
    expect(feed(ordinary, amber, [[1_500, DOWN], [1_600, ENTER]]).value).toBe("allow");
  });

  it("ignores an arrow key that arrives in the first second", () => {
    const state = openGuard(ordinary, 0, { typing: true, restored: false }, TIMES);
    expect(feed(ordinary, state, [[300, DOWN], [310, ENTER]]).value).toBe("unanswered");
    expect(feed(ordinary, state, [[300, DOWN], [310, ESC]]).value).toBe("deny");
  });

  it("typing that starts after the card opened cannot answer it either", () => {
    const state = openGuard(ordinary, 0, { typing: false, restored: false }, TIMES);
    const keys: (readonly [number, GuardKey])[] = [...[..."also fix"].map((c) => [300, char(c)] as const), [400, ENTER], [500, char("1")]];
    expect(feed(ordinary, state, keys).value).toBe("unanswered");
    expect(feed(ordinary, state, [...keys, [600, ESC]]).value).toBe("deny");
  });

  it("keeps the usual keys when the user was not typing", () => {
    const state = openGuard(ordinary, 0, { typing: false, restored: false }, TIMES);
    expect(state.armed).toBe(true);
    expect(state.index).toBe(0);
    expect(feed(ordinary, state, [[100, char("1")]]).value).toBe("unanswered");
    expect(feed(ordinary, state, [[300, char("1")]]).value).toBe("allow");
    expect(feed(ordinary, state, [[300, DOWN], [310, ENTER]]).value).toBe("allow-session");
  });

  it("the key that answered one card is not typing, so the next card opens armed", () => {
    expect(isTypingAhead("", undefined, 5_200, TIMES.typingPauseMs)).toBe(false);
    const next = openGuard(ordinary, 5_200, { typing: isTypingAhead("", undefined, 5_200, TIMES.typingPauseMs), restored: false }, TIMES);
    expect(feed(ordinary, next, [[5_500, char("1")]]).value).toBe("allow");
  });

  it("text typed into a card leaves it unarmed and still guards the next one", () => {
    const first = openGuard(ordinary, 0, { typing: false, restored: false }, TIMES);
    const typed = guardKey(ordinary, first, { type: "char", text: "1abc" }, 300);
    expect(typed.chosen).toBeUndefined();
    expect(typed.state.armed).toBe(false);
    expect(typed.typed).toBe(true);
    expect(feed(ordinary, typed.state, [[400, char("1")]]).value).toBe("unanswered");
    const typing = isTypingAhead("", 300, 500, TIMES.typingPauseMs);
    expect(typing).toBe(true);
    const second = openGuard(ordinary, 500, { typing, restored: false }, TIMES);
    expect(feed(ordinary, second, [[800, char("1")]]).value).toBe("unanswered");
  });

  it("opening the full diff arms a file card (the TUI's d)", () => {
    const state = openGuard(ordinary, 0, { typing: true, restored: false }, TIMES);
    const armed = guardKey(ordinary, state, { type: "deliberate" }, 50);
    expect(armed.state.armed).toBe(true);
    expect(feed(ordinary, armed.state, [[1_200, ENTER]]).value).toBe("allow");
  });
});

describe("web-only rules", () => {
  it("a paste unarms the card", () => {
    const state = openGuard(ordinary, 0, { typing: false, restored: false }, TIMES);
    const pasted = guardKey(ordinary, state, { type: "paste" }, 500);
    expect(pasted.state.armed).toBe(false);
    expect(feed(ordinary, pasted.state, [[600, ENTER]]).value).toBe("unanswered");
  });

  it("Esc cancels inside the guard, armed or not", () => {
    const state = openGuard(ordinary, 0, { typing: false, restored: false }, TIMES);
    expect(feed(ordinary, state, [[10, ESC]]).value).toBe("deny");
  });

  it("a prompt restored at boot uses the long guard; focus and visibility restart it", () => {
    const restored = openGuard(ordinary, 0, { typing: false, restored: true }, TIMES);
    expect(feed(ordinary, restored, [[600, char("1")]]).value).toBe("unanswered");
    expect(feed(ordinary, restored, [[1_100, char("1")]]).value).toBe("allow");
    const again = restartGuard(restored, 1_000);
    expect(feed(ordinary, again, [[1_100, char("1")]]).value).toBe("unanswered");
  });

  it("an unguarded card is armed and answers at once", () => {
    const card: GuardCard = { ...ordinary, keyGuardMs: 0 };
    expect(feed(card, openGuard(card, 0, { typing: true, restored: false }, TIMES), [[1, char("1")]]).value).toBe("allow");
  });

  it("a card this tab did not ask for opens unarmed with the long guard, even an unguarded one (S5-R2-01)", () => {
    const trust: GuardCard = { values: ["trust", "exit"], defaultValue: "trust", cancelValue: "exit", keyGuardMs: 0 };
    const state = openGuard(trust, 0, { typing: false, restored: false, foreign: true }, TIMES);
    expect(state.armed).toBe(false);
    expect(feed(trust, state, [[10, ENTER], [20, char("1")], [1_500, ENTER], [1_500, char("1")]]).value).toBe("unanswered");
    expect(feed(trust, state, [[500, DOWN], [600, ENTER]]).value).toBe("unanswered");
    expect(feed(trust, state, [[1_100, DOWN], [1_200, ENTER]]).value).toBe("exit");
    expect(feed(trust, state, [[10, ESC]]).value).toBe("exit");
  });

  it("a click counts only after arming, and a mouse must also have moved inside the card", () => {
    const unarmed = openGuard(ordinary, 0, { typing: true, restored: false }, TIMES);
    expect(clickCounts(unarmed, { downAt: 2_000, moved: true, pointerType: "mouse" }, 2_000)).toBe(false);
    const armed = guardKey(ordinary, unarmed, DOWN, 1_500).state;
    expect(clickCounts(armed, { downAt: 1_400, moved: true, pointerType: "mouse" }, 2_000)).toBe(false);
    expect(clickCounts(armed, { downAt: 1_600, moved: false, pointerType: "mouse" }, 2_000)).toBe(false);
    expect(clickCounts(armed, { downAt: 1_600, moved: true, pointerType: "mouse" }, 2_000)).toBe(true);
    expect(clickCounts(armed, { downAt: 1_600, moved: false, pointerType: "touch" }, 2_000)).toBe(true);
    expect(clickCounts(armed, undefined, 2_000)).toBe(true);
    const fresh = openGuard(ordinary, 0, { typing: false, restored: false }, TIMES);
    expect(clickCounts(fresh, undefined, 100)).toBe(false);
    expect(clickCounts(fresh, { downAt: 100, moved: true, pointerType: "mouse" }, 400)).toBe(false);
    expect(clickCounts(fresh, { downAt: 300, moved: true, pointerType: "mouse" }, 400)).toBe(true);
  });
});

describe("deliberate pointer on a guarded choice when typing",()=>{
  const state=openGuard(ordinary,100,{typing:true,restored:false},TIMES);
  const mouse={downAt:351,moved:true,pointerType:"mouse"};
  it("accepts a fresh mouse, pen or tap and leaves the keyboard disarmed",()=>{
    for(const pointerType of ["mouse","touch","pen"])expect(deliberatePointer(state,{...mouse,pointerType,moved:pointerType==="mouse"},385,250,false)).toBe(true);
    expect(guardKey(ordinary,state,ENTER,1712).chosen).toBeUndefined();
  });
  it("blocks stationary cursors, stale touches and presses begun before presentation, refocus or arming",()=>{
    for(const press of [undefined,{...mouse,moved:false},{...mouse,downAt:349},{...mouse,downAt:500},{...mouse,pointerType:""}])
      expect(deliberatePointer(state,press,380,250,false)).toBe(false);
    expect(deliberatePointer(state,mouse,9200,250,false)).toBe(false);
    expect(deliberatePointer(state,mouse,395,250,true)).toBe(false);
    expect(deliberatePointer(restartGuard(state,360),mouse,395,250,false)).toBe(false);
    expect(deliberatePointer(guardKey(ordinary,state,DOWN,1200).state,mouse,1290,250,false)).toBe(false);
  });
});
