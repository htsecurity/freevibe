import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseModel, type ModelSelectApp, type ModelSelectDeps } from "../src/app/commands/model-select.js";
import { recommendModels } from "../src/app/model-recommendations.js";
import { columnLayout, displayNames, modelColumns, modelColumnsHeader } from "../src/app/views/model-columns.js";
import { buildMarketIndex, parseMarketList } from "../src/models/market.js";
import { marketModelsFor, type LiveModelInfo } from "../src/providers/live-catalog.js";
import type { Runtime } from "../src/lib/runtime.js";
import { ui, type SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { openSearchSelect, renderSearchSelect, type SearchChoicePrompt } from "../src/tui/search-select.js";
import { openSelect, renderSelect } from "../src/tui/select-list.js";
import { textWidth } from "../src/tui/width.js";
import { OPENROUTER_KEY_URL } from "../src/usage/openrouter-key.js";
import { catalog, NOW, overflowing, plain, viewContext, WIDTHS } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";
import { fakeFetch, headerValue, jsonResponse, useTempHome } from "./helpers/catalog-files.js";

const DAY = 86_400_000;
const GOOD_OR_KEY = `sk-or-v1-${"1".repeat(64)}`;

function model(id: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const providerId = over.providerId ?? "openrouter";
  return {
    ref: `${providerId}/${id}`,
    providerId,
    providerName: providerId === "openrouter" ? "OpenRouter" : providerId,
    modelId: id,
    displayName: id,
    inputPer1M: 1,
    outputPer1M: 2,
    isFree: false,
    contextLength: 128_000,
    supportsTools: true,
    isChinese: false,
    quality: 0.5,
    speed: 0.5,
    keyState: "key",
    vendor: id.split("/")[0] ?? "x",
    createdMs: NOW - 30 * DAY,
    general: 40,
    coding: 40,
    confidence: 1,
    capabilitySource: "measured",
    isNew: false,
    expiresSoon: false,
    superseded: false,
    eligible: true,
    reasoning: false,
    ...over,
  };
}

const LIVE: readonly LiveModelInfo[] = [
  model("acme/free-a:free", { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 20, providerId: "kilo" }),
  model("acme/free-b:free", { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 18, providerId: "kilo" }),
  model("acme/free-c:free", { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 30, supportsTools: false, providerId: "kilo" }),
  model("acme/cheap-a", { inputPer1M: 0.1, outputPer1M: 0.4, coding: 38 }),
  model("acme/cheap-b", { inputPer1M: 0.3, outputPer1M: 1.2, coding: 35 }),
  model("acme/cheap-old", { inputPer1M: 0.2, outputPer1M: 0.8, coding: 45, createdMs: NOW - 400 * DAY }),
  model("acme/cheap-retiring", { inputPer1M: 0.2, outputPer1M: 0.8, coding: 50, expiresSoon: true }),
  model("acme/premium-a", { inputPer1M: 3, outputPer1M: 15, coding: 60 }),
  model("acme/premium-b", { inputPer1M: 8, outputPer1M: 40, coding: 62 }),
  model("acme/premium-c", { inputPer1M: 2, outputPer1M: 10, coding: 55 }),
];

describe("recommendModels", () => {
  it("picks two free, two cheap and two premium with tools, recent first, no retiring models", () => {
    const picks = recommendModels(LIVE, NOW).map((pick) => `${pick.group} ${pick.model.modelId}`);
    expect(picks).toEqual([
      "free acme/free-a:free",
      "free acme/free-b:free",
      "cheap acme/cheap-a",
      "cheap acme/cheap-b",
      "premium acme/premium-b",
      "premium acme/premium-a",
    ]);
  });

  it("counts the same model from two providers once", () => {
    const twin = model("acme/premium-b", { providerId: "other", marketId: "acme/premium-b", coding: 62, inputPer1M: 8, outputPer1M: 40 });
    const picks = recommendModels([...LIVE.map((item) => ({ ...item, marketId: item.modelId })), twin], NOW);
    expect(picks.filter((pick) => pick.model.modelId === "acme/premium-b")).toHaveLength(1);
  });

  it("recommends recent models from OpenRouter's public list without naming any model", () => {
    const now = Date.UTC(2026, 11, 6);
    const raw = (id: string, created: Date, prompt: string, intelligence: number) => ({
      id, name: id, created: Math.floor(created.getTime() / 1000), context_length: 200_000,
      pricing: { prompt, completion: String(Number(prompt) * 5) }, supported_parameters: ["tools"],
      architecture: { output_modalities: ["text"] }, benchmarks: { artificial_analysis: { intelligence_index: intelligence } },
    });
    const market = buildMarketIndex(parseMarketList({ data: [
      raw("lab/new-flagship", new Date(Date.UTC(2026, 10, 20)), "0.000008", 64),
      raw("lab/old-flagship", new Date(Date.UTC(2025, 1, 1)), "0.000008", 66),
      raw("lab/new-budget", new Date(Date.UTC(2026, 10, 1)), "0.0000002", 35),
    ] }), now, "live");
    const openrouter = catalog.providers.find((item) => item.id === "openrouter");
    if (!openrouter) throw new Error("no openrouter");
    const picks = recommendModels(marketModelsFor(openrouter, market, now), now).map((pick) => `${pick.group} ${pick.model.modelId}`);
    expect(picks).toEqual(["cheap lab/new-budget", "premium lab/new-flagship", "premium lab/old-flagship"]);
  });
});

describe("model columns", () => {
  it("disambiguates rows that would read the same", () => {
    const a = model("deepseek/deepseek-v4-flash-0917", { displayName: "DeepSeek V4 Flash" });
    const b = model("deepseek/deepseek-v4-flash-1017", { displayName: "DeepSeek V4 Flash" });
    const c = model("acme/solo", { displayName: "Solo" });
    const names = displayNames([a, b, c]);
    expect(names.get(a.ref)).toBe("DeepSeek V4 Flash · deepseek-v4-flash-0917");
    expect(names.get(b.ref)).toBe("DeepSeek V4 Flash · deepseek-v4-flash-1017");
    expect(names.get(c.ref)).toBe("Solo");
  });

  it("gives every row and the header the same column width, so prices line up", () => {
    const ctx = viewContext(120, "es");
    for (const layout of ["wide", "medium", "narrow"] as const) {
      const widths = new Set([
        textWidth(modelColumnsHeader(layout, ctx).right),
        ...LIVE.map((item) => textWidth(modelColumns(item, layout, false, ctx))),
        textWidth(modelColumns(model("x/huge", { contextLength: 1_100_000, inputPer1M: 15, outputPer1M: 75, isNew: true, reasoning: true }), layout, true, ctx)),
      ]);
      expect([...widths]).toHaveLength(1);
    }
    expect(columnLayout(120)).toBe("wide");
  });

  it("dims an estimated score and shows the NUEVO, razona, gratis and se retira tags", () => {
    const ctx = viewContext(140, "es");
    const row = plain([modelColumns(model("x/y:free", { isFree: true, isNew: true, reasoning: true, expiresSoon: true, capabilitySource: "family", coding: 33 }), "wide", false, ctx)])[0] ?? "";
    expect(row).toContain("★33");
    for (const tag of ["NUEVO", "razona", "gratis", "se retira"]) expect(row).toContain(tag);
  });
});

describe("search list", () => {
  it("opens with the command argument already in the search bar", () => {
    const prompt: SearchChoicePrompt<string> = {
      title: ui({ en: "Models", es: "Modelos" }),
      placeholder: ui({ en: "search", es: "buscar" }),
      items: [{ value: "a", label: ui({ en: "DeepSeek V4", es: "DeepSeek V4" }), searchText: "deepseek" }, { value: "b", label: ui({ en: "Qwen", es: "Qwen" }), searchText: "qwen" }],
      cancelValue: "",
    };
    const state = openSearchSelect("deepseek");
    const text = plain(renderSearchSelect(prompt, state, { width: 80, maxRows: 30, theme: viewContext(80, "es").theme })).join("\n");
    expect(text).toContain("deepseek");
    expect(text).not.toContain("buscar");
    expect(text).not.toContain("Qwen");
  });
});

interface Fake {
  readonly app: ModelSelectApp;
  readonly prompts: ChoicePrompt<unknown>[];
  readonly searches: SearchChoicePrompt<unknown>[];
  readonly committed: string[];
  readonly chosen: string[];
  readonly events: string[];
}

/** Choices answered by option value in order (undefined = Esc); the search list answers `searchPick`. */
function fakeApp(options: { live?: readonly LiveModelInfo[]; choices?: readonly unknown[]; lines?: readonly string[]; keys?: Runtime["keys"]; searchPick?: string; width?: number } = {}): Fake {
  const answers = [...(options.choices ?? [])];
  const typed = [...(options.lines ?? [])];
  const prompts: ChoicePrompt<unknown>[] = [];
  const searches: SearchChoicePrompt<unknown>[] = [];
  const committed: string[] = [];
  const chosen: string[] = [];
  const events: string[] = [];
  const runtime: Runtime = { catalog, config: testConfig(), keys: options.keys ?? { OPENROUTER_API_KEY: { value: GOOD_OR_KEY, source: "env" } } };
  const app: ModelSelectApp = {
    view: () => viewContext(options.width ?? 120, "es"),
    commit: (...rows: readonly SafeText[]) => { committed.push(...plain(rows)); },
    restartGateway: async () => { events.push("restart"); },
    roleAssignments: () => ({}),
    chooseModel: async (ref: string) => { chosen.push(ref); },
    discoverModels: async () => options.live ?? LIVE,
    gateway: { runtime: () => runtime, localInfo: () => undefined },
    session: { model: () => "freevibe/agent" },
    screen: {
      readLine: async () => { events.push("readLine"); return typed.shift(); },
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        prompts.push(prompt as ChoicePrompt<unknown>);
        const wanted = answers.shift();
        const option = prompt.options.find((item) => item.value === wanted);
        return option ? option.value : prompt.cancelValue;
      },
      searchChoose: async <T>(prompt: SearchChoicePrompt<T>): Promise<T> => {
        searches.push(prompt as SearchChoicePrompt<unknown>);
        const option = prompt.items.find((item) => item.value === options.searchPick);
        return option ? option.value : prompt.cancelValue;
      },
    },
  };
  return { app, prompts, searches, committed, chosen, events };
}

