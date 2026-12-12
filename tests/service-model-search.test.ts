import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chooseModel, type ModelSelectApp } from "../src/app/commands/model-select.js";
import { displayNames as viewDisplayNames } from "../src/app/views/model-columns.js";
import { AGENT_LOCAL_ROUTE } from "../src/agent/gateway/agent-routes.js";
import { displayNames, filterModels, filterRoutes } from "../src/agent/service/model-search.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { filterSearchItems, type SearchChoicePrompt } from "../src/tui/search-select.js";
import { catalog, NOW, viewContext } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";
import { useTempHome } from "./helpers/catalog-files.js";

const DAY = 86_400_000;

function model(id: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const providerId = over.providerId ?? "openrouter";
  return {
    ref: `${providerId}/${id}`, providerId, providerName: providerId === "openrouter" ? "OpenRouter" : providerId, modelId: id, displayName: id,
    inputPer1M: 1, outputPer1M: 2, isFree: false, contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5,
    keyState: "key", vendor: id.split("/")[0] ?? "x", createdMs: NOW - 30 * DAY, general: 40, coding: 40, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

/** One model per search word group, plus twins that need a disambiguated display name. */
const LIVE: readonly LiveModelInfo[] = [
  model("acme/free-a:free", { isFree: true, inputPer1M: 0, outputPer1M: 0, providerId: "kilo", providerName: "Kilo Code" }),
  model("acme/cheap-a", { inputPer1M: 0.1, outputPer1M: 0.4 }),
  model("acme/premium-a", { inputPer1M: 3, outputPer1M: 15 }),
  model("qwen/qwen-x", { isChinese: true, vendor: "qwen" }),
  model("acme/new-a", { isNew: true }),
  model("acme/best-a", { coding: 60 }),
  model("acme/unscored-a", { coding: 60, capabilitySource: "none" }),
  model("acme/think-a", { reasoning: true }),
  model("deepseek/twin", { displayName: "Twin", vendor: "deepseek" }),
  model("deepseek/twin", { displayName: "Twin", vendor: "deepseek", providerId: "deepinfra" }),
];

/** Output at most $3 per 1M is cheap: every paid fixture but premium-a. */
const CHEAP = ["openrouter/acme/cheap-a", "openrouter/qwen/qwen-x", "openrouter/acme/new-a", "openrouter/acme/best-a", "openrouter/acme/unscored-a", "openrouter/acme/think-a", "openrouter/deepseek/twin", "deepinfra/deepseek/twin"];

/** Every search word the TUI's /modelo list answers to, es and en, and the models it must find. */
const KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  free: ["kilo/acme/free-a:free"], gratis: ["kilo/acme/free-a:free"], "0$": ["kilo/acme/free-a:free"],
  cheap: CHEAP, barato: CHEAP, baratos: CHEAP,
  premium: ["openrouter/acme/premium-a"], flagship: ["openrouter/acme/premium-a"],
  chinese: ["openrouter/qwen/qwen-x"], chino: ["openrouter/qwen/qwen-x"], chinos: ["openrouter/qwen/qwen-x"],
  new: ["openrouter/acme/new-a"], nuevo: ["openrouter/acme/new-a"], nuevos: ["openrouter/acme/new-a"], recent: ["openrouter/acme/new-a"], reciente: ["openrouter/acme/new-a"],
  best: ["openrouter/acme/best-a"], mejor: ["openrouter/acme/best-a"], mejores: ["openrouter/acme/best-a"], top: ["openrouter/acme/best-a"], frontier: ["openrouter/acme/best-a"],
  reasoning: ["openrouter/acme/think-a"], razonamiento: ["openrouter/acme/think-a"], razona: ["openrouter/acme/think-a"], thinking: ["openrouter/acme/think-a"],
};

describe("filterModels: the /modelo search words in es and en (web spec §1.2, §8.1)", () => {
  it.each(Object.entries(KEYWORDS))("%s finds the expected models", (word, refs) => {
    expect(filterModels(LIVE, word).map((item) => item.ref)).toEqual(refs);
    expect(filterModels(LIVE, word.toUpperCase()).map((item) => item.ref)).toEqual(refs);
  });

  it("matches ref, name, provider id, provider name and vendor, every word required", () => {
    expect(filterModels(LIVE, "kilo code").map((item) => item.ref)).toEqual(["kilo/acme/free-a:free"]);
    expect(filterModels(LIVE, "deepinfra").map((item) => item.ref)).toEqual(["deepinfra/deepseek/twin"]);
    expect(filterModels(LIVE, "deepseek barato").map((item) => item.ref)).toEqual(["openrouter/deepseek/twin", "deepinfra/deepseek/twin"]);
    expect(filterModels(LIVE, "free premium")).toEqual([]);
    expect(filterModels(LIVE, "   ").map((item) => item.ref)).toEqual(LIVE.map((item) => item.ref));
  });

  it("paid words cover cheap and premium models", () => {
    expect(filterModels(LIVE, "pago").length).toBe(LIVE.length - 1);
    expect(filterModels(LIVE, "paid").length).toBe(LIVE.length - 1);
  });

  it("routes answer to their own words", () => {
    expect(filterRoutes("privado")).toEqual(["freevibe/agent", "freevibe/agent-fast", "freevibe/agent-reasoning", "freevibe/agent-private", "freevibe/agent-local"]);
    expect(filterRoutes("agent-local")).toEqual(["freevibe/agent-local"]);
    expect(filterRoutes("gratis")).toEqual([]);
  });

  it("names twins like the TUI columns", () => {
    expect([...displayNames(LIVE).entries()]).toEqual([...viewDisplayNames(LIVE).entries()]);
    expect(displayNames(LIVE).get("deepinfra/deepseek/twin")).toBe("Twin · twin · deepinfra");
  });
});

describe("filterModels gives the same rows as the TUI's search list", () => {
  let cleanup: () => Promise<void>;
  beforeEach(async () => { ({ cleanup } = await useTempHome()); });
  afterEach(async () => { await cleanup(); });

  /** The rows the TUI's /modelo search list keeps for `query` (its own items and its own filter). */
  async function tuiRows(query: string): Promise<readonly (string | undefined)[]> {
    const searches: SearchChoicePrompt<unknown>[] = [];
    const runtime: Runtime = { catalog, config: testConfig(), keys: {} };
    const app: ModelSelectApp = {
      view: () => viewContext(120, "es"), commit: () => undefined, restartGateway: async () => undefined, roleAssignments: () => ({}), state: { modelTeam: true },
      chooseModel: async () => undefined, discoverModels: async () => LIVE,
      localModels: async () => ({ running: false, models: [] }), setModelTeam: async () => undefined,
      gateway: { runtime: () => runtime, localInfo: () => undefined }, session: { model: () => "freevibe/agent" },
      screen: {
        readLine: async () => undefined,
        choose: async (prompt) => prompt.cancelValue,
        searchChoose: async <T>(prompt: SearchChoicePrompt<T>): Promise<T> => { searches.push(prompt as SearchChoicePrompt<unknown>); return prompt.cancelValue; },
      },
    };
    await chooseModel(app, query, { now: NOW, market: () => undefined });
    const prompt = searches[0];
    if (!prompt) throw new Error(`no search list for ${query}`);
    return filterSearchItems(prompt.items, query).map((item) => item.value as string | undefined);
  }

  it.each([...Object.keys(KEYWORDS), "auto", "privado", "kilo code", "deepseek barato", "premium", "twin deepinfra", "acme 0$"])("%s", async (query) => {
    // No local model is usable here, so Solo local is not selectable: the web shows it disabled, the TUI leaves it out.
    const routes = filterRoutes(query).filter((route) => route !== AGENT_LOCAL_ROUTE);
    const shared = [...routes, ...filterModels(LIVE, query).map((item) => item.ref)];
    expect(shared).toEqual(await tuiRows(query));
  });
});
