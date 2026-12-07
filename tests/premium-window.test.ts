/**
 * A3 item 5 (owner decision): premium models (paid, output price above the picker's flagship
 * threshold) get a window sized by cost (premium cost fix item 4, tests/premium-cost-window.test.ts),
 * not the paid token cap; free and cheap paid models keep their caps. One
 * notice per session, the first time a premium request passes PAID_WINDOW_CAP, with its estimated cost.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FREE_WINDOW_CAP, PAID_WINDOW_CAP, sessionModelProfile, type WindowModelInfo } from "../src/agent/session-window.js";
import type { Catalog } from "../src/catalog/schema.js";
import { FLAGSHIP_OUTPUT_PER_1M, isPremiumPrice } from "../src/models/price-tier.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer } from "./helpers/agent-fixtures.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

function catalogWith(models: readonly { readonly id: string; readonly context?: number }[]): Catalog {
  const base = testCatalog({ alpha: "https://alpha.example.com/v1", beta: "https://beta.example.com/v1" });
  return { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, models: models.map((m) => ({ tags: ["coder" as const], ...m })) } : p)) };
}

const keys = keysFor("ALPHA_API_KEY", "BETA_API_KEY");
const MILLION = 1_000_000;
const premium = (ref: string, contextLength = MILLION): WindowModelInfo => ({ ref, contextLength, isFree: false, inputPer1M: 3, outputPer1M: 15 });
const cheap = (ref: string, contextLength = MILLION): WindowModelInfo => ({ ref, contextLength, isFree: false, inputPer1M: 0.3, outputPer1M: 1.2 });

describe("price tier", () => {
  it("premium is paid with an output price above the flagship threshold; no price is not premium", () => {
    expect(FLAGSHIP_OUTPUT_PER_1M).toBe(3);
    expect(isPremiumPrice({ isFree: false, outputPer1M: 15 })).toBe(true);
    expect(isPremiumPrice({ isFree: false, outputPer1M: 3 })).toBe(false);
    expect(isPremiumPrice({ isFree: true, outputPer1M: 15 })).toBe(false);
    expect(isPremiumPrice({ isFree: false })).toBe(false);
  });
});

describe("window by price tier", () => {
  const context = { catalog: catalogWith([{ id: "m", context: MILLION }]), config: testConfig(), keys };

  it("a premium 1M-token model gets the window $0.50 buys (premium cost fix item 4), not its full 1M", () => {
    // $3 input, no cache price: 0.5 / 3 per 1M = 166,666 tokens.
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [premium("alpha/m")] })).toEqual({ window: 166_666, free: false, local: false, premiumInputPer1M: 3 });
  });

  it("a cheap paid 1M-token model keeps PAID_WINDOW_CAP", () => {
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [cheap("alpha/m")] }).window).toBe(PAID_WINDOW_CAP);
  });

  it("a free 1M-token model keeps FREE_WINDOW_CAP", () => {
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [{ ref: "alpha/m", contextLength: MILLION, isFree: true, inputPer1M: 0, outputPer1M: 0 }] }).window).toBe(FREE_WINDOW_CAP);
  });

  it("a paid model without live price data is capped", () => {
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [{ ref: "alpha/m", contextLength: MILLION, isFree: false }] }).window).toBe(PAID_WINDOW_CAP);
    expect(sessionModelProfile({ model: "alpha/m", context }).window).toBe(PAID_WINDOW_CAP);
  });

  it("in an alias only the premium candidates are uncapped", () => {
    const aliasContext = { catalog: testCatalog({ alpha: "https://a.example.com/v1", beta: "https://b.example.com/v1" }), config: testConfig(), keys };
    const mixed = sessionModelProfile({ model: "freevibe/coder", context: aliasContext, liveModels: [premium("alpha/alpha-coder"), cheap("beta/beta-coder")] });
    expect(mixed.window).toBe(PAID_WINDOW_CAP);
    expect(mixed.premiumInputPer1M).toBeUndefined();
    const both = sessionModelProfile({ model: "freevibe/coder", context: aliasContext, liveModels: [premium("alpha/alpha-coder"), premium("beta/beta-coder", 150_000)] });
    expect(both.window).toBe(150_000);
  });
});

describe("the premium-window notice", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  const big = "x".repeat(600_000);
  const signal = (): AbortSignal => new AbortController().signal;
  const premiumNotices = (host: ReturnType<typeof recordingHost>) => host.notices().filter((n) => n.kind === "premium-window");

  it("shows once per session, with the request's estimated cost, the first time a prompt passes PAID_WINDOW_CAP", async () => {
    const host = recordingHost();
    const transport = scriptedTransport([textAnswer("alpha", "short"), textAnswer("alpha", "ok"), textAnswer("alpha", "ok again")]);
    const session = await hostSession(project.root, transport, host, { model: "alpha/m", window: () => MILLION, premiumInputPrice: () => 3 });
    await session.runTurn("hi", signal());
    expect(premiumNotices(host)).toEqual([]);
    await session.runTurn(big, signal());
    await session.runTurn(`${big} again`, signal());
    const shown = premiumNotices(host);
    expect(shown).toHaveLength(1);
    const notice = shown[0];
    if (notice?.kind !== "premium-window") throw new Error("no notice");
    expect(notice.promptTokens).toBeGreaterThan(PAID_WINDOW_CAP);
    expect(notice.costUsd).toBeCloseTo((notice.promptTokens * 3) / MILLION, 6);
  });

  it("a reopened session sharing the controller's flag does not show it again; a cheap model never shows it", async () => {
    let shown = false;
    const flag = { shown: () => shown, markShown: () => { shown = true; } };
    const first = recordingHost();
    const a = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "ok")]), first, { window: () => MILLION, premiumInputPrice: () => 3, premiumNotice: flag });
    await a.runTurn(big, signal());
    const second = recordingHost();
    const b = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "ok")]), second, { window: () => MILLION, premiumInputPrice: () => 3, premiumNotice: flag, history: a.history() });
    await b.runTurn("more", signal());
    expect(premiumNotices(first)).toHaveLength(1);
    expect(premiumNotices(second)).toHaveLength(0);
    const cheapHost = recordingHost();
    const c = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "ok")]), cheapHost, { window: () => MILLION, premiumInputPrice: () => undefined });
    await c.runTurn(big, signal());
    expect(premiumNotices(cheapHost)).toHaveLength(0);
  });
});