const deps = (events: string[], extra: Partial<ModelSelectDeps> = {}): ModelSelectDeps => ({
  now: NOW,
  openUrl: (url) => { events.push(`open ${url}`); return true; },
  fetchImpl: fakeFetch((url, init) => url === OPENROUTER_KEY_URL && headerValue(init, "authorization") === `Bearer ${GOOD_OR_KEY}`
    ? jsonResponse({ data: { limit: null, usage: 0, is_free_tier: false } })
    : jsonResponse({ error: { message: "nope" } }, 401)),
  market: () => undefined,
  ...extra,
});

let cleanup: () => Promise<void>;
beforeEach(async () => { ({ cleanup } = await useTempHome()); });
afterEach(async () => { vi.restoreAllMocks(); await cleanup(); });

describe("/modelo", () => {
  it("opens on a Recomendados page: Automático, two free, two cheap, two premium, then see all", async () => {
    const fake = fakeApp();
    await chooseModel(fake.app, "", deps(fake.events));
    const page = fake.prompts[0];
    expect(plain(page ? [page.title] : [])[0]).toContain("Recomendados");
    expect(page?.options.map((option) => option.value)).toEqual([
      "freevibe/agent",
      "kilo/acme/free-a:free", "kilo/acme/free-b:free",
      "openrouter/acme/cheap-a", "openrouter/acme/cheap-b",
      "openrouter/acme/premium-b", "openrouter/acme/premium-a",
      "__all__", undefined,
    ]);
  });

  it("lines the header up with the rows of the recommended page and fits every width", async () => {
    for (const width of WIDTHS) {
      const fake = fakeApp({ width });
      await chooseModel(fake.app, "", deps(fake.events));
      const page = fake.prompts[0] as ChoicePrompt<unknown>;
      const lines = renderSelect(page, openSelect(page, NOW), { width: width - 1, theme: viewContext(width, "es").theme });
      expect(overflowing(lines, width - 1)).toEqual([]);
      const rows = plain(lines);
      const header = rows.find((row) => row.includes("sal $")) ?? "";
      const cheap = rows.find((row) => row.includes("cheap-a")) ?? "";
      expect(header.indexOf("sal $") + "sal $".length).toBe(cheap.indexOf("$0.40") + "$0.40".length);
    }
  });

  it("seeds the search with the command argument and goes straight to the full list", async () => {
    const fake = fakeApp();
    await chooseModel(fake.app, "deepseek", deps(fake.events));
    expect(fake.prompts).toHaveLength(0);
    expect(fake.searches[0]?.initialQuery).toBe("deepseek");
    expect(plain(fake.searches[0] ? [fake.searches[0].title] : [])[0]).toContain(`Modelos · ${LIVE.length}`);
  });

  it("asks before switching to a paid model and leaves the model alone on cancel", async () => {
    const fake = fakeApp({ choices: ["openrouter/acme/premium-a", undefined] });
    await chooseModel(fake.app, "", deps(fake.events));
    const card = fake.prompts[1];
    expect(plain(card ? [card.title] : [])[0]).toContain("¿Usar acme/premium-a con saldo de pago?");
    expect(plain(card?.body ?? []).join(" ")).toContain("$3.00 / $15 por 1 M");
    expect(fake.chosen).toEqual([]);
  });

  it("switches to the paid model after consent and says what it costs", async () => {
    const fake = fakeApp({ choices: ["openrouter/acme/premium-a", "activate"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.chosen).toEqual(["openrouter/acme/premium-a"]);
    expect(fake.committed.join("\n")).toContain("$3.00/$15 por 1 M");
  });

  it("opens the pricing page from the consent card and asks again", async () => {
    const fake = fakeApp({ choices: ["openrouter/acme/premium-a", "pricing", "activate"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.events).toContain("open https://openrouter.ai/acme/premium-a");
    expect(fake.chosen).toEqual(["openrouter/acme/premium-a"]);
  });

  it("switches to a free model without a consent card", async () => {
    const fake = fakeApp({ choices: ["kilo/acme/free-a:free"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.prompts).toHaveLength(1);
    expect(fake.chosen).toEqual(["kilo/acme/free-a:free"]);
  });

  it("asks for consent when a paid model is typed directly", async () => {
    const fake = fakeApp({ choices: [undefined] });
    await chooseModel(fake.app, "openrouter/acme/cheap-a", deps(fake.events));
    expect(fake.prompts).toHaveLength(1);
    expect(fake.chosen).toEqual([]);
  });

  it("asks before switching to a typed model whose price is unknown", async () => {
    const fake = fakeApp({ choices: [undefined] });
    await chooseModel(fake.app, "openrouter/lab/unlisted-model", deps(fake.events));
    expect(plain(fake.prompts[0] ? [fake.prompts[0].title] : [])[0]).toContain("No sé su precio");
    expect(fake.chosen).toEqual([]);

    const agreed = fakeApp({ choices: ["activate"] });
    await chooseModel(agreed.app, "openrouter/lab/unlisted-model", deps(agreed.events));
    expect(agreed.chosen).toEqual(["openrouter/lab/unlisted-model"]);
  });

  it("switches to a typed :free model without a card", async () => {
    const fake = fakeApp();
    await chooseModel(fake.app, "openrouter/lab/unlisted-model:free", deps(fake.events));
    expect(fake.prompts).toHaveLength(0);
    expect(fake.chosen).toEqual(["openrouter/lab/unlisted-model:free"]);
  });

  it("keeps a tag column at 80 columns, so NUEVO and se retira still show", () => {
    const ctx = viewContext(80, "es");
    const layout = columnLayout(ctx.width - 6);
    expect(layout).toBe("medium");
    expect(plain([modelColumns(model("x/new", { isNew: true }), layout, false, ctx)])[0]).toContain("NUEVO");
    expect(plain([modelColumns(model("x/old", { expiresSoon: true }), layout, false, ctx)])[0]).toContain("se retira");
  });

  it("offers Conectar OpenRouter y activar for paid models when the key is missing", async () => {
    const now = NOW;
    const market = buildMarketIndex(parseMarketList({ data: [{
      id: "lab/flagship-9", name: "Lab: Flagship 9", created: Math.floor((now - 20 * DAY) / 1000), context_length: 400_000,
      pricing: { prompt: "0.000002", completion: "0.00001" }, supported_parameters: ["tools"],
      architecture: { output_modalities: ["text"] }, benchmarks: { artificial_analysis: { intelligence_index: 58 } },
    }] }), now, "live");
    const live = LIVE.filter((item) => item.isFree);
    const ref = "openrouter/lab/flagship-9";
    const fake = fakeApp({ live, keys: {}, choices: [ref, "activate", "open"], lines: [GOOD_OR_KEY] });
    await chooseModel(fake.app, "", deps(fake.events, { market: () => market }));
    const row = fake.prompts[0]?.options.find((option) => option.value === ref);
    expect(plain(row?.detail ? [row.detail] : []).join(" ")).toContain("conectar y activar");
    expect(plain(fake.prompts[1]?.options.map((option) => option.label) ?? [])).toContain("Conectar OpenRouter y activar");
    expect(fake.events).toContain("open https://openrouter.ai/settings/keys");
    expect(fake.chosen).toEqual([ref]);
  });
});
