/**
 * Premium cost fix, item 4: a premium model's window is set by cost, not tokens:
 * W = min(contextLength, max(64k, MAX_STEP_USD / blended price per token)), blended = 0.85 x cache read +
 * 0.15 x input (input when the list has no cache price). MAX_STEP_USD defaults to $0.50 and is a setting
 * in /ajustes. Other paid models stay at 128k, free ones at 200k.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { parseStepCost, stepCostSetting, type StepCostApp } from "../src/app/commands/step-cost.js";
import { noticeLines } from "../src/app/views/turn.js";
import { DEFAULT_MAX_STEP_USD, FREE_WINDOW_CAP, PAID_WINDOW_CAP, PREMIUM_MIN_WINDOW, premiumWindow, sessionModelProfile, type WindowModelInfo } from "../src/agent/session-window.js";
import type { Catalog } from "../src/catalog/schema.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { plain, viewContext } from "./app-views-fixtures.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer } from "./helpers/agent-fixtures.js";
import { useTempHome } from "./helpers/catalog-files.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const MILLION = 1_000_000;

describe("premiumWindow", () => {
  it("defaults: $0.50 per step and a 64k floor", () => {
    expect(DEFAULT_MAX_STEP_USD).toBe(0.5);
    expect(PREMIUM_MIN_WINDOW).toBe(64_000);
  });

  it("blends 85 % cache reads and 15 % cache writes (1.25x input)", () => {
    // 0.85 x 0.30 + 0.15 x 1.25 x 3 = $0.8175 per 1M → $0.50 buys 611,620 tokens.
    expect(premiumWindow(MILLION, { inputPer1M: 3, cacheReadPer1M: 0.3 }, 0.5)).toBe(611_620);
    // The review's Opus-class example: $15 input, $1.50 reads → 0.85 x 1.5 + 0.15 x 18.75 = $4.0875 per 1M.
    expect(premiumWindow(MILLION, { inputPer1M: 15, cacheReadPer1M: 1.5 }, 0.5)).toBe(122_324);
  });

  it("without a cache price the input price is the blend", () => {
    expect(premiumWindow(MILLION, { inputPer1M: 3 }, 0.5)).toBe(166_666);
    expect(premiumWindow(MILLION, { inputPer1M: 3 }, 2)).toBe(666_666);
  });

  it("never below 64k, never above the model's context", () => {
    expect(premiumWindow(MILLION, { inputPer1M: 15 }, 0.5)).toBe(PREMIUM_MIN_WINDOW);
    expect(premiumWindow(200_000, { inputPer1M: 1, cacheReadPer1M: 0.1 }, 0.5)).toBe(200_000);
    expect(premiumWindow(32_000, { inputPer1M: 15 }, 0.5)).toBe(32_000);
  });

  it("an unknown or zero input price keeps the paid cap", () => {
    expect(premiumWindow(MILLION, {}, 0.5)).toBe(PAID_WINDOW_CAP);
    expect(premiumWindow(MILLION, { inputPer1M: 0 }, 0.5)).toBe(PAID_WINDOW_CAP);
  });
});

function catalogWith(models: readonly { readonly id: string; readonly context?: number }[]): Catalog {
  const base = testCatalog({ alpha: "https://alpha.example.com/v1", beta: "https://beta.example.com/v1" });
  return { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, models: models.map((m) => ({ tags: ["coder" as const], ...m })) } : p)) };
}

describe("sessionModelProfile with the step cost", () => {
  const context = { catalog: catalogWith([{ id: "m", context: MILLION }]), config: testConfig(), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") };
  const premium: WindowModelInfo = { ref: "alpha/m", contextLength: MILLION, isFree: false, inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3 };

  it("a premium model uses the default $0.50 when no step cost is given", () => {
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [premium] }).window).toBe(611_620);
  });

  it("follows the given step cost", () => {
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [premium], maxStepUsd: 0.1 }).window).toBe(122_324);
  });

  it("cheap paid and free models keep their token caps whatever the step cost", () => {
    const cheap: WindowModelInfo = { ref: "alpha/m", contextLength: MILLION, isFree: false, inputPer1M: 0.3, outputPer1M: 1.2 };
    const free: WindowModelInfo = { ref: "alpha/m", contextLength: MILLION, isFree: true, inputPer1M: 0, outputPer1M: 0 };
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [cheap], maxStepUsd: 5 }).window).toBe(PAID_WINDOW_CAP);
    expect(sessionModelProfile({ model: "alpha/m", context, liveModels: [free], maxStepUsd: 5 }).window).toBe(FREE_WINDOW_CAP);
  });
});

describe("the premium-window notice explains the cost cap", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
    setLang("en");
  });

  it("carries the session's step cost", async () => {
    const host = recordingHost();
    const session = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "ok")]), host, { window: () => MILLION, premiumInputPrice: () => 3, maxStepUsd: () => 0.8 });
    await session.runTurn("x".repeat(600_000), new AbortController().signal);
    expect(host.notices().find((n) => n.kind === "premium-window")).toMatchObject({ kind: "premium-window", stepCapUsd: 0.8 });
  });

  it("es and en name the cap and /ajustes", () => {
    const notice = { kind: "premium-window", promptTokens: 150_000, costUsd: 0.45, stepCapUsd: 0.5 } as const;
    const text = (lang: "es" | "en"): string => {
      setLang(lang);
      return plain(noticeLines(notice, viewContext(200, lang))).join(" ");
    };
    expect(text("es")).toContain("/ajustes");
    expect(text("es")).toContain("$0.50");
    expect(text("es")).toMatch(/caché/u);
    expect(text("en")).toContain("/settings");
    expect(text("en")).toContain("$0.50");
  });

  it("does not promise the step cost: it is a target, and trimming or summarizing costs more (review B-3)", () => {
    const notice = { kind: "premium-window", promptTokens: 150_000, costUsd: 0.45, stepCapUsd: 0.5 } as const;
    const text = (lang: "es" | "en"): string => {
      setLang(lang);
      return plain(noticeLines(notice, viewContext(200, lang))).join(" ");
    };
    expect(text("es")).toMatch(/apunta a unos \$0\.50/u);
    expect(text("es")).toMatch(/cuestan más/u);
    expect(text("en")).toMatch(/aims at about \$0\.50/u);
    expect(text("en")).toMatch(/cost more/u);
  });
});

describe("/ajustes coste por petición", () => {
  let home: Awaited<ReturnType<typeof useTempHome>>;
  beforeEach(async () => {
    home = await useTempHome();
  });
  afterEach(async () => {
    await home.cleanup();
  });

  it("parses dots and Spanish commas, and refuses anything out of range", () => {
    expect(parseStepCost("0,50")).toBe(0.5);
    expect(parseStepCost("1.5")).toBe(1.5);
    expect(parseStepCost(" $2 ")).toBe(2);
    expect(parseStepCost("0")).toBeUndefined();
    expect(parseStepCost("0.01")).toBeUndefined();
    expect(parseStepCost("50")).toBeUndefined();
    expect(parseStepCost("abc")).toBeUndefined();
    expect(parseStepCost("")).toBeUndefined();
  });

  it("parseStepCost takes plain amounts with a $ or € sign on either side, and nothing JavaScript reads as another number", () => {
    expect(parseStepCost("2 $")).toBe(2);
    expect(parseStepCost("0,50 €")).toBe(0.5);
    expect(parseStepCost("€1.25")).toBe(1.25);
    for (const odd of ["0x14", "0x1", "1e1", "0b11", "0o7", ".5", "5.", "1.555", "1,2,3", "+2", "-1", "2 3", "$$2", "Infinity"]) {
      expect(parseStepCost(odd), odd).toBeUndefined();
    }
  });

  it("recheck R-5: one currency sign at most, never one on each side", () => {
    expect(parseStepCost("$ 2")).toBe(2);
    expect(parseStepCost("2€")).toBe(2);
    for (const odd of ["$2$", "€2€", "$ 2 €", "€2$", "$€2", "2$€", "$$2", "2$$", "$", "€", "$ 0x14", "1e1 €"]) {
      expect(parseStepCost(odd), odd).toBeUndefined();
    }
  });

  it("recheck R-5: /ajustes coste through the real command refuses two signs without saving", async () => {
    setLang("es");
    const { app, committed } = await fakeApp(undefined);
    await stepCostSetting(app, "$2$");
    expect(app.state.maxStepUsd).toBeUndefined();
    expect((await readAppState()).maxStepUsd).toBeUndefined();
    expect(committed.join(" ")).toMatch(/entre/u);
  });

  async function fakeApp(answer: string | undefined): Promise<{ app: StepCostApp; committed: string[] }> {
    const committed: string[] = [];
    const app: StepCostApp = {
      state: await readAppState(),
      screen: { readLine: async () => answer },
      commit: (...lines: readonly SafeText[]) => { committed.push(...plain(lines)); },
    };
    return { app, committed };
  }

  it("saves a valid value, which the next read keeps", async () => {
    setLang("es");
    const { app, committed } = await fakeApp(undefined);
    await stepCostSetting(app, "0,8");
    expect(app.state.maxStepUsd).toBe(0.8);
    expect((await readAppState()).maxStepUsd).toBe(0.8);
    expect(committed.join(" ")).toContain("$0.80");
    expect(committed.join(" ")).toMatch(/cuestan más/u);
  });

  it("asks when no value is given, and refuses a bad one without saving", async () => {
    setLang("es");
    const { app, committed } = await fakeApp("muchos");
    await stepCostSetting(app, "");
    expect(app.state.maxStepUsd).toBeUndefined();
    expect((await readAppState()).maxStepUsd).toBeUndefined();
    expect(committed.join(" ")).toMatch(/entre/u);
  });

  it("the saved file is validated: an out-of-range value fails to load", async () => {
    await expect(updateAppState((state) => ({ ...state, maxStepUsd: 1_000 }))).rejects.toThrow();
  });
});
