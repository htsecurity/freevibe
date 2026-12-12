import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalModelRow, LocalModelsState } from "../src/agent/service/local-models.js";
import { readAppState, readAppStateReport, updateAppState, withRecentModel } from "../src/app/app-state.js";
import { chooseModel, type ModelSelectApp, type ModelSelectDeps } from "../src/app/commands/model-select.js";
import { LOCAL_ROWS, RECENT_ROWS } from "../src/app/views/model-page.js";
import type { UserConfig } from "../src/lib/config.js";
import { freevibePaths } from "../src/lib/paths.js";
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
import { catalog, NOW, plain, viewContext, WIDTHS } from "./app-views-fixtures.js";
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
  it("drops a free model's «(free)»; its paid twin keeps the plain name, the price column tells them apart (v0.6.0)", () => {
    const free = model("lab/muse:free", { displayName: "Muse (free)", isFree: true, inputPer1M: 0, outputPer1M: 0 });
    const paid = model("lab/muse", { displayName: "Muse" });
    const solo = model("lab/flint:free", { displayName: "Flint (free)", isFree: true, inputPer1M: 0, outputPer1M: 0 });
    const names = displayNames([free, paid, solo]);
    expect(names.get(solo.ref)).toBe("Flint");
    expect(names.get(free.ref)).toBe("Muse");
    expect(names.get(paid.ref)).toBe("Muse");
    const [freeRow, paidRow] = [free, paid].map((item) => plain([modelColumns(item, columnLayout(120), false, viewContext(120, "es"))]).join(""));
    expect(freeRow).toContain("gratis");
    expect(paidRow).not.toContain("gratis");
  });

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

interface FakeOptions {
  readonly live?: readonly LiveModelInfo[];
  readonly choices?: readonly unknown[];
  readonly lines?: readonly string[];
  readonly keys?: Runtime["keys"];
  readonly searchPick?: string;
  readonly width?: number;
  readonly current?: string;
  readonly team?: boolean;
  readonly recent?: readonly string[];
  readonly local?: LocalModelsState;
  readonly config?: Partial<UserConfig>;
  readonly plain?: boolean;
}

function localRow(id: string, over: Partial<LocalModelRow> = {}): LocalModelRow {
  return { id, provider: "ollama", ref: `ollama/${id}`, sizeBytes: 4_000_000_000, tools: true, fits: true, eligible: true, recommended: false, ...over };
}

const NO_TOOLS = localRow("fake-chat:3b", { tools: false, eligible: false, unusable: { kind: "no-tools" } });
const CODER = localRow("fake-coder:7b");
/** The unusable row first, so the page's "usable first" order is visible. */
const LOCAL: LocalModelsState = { running: true, models: [NO_TOOLS, CODER] };
const OLLAMA_OFF: LocalModelsState = { running: false, models: [] };
/** A provider-side router that would rank first by score. */
const ROUTER = model("kilo-auto/free", { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 99, providerId: "kilo" });
const PAGE_LIVE: readonly LiveModelInfo[] = [...LIVE, ROUTER];

/** Choices answered by option value in order (undefined = Esc); the search list answers `searchPick`. */
function fakeApp(options: FakeOptions = {}): Fake {
  const answers = [...(options.choices ?? [])];
  const typed = [...(options.lines ?? [])];
  const prompts: ChoicePrompt<unknown>[] = [];
  const searches: SearchChoicePrompt<unknown>[] = [];
  const committed: string[] = [];
  const chosen: string[] = [];
  const events: string[] = [];
  const runtime: Runtime = { catalog, config: testConfig(options.config), keys: options.keys ?? { OPENROUTER_API_KEY: { value: GOOD_OR_KEY, source: "env" } } };
  const searchChoose = async <T>(prompt: SearchChoicePrompt<T>): Promise<T> => {
    searches.push(prompt as SearchChoicePrompt<unknown>);
    const option = prompt.items.find((item) => item.value === options.searchPick);
    return option ? option.value : prompt.cancelValue;
  };
  const app: ModelSelectApp = {
    view: () => viewContext(options.width ?? 120, "es"),
    commit: (...rows: readonly SafeText[]) => { committed.push(...plain(rows)); },
    restartGateway: async () => { events.push("restart"); },
    roleAssignments: () => ({}),
    state: { modelTeam: options.team ?? false, ...(options.recent ? { recentModels: options.recent } : {}) },
    chooseModel: async (ref: string) => { chosen.push(ref); },
    discoverModels: async () => options.live ?? LIVE,
    localModels: async () => options.local ?? LOCAL,
    setModelTeam: async (on: boolean) => { events.push(`team ${String(on)}`); },
    gateway: { runtime: () => runtime, localInfo: () => undefined },
    session: { model: () => options.current ?? "kilo/acme/free-a:free" },
    screen: {
      readLine: async () => { events.push("readLine"); return typed.shift(); },
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        prompts.push(prompt as ChoicePrompt<unknown>);
        const wanted = answers.shift();
        const option = prompt.options.find((item) => item.value === wanted);
        return option ? option.value : prompt.cancelValue;
      },
      ...(options.plain === true ? {} : { searchChoose }),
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
  runCommand: async (name) => { events.push(`run ${name}`); },
  ...extra,
});

const values = (prompt: ChoicePrompt<unknown> | undefined): unknown[] => prompt?.options.map((option) => option.value) ?? [];
const sections = (prompt: ChoicePrompt<unknown> | undefined): (string | undefined)[] => prompt?.options.map((option) => option.section && plain([option.section])[0]) ?? [];
const pageText = (prompt: ChoicePrompt<unknown> | undefined, width = 120): string =>
  prompt ? plain(renderSelect(prompt, openSelect(prompt, NOW), { width: width - 1, theme: viewContext(width, "es").theme })).join("\n") : "";
const searchText = (prompt: SearchChoicePrompt<unknown> | undefined, query = "", width = 120): string =>
  prompt ? plain(renderSearchSelect(prompt, openSearchSelect(query), { width: width - 1, maxRows: 200, theme: viewContext(width, "es").theme })).join("\n") : "";

/** The fake with Enter on the highlighted row of the first list, then Esc on every list after it. */
function enterOnce(fake: Fake): Fake {
  let pressed = false;
  const choose = async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
    fake.prompts.push(prompt as ChoicePrompt<unknown>);
    if (pressed) return prompt.cancelValue;
    pressed = true;
    const option = prompt.options[prompt.initialIndex];
    if (!option) throw new Error("nothing highlighted");
    return option.value;
  };
  return { ...fake, app: { ...fake.app, screen: { ...fake.app.screen, choose } } };
}

/** Page 1 as the user sees it the first time /modelo opens (Esc closes it). */
async function firstPage(options: FakeOptions = {}): Promise<Fake & { readonly page: ChoicePrompt<unknown> | undefined }> {
  const fake = fakeApp({ live: PAGE_LIVE, recent: ["openrouter/acme/cheap-a"], ...options });
  await chooseModel(fake.app, "", deps(fake.events));
  return { ...fake, page: fake.prompts[0] };
}

let cleanup: () => Promise<void>;
beforeEach(async () => { ({ cleanup } = await useTempHome()); });
afterEach(async () => { vi.restoreAllMocks(); await cleanup(); });

describe("/modelo page 1", () => {
  it("keeps local refs intact but drops registry prefixes and default tags from labels", async () => {
    const id = "hf.co/Example/Qwen:latest";
    const { page } = await firstPage({ local: { running: true, models: [localRow(id)] } });
    expect(values(page)).toContain("ollama/" + id);
    expect(pageText(page)).toContain("Example/Qwen");
    expect(pageText(page)).not.toContain(":latest");
  });

  it("page 1 with the team off: current, recent, Gratis y listos, En tu ordenador, then more, connect, advanced", async () => {
    const { page } = await firstPage();
    expect(plain(page ? [page.title] : [])[0]).toMatch(/^Modelos?\b/u);
    expect(values(page)).toEqual(["kilo/acme/free-a:free", "openrouter/acme/cheap-a", "kilo/acme/free-b:free", "ollama/fake-coder:7b", "__unusable__:ollama/fake-chat:3b", "__more__", "__connect__", "__advanced__"]);
    expect(sections(page)).toContain("Gratis y listos");
    expect(sections(page)).toContain("En tu ordenador");
    expect(pageText(page)).toMatch(/free-a:free.*actual/u);
  });

  it("page 1 has no route, no model that needs a key and no router with the team off", async () => {
    const { page } = await firstPage({ keys: {}, recent: ["kilo/kilo-auto/free", "openrouter/acme/premium-a", "openrouter/acme/cheap-a"] });
    const shown = values(page) as (string | undefined)[];
    expect(shown.filter((v) => v?.startsWith("freevibe/") || v?.includes("kilo-auto"))).toEqual([]);
    expect(shown).not.toContain("openrouter/acme/premium-a");
    expect(shown).not.toContain("openrouter/acme/cheap-a");
  });

  it("the current model is always on page 1, marked necesita clave when its provider is not ready", async () => {
    const { page } = await firstPage({ keys: {}, current: "openrouter/acme/premium-a" });
    expect(values(page)[0]).toBe("openrouter/acme/premium-a");
    expect(pageText(page)).toMatch(/premium-a.*actual.*necesita clave/u);
  });

  it("a local current model never says necesita clave, even with Ollama off", async () => {
    const { page } = await firstPage({ local: OLLAMA_OFF, current: "ollama/fake-coder:7b" });
    expect(pageText(page)).toMatch(/fake-coder:7b.*actual/u);
    expect(pageText(page)).not.toMatch(/necesita clave/u);
  });

  it("Ollama run by another user of this computer is said so, not that it is off", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, local: OLLAMA_OFF });
    const runtime = { ...fake.app.gateway.runtime(), otherUserLocal: new Set(["ollama"]) };
    const app: ModelSelectApp = { ...fake.app, gateway: { ...fake.app.gateway, runtime: () => runtime } };
    await chooseModel(app, "", deps(fake.events));
    expect(pageText(fake.prompts[0])).toMatch(/otro usuario/u);
    expect(pageText(fake.prompts[0])).not.toMatch(/no está en marcha/u);
  });

  it("with the team off, a route the session holds (no free model anywhere) is an inert row, and Enter picks the first model", async () => {
    const fake = enterOnce(fakeApp({ live: PAGE_LIVE, current: "freevibe/agent" }));
    await chooseModel(fake.app, "", deps(fake.events));
    const page = fake.prompts[0];
    expect(values(page)).not.toContain("freevibe/agent");
    expect(values(page)[0]).toBe("__no_model__");
    expect(pageText(page)).not.toMatch(/Automático/u);
    expect(pageText(page)).toMatch(/Sin modelo/u);
    expect(page?.initialIndex).toBe(1);
    expect(page?.options[1]?.value).toBe("kilo/acme/free-a:free");
    expect(fake.chosen).toEqual(["kilo/acme/free-a:free"]);
  });

  it("the inert no-model row says what to do and the page opens again", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, current: "freevibe/agent", choices: ["__no_model__", undefined] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.prompts).toHaveLength(2);
    expect(fake.committed.join("\n")).toMatch(/elige uno de la lista/u);
    expect(fake.chosen).toEqual([]);
  });

  it("with no model to highlight, the no-model page highlights Conectar otro proveedor…", async () => {
    const fake = enterOnce(fakeApp({ live: [], local: OLLAMA_OFF, current: "freevibe/agent" }));
    await chooseModel(fake.app, "", deps(fake.events));
    expect(values(fake.prompts[0])[fake.prompts[0]?.initialIndex ?? -1]).toBe("__connect__");
    expect(fake.events).toContain("run /apis");
  });

  it("Solo local the session holds with the team off stays the current row", async () => {
    const { page } = await firstPage({ current: "freevibe/agent-local" });
    expect(values(page)[0]).toBe("freevibe/agent-local");
    expect(page?.initialIndex).toBe(0);
  });

  it("Privado as the current model is called Privado", async () => {
    const { page } = await firstPage({ current: "freevibe/agent-private" });
    expect(values(page)[0]).toBe("freevibe/agent-private");
    expect(pageText(page)).toMatch(/Privado.*actual/u);
  });

  it("routers stay findable in Más modelos…", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["__more__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.searches[0]?.items.map((item) => item.value)).toContain("kilo/kilo-auto/free");
  });

  it("page 1 has no ctx, $/M, ★ or token words", async () => {
    for (const width of [80, 100, 120]) {
      const { page } = await firstPage({ width });
      expect(pageText(page, width)).not.toMatch(/ctx|\$\/M|1M|★|tokens/u);
    }
  });

  it("tags rows gratis, de pago · barato/caro, local", async () => {
    const { page } = await firstPage({ recent: ["openrouter/acme/cheap-a", "openrouter/acme/premium-a"] });
    const text = pageText(page);
    expect(text).toMatch(/gratis/u);
    expect(text).toMatch(/de pago · barato/u);
    expect(text).toMatch(/de pago · caro/u);
    expect(text).toMatch(/local/u);
  });

  it("an unusable local model says why and the page opens again", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["__unusable__:ollama/fake-chat:3b"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.committed.join("\n")).toContain("no sabe usar herramientas");
    expect([fake.prompts.length, fake.chosen]).toEqual([2, []]);
  });

  it("with Ollama off, En tu ordenador says it is not running", async () => {
    const { page } = await firstPage({ local: OLLAMA_OFF });
    expect(sections(page)).toContain("En tu ordenador");
    expect(pageText(page)).toMatch(/Ollama no está en marcha/u);
  });

  it("with Ollama turned off in the settings and no local server, the section is left out", async () => {
    const { page } = await firstPage({ local: OLLAMA_OFF, config: { disabledProviders: ["ollama"] } });
    expect(sections(page)).not.toContain("En tu ordenador");
    expect(pageText(page)).not.toMatch(/Ollama/u);
  });

  it("a local listing that fails reads as Ollama not running, never as an error", async () => {
    const fake = fakeApp({ live: PAGE_LIVE });
    const app: ModelSelectApp = { ...fake.app, localModels: async () => { throw new Error("boom"); } };
    await chooseModel(app, "", deps(fake.events));
    expect(pageText(fake.prompts[0])).toMatch(/Ollama no está en marcha/u);
  });

  it("routes and the Avanzado commands appear only with the team on", async () => {
    const on = fakeApp({ live: PAGE_LIVE, team: true, choices: [undefined] });
    await chooseModel(on.app, "", deps(on.events));
    const valuesTeamOn = values(on.prompts[0]);
    expect(valuesTeamOn).toContain("freevibe/agent");
    expect(valuesTeamOn.indexOf("freevibe/agent")).toBe(1);
    expect(valuesTeamOn).not.toContain("freevibe/agent-local");

    const off = fakeApp({ live: PAGE_LIVE, choices: ["__advanced__"] });
    await chooseModel(off.app, "", deps(off.events));
    const advancedTeamOff = values(off.prompts[1]);
    expect(advancedTeamOff).toEqual(["team"]);
    expect(pageText(off.prompts[1])).toMatch(/Equipo de modelos: Desactivado/u);

    const advancedOn = fakeApp({ live: PAGE_LIVE, team: true, choices: ["__advanced__"] });
    await chooseModel(advancedOn.app, "", deps(advancedOn.events));
    expect(values(advancedOn.prompts[1])).toEqual(["team", "/roles", "/plan-uso", "/esfuerzo", "/advisor", "/subtareas", "/pensar"]);
    expect(pageText(advancedOn.prompts[1])).toMatch(/Equipo de modelos: Activado/u);
  });

  it("Solo local is offered with the team on only when the configured local model can be used", async () => {
    const usable = fakeApp({ live: PAGE_LIVE, team: true, config: { localModel: "fake-coder:7b" } });
    await chooseModel(usable.app, "", deps(usable.events));
    expect(values(usable.prompts[0])).toContain("freevibe/agent-local");
    const unusable = fakeApp({ live: PAGE_LIVE, team: true, config: { localModel: "fake-chat:3b" } });
    await chooseModel(unusable.app, "", deps(unusable.events));
    expect(values(unusable.prompts[0])).not.toContain("freevibe/agent-local");
  });

  it("Avanzado toggles the model team and runs the commands it lists", async () => {
    const toggle = fakeApp({ live: PAGE_LIVE, choices: ["__advanced__", "team"] });
    await chooseModel(toggle.app, "", deps(toggle.events));
    expect(toggle.events).toContain("team true");
    const roles = fakeApp({ live: PAGE_LIVE, team: true, choices: ["__advanced__", "/roles"] });
    await chooseModel(roles.app, "", deps(roles.events));
    expect(roles.events).toContain("run /roles");
  });

  it("Conectar otro proveedor… runs /conectar", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["__connect__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.events).toContain("run /apis");
  });

  it("has no Cancel row: Esc cancels, and the hint says so", async () => {
    const { page } = await firstPage();
    expect(values(page)).not.toContain(undefined);
    expect(plain(page?.hint ? [page.hint] : [])[0]).toMatch(/Esc/u);
  });

  it("every page-1 row fits 80, 100 and 120 columns, one line each", async () => {
    for (const width of [80, 100, 120]) {
      const { page } = await firstPage({ width, local: { running: true, models: [localRow(`a-very-long-local-model-name-that-goes-on-and-on-${"x".repeat(60)}:70b`), localRow("big:70b", { fits: false, eligible: false, unusable: { kind: "too-big", sizeBytes: 42_412_802_048, memoryBytes: 25_769_803_776 } })] } });
      if (!page) throw new Error("no page");
      const lines = renderSelect(page, openSelect(page, NOW), { width: width - 1, theme: viewContext(width, "es").theme });
      expect(Math.max(...lines.map((line) => textWidth(line)))).toBeLessThanOrEqual(width);
      const sectionLines = new Set(sections(page).filter(Boolean)).size;
      expect(lines).toHaveLength(2 + page.options.length + sectionLines + 2);
    }
  });

  it("with more local models than LOCAL_ROWS, the section ends with a row that shows all of them", async () => {
    const many: LocalModelsState = { running: true, models: Array.from({ length: LOCAL_ROWS + 2 }, (_, index) => localRow(`model-${index}:7b`)) };
    const fake = fakeApp({ live: PAGE_LIVE, local: many, choices: ["__more_local__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    const shown = values(fake.prompts[0]);
    expect(shown).toContain("__more_local__");
    expect(shown.filter((value) => typeof value === "string" && value.startsWith("ollama/")).length).toBe(LOCAL_ROWS);
    expect(pageText(fake.prompts[0])).toContain(`Ver los ${LOCAL_ROWS + 2} de tu ordenador`);
    const allLocal = values(fake.prompts[1]);
    expect(allLocal.length).toBe(LOCAL_ROWS + 2);
  });

  it("caps «En tu ordenador» at 2 rows, usable first, and keeps every local model with its reason one row away (v0.6.0)", async () => {
    const big = localRow("big-model:70b", { fits: false, eligible: false, unusable: { kind: "too-big", sizeBytes: 42_412_802_048, memoryBytes: 25_769_803_776 } });
    const three: LocalModelsState = { running: true, models: [NO_TOOLS, big, CODER] };
    const fake = fakeApp({ live: PAGE_LIVE, local: three, choices: ["__more_local__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(LOCAL_ROWS).toBe(2);
    const local = fake.prompts[0]?.options.filter((option) => option.section !== undefined && plain([option.section])[0] === "En tu ordenador").map((option) => option.value);
    expect(local).toEqual(["ollama/fake-coder:7b", "__unusable__:ollama/fake-chat:3b", "__more_local__"]);
    expect(pageText(fake.prompts[0])).toContain("Ver los 3 de tu ordenador");
    const all = pageText(fake.prompts[1]);
    expect(values(fake.prompts[1])).toHaveLength(3);
    expect(all).toMatch(/fake-chat:3b.*no sabe usar herramientas/u);
    expect(all).toMatch(/big-model:70b.*no cabe en la memoria/u);
  });

  it("two local models need no «Ver los…» row", async () => {
    const { page } = await firstPage();
    expect(values(page)).not.toContain("__more_local__");
  });

  it("a free model's own «(free)» is dropped where the row already says «gratis» (v0.6.0)", async () => {
    const muse = model("meta/muse-ember-1.1:free", { providerId: "kilo", displayName: "Muse Ember 1.1 (free)", isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 36 });
    const flint = model("recursive/flint-1.1:free", { providerId: "kilo", displayName: "Flint 1.1 (free)", isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 30 });
    const fake = fakeApp({ live: [muse, flint], current: muse.ref, choices: [flint.ref] });
    await chooseModel(fake.app, "", deps(fake.events));
    const text = pageText(fake.prompts[0]);
    expect(text).toMatch(/Muse Ember 1\.1 · gratis · actual/u);
    expect(text).toMatch(/Flint 1\.1 · gratis/u);
    expect(text).not.toContain("(free)");
    expect(fake.committed.join("\n")).toContain("✓ Modelo → Flint 1.1 (kilo, gratis)");
  });

  it("picking a usable local model switches to it and says it runs on this computer", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["ollama/fake-coder:7b"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.chosen).toEqual(["ollama/fake-coder:7b"]);
    expect(fake.committed.join("\n")).toMatch(/fake-coder:7b.*tu ordenador/u);
  });

  it("switches to a free model without a consent card", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["kilo/acme/free-b:free"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.prompts).toHaveLength(1);
    expect(fake.chosen).toEqual(["kilo/acme/free-b:free"]);
  });

  it("only local: every local row, not capped, usable first, unusable ones with their reason", async () => {
    const fake = fakeApp({ live: PAGE_LIVE });
    await chooseModel(fake.app, "", deps(fake.events), { only: "local" });
    expect(values(fake.prompts[0])).toEqual(["ollama/fake-coder:7b", "__unusable__:ollama/fake-chat:3b"]);
    expect(pageText(fake.prompts[0])).toMatch(/fake-chat:3b.*no sabe usar herramientas/u);
  });
});

describe("/modelo search page (Más modelos…)", () => {
  it("the search page count matches its rows, and paid rows without a key say necesita clave", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, keys: {}, choices: ["__more__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    const search = fake.searches[0];
    if (!search) throw new Error("no search page");
    expect(plain([search.title])[0]).toContain(String(search.items.length));
    expect(searchText(search)).toMatch(/necesita clave/u);
  });

  it("leaves the routes out with the team off and keeps them with the team on", async () => {
    const off = fakeApp({ live: PAGE_LIVE, choices: ["__more__"] });
    await chooseModel(off.app, "", deps(off.events));
    expect(off.searches[0]?.items.map((item) => item.value).filter((value) => typeof value === "string" && value.startsWith("freevibe/"))).toEqual([]);
    const on = fakeApp({ live: PAGE_LIVE, team: true, choices: ["__more__"] });
    await chooseModel(on.app, "", deps(on.events));
    expect(on.searches[0]?.items.map((item) => item.value)).toContain("freevibe/agent");
  });

  it("with the team on, the search offers Solo local only when the configured local model can be used", async () => {
    const none = fakeApp({ live: PAGE_LIVE, team: true, choices: ["__more__"] });
    await chooseModel(none.app, "", deps(none.events));
    expect(none.searches[0]?.items.map((item) => item.value)).not.toContain("freevibe/agent-local");
    const unusable = fakeApp({ live: PAGE_LIVE, team: true, config: { localModel: "fake-chat:3b" }, choices: ["__more__"] });
    await chooseModel(unusable.app, "", deps(unusable.events));
    expect(unusable.searches[0]?.items.map((item) => item.value)).not.toContain("freevibe/agent-local");
    const usable = fakeApp({ live: PAGE_LIVE, team: true, config: { localModel: "fake-coder:7b" }, choices: ["__more__"], searchPick: "freevibe/agent-local" });
    await chooseModel(usable.app, "", deps(usable.events));
    expect(usable.searches[0]?.items.map((item) => item.value)).toContain("freevibe/agent-local");
    expect(usable.chosen).toEqual(["freevibe/agent-local"]);
  });

  it("an empty search points to /conectar and local models", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["__more__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    const plainEmpty = searchText(fake.searches[0], "zzzz-nothing");
    expect(plainEmpty).toMatch(/Nada con «zzzz-nothing»/u);
    expect(plainEmpty).toMatch(/\/conectar/u);
    expect(plainEmpty).toMatch(/En tu ordenador|\/local/u);
  });

  it("the search page lists the local rows too, unusable ones with their reason", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["__more__"] });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(searchText(fake.searches[0], "fake")).toMatch(/fake-chat:3b.*no sabe usar herramientas/u);
    expect(fake.searches[0]?.items.map((item) => item.value)).toContain("ollama/fake-coder:7b");
  });

  it("an unusable local model picked in the search says why and is not activated", async () => {
    const fake = fakeApp({ live: PAGE_LIVE, choices: ["__more__"], searchPick: "__unusable__:ollama/fake-chat:3b" });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.committed.join("\n")).toContain("no sabe usar herramientas");
    expect(fake.chosen).toEqual([]);
  });

  it("seeds the search with the command argument and goes straight to the full list", async () => {
    const fake = fakeApp();
    await chooseModel(fake.app, "deepseek", deps(fake.events));
    expect(fake.prompts).toHaveLength(0);
    expect(fake.searches[0]?.initialQuery).toBe("deepseek");
    const search = fake.searches[0];
    expect(plain(search ? [search.title] : [])[0]).toContain(`Modelos · ${search?.items.length ?? -1}`);
  });

  it("asks before switching to a paid model and leaves the model alone on cancel", async () => {
    const fake = fakeApp({ choices: ["__more__", undefined], searchPick: "openrouter/acme/premium-a" });
    await chooseModel(fake.app, "", deps(fake.events));
    const card = fake.prompts[1];
    expect(plain(card ? [card.title] : [])[0]).toContain("¿Usar acme/premium-a con saldo de pago?");
    expect(plain(card?.body ?? []).join(" ")).toContain("$3.00 / $15 por 1 M");
    expect(fake.chosen).toEqual([]);
  });

  it("switches to the paid model after consent and says what it costs", async () => {
    const fake = fakeApp({ choices: ["__more__", "activate"], searchPick: "openrouter/acme/premium-a" });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.chosen).toEqual(["openrouter/acme/premium-a"]);
    expect(fake.committed.join("\n")).toContain("$3.00/$15 por 1 M");
  });

  it("opens the pricing page from the consent card and asks again", async () => {
    const fake = fakeApp({ choices: ["__more__", "pricing", "activate"], searchPick: "openrouter/acme/premium-a" });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.events).toContain("open https://openrouter.ai/acme/premium-a");
    expect(fake.chosen).toEqual(["openrouter/acme/premium-a"]);
  });

  it("lines the column header up with the rows and fits every width", () => {
    for (const width of WIDTHS) {
      const ctx = viewContext(width, "es");
      const layout = columnLayout(width - 6);
      const header = plain([modelColumnsHeader(layout, ctx).right])[0] ?? "";
      const row = plain([modelColumns(LIVE[3] as LiveModelInfo, layout, false, ctx)])[0] ?? "";
      expect(textWidth(header)).toBe(textWidth(row));
    }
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
    const fake = fakeApp({ live, keys: {}, choices: ["__more__", "activate", "open"], lines: [GOOD_OR_KEY], searchPick: ref });
    await chooseModel(fake.app, "", deps(fake.events, { market: () => market }));
    expect(values(fake.prompts[0])).not.toContain(ref);
    const item = fake.searches[0]?.items.find((entry) => entry.value === ref);
    expect(plain(item ? [item.label] : []).join(" ")).toContain("necesita clave");
    expect(plain(fake.prompts[1]?.options.map((option) => option.label) ?? [])).toContain("Conectar OpenRouter y activar");
    expect(fake.events).toContain("open https://openrouter.ai/settings/keys");
    expect(fake.chosen).toEqual([ref]);
  });
});

describe("/modelo with a typed model", () => {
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

  it("a typed ollama/<name> that cannot be used says why", async () => {
    const fake = fakeApp({ config: { localModel: "fake-chat:3b" } });
    await chooseModel(fake.app, "ollama/fake-chat:3b", deps(fake.events));
    expect(fake.committed.join("\n")).toContain("no sabe usar herramientas");
    expect(fake.chosen).toEqual([]);
  });

  it("a typed ollama/<name> that can be used switches to it", async () => {
    const fake = fakeApp();
    await chooseModel(fake.app, "ollama/fake-coder:7b", deps(fake.events));
    expect(fake.chosen).toEqual(["ollama/fake-coder:7b"]);
  });

  it("a typed ollama/<name> that is not installed says so and changes nothing", async () => {
    const fake = fakeApp({ config: { localModel: "fake-coder:7b" } });
    await chooseModel(fake.app, "ollama/typo:7b", deps(fake.events));
    expect(fake.committed.join("\n")).toMatch(/typo:7b/u);
    expect(fake.chosen).toEqual([]);
    expect(fake.searches).toHaveLength(0);
  });

  it("a typed route with the team off says it needs Equipo de modelos", async () => {
    const fake = fakeApp();
    await chooseModel(fake.app, "freevibe/agent", deps(fake.events));
    expect(fake.committed.join("\n")).toMatch(/Equipo de modelos/u);
    expect(fake.chosen).toEqual([]);
    const privado = fakeApp();
    await chooseModel(privado.app, "freevibe/agent-private", deps(privado.events));
    expect(privado.chosen).toEqual(["freevibe/agent-private"]);
    const team = fakeApp({ team: true });
    await chooseModel(team.app, "freevibe/agent", deps(team.events));
    expect(team.chosen).toEqual(["freevibe/agent"]);
  });

  it("a typed provider/model that matches nothing says so", async () => {
    const fake = fakeApp({ keys: {} });
    await chooseModel(fake.app, "nadie/modelo-x", deps(fake.events));
    expect(fake.committed.join("\n")).toMatch(/nadie\/modelo-x/u);
    expect(fake.chosen).toEqual([]);
    expect(fake.searches).toHaveLength(0);
  });
});

describe("recent models", () => {
  it("choosing records the model in recentModels, newest first, at most 3", async () => {
    for (const ref of ["x/x", "a/a", "freevibe/agent", "b/b", "c/c"]) {
      await updateAppState((saved) => ({ ...saved, recentModels: withRecentModel(saved.recentModels, ref) }));
    }
    const state = await readAppState();
    expect(state.recentModels).toEqual(["c/c", "b/b", "a/a"]);
    expect(withRecentModel(["c/c", "b/b", "a/a"], "a/a")).toEqual(["a/a", "c/c", "b/b"]);
    expect(RECENT_ROWS).toBe(3);
  });

  it("a garbled recentModels falls back to none", async () => {
    await mkdir(dirname(freevibePaths().appState), { recursive: true });
    await writeFile(freevibePaths().appState, JSON.stringify({ recentModels: 7 }));
    const report = await readAppStateReport();
    expect(report.state.recentModels).toBeUndefined();
    expect(report.notices).toHaveLength(1);
  });
});

describe("/modelo in a plain terminal (no search list)", () => {
  it("plain terminals (no searchChoose) offer no route with the team off and list the usable local models", async () => {
    const fake = fakeApp({ plain: true, live: PAGE_LIVE });
    await chooseModel(fake.app, "", deps(fake.events));
    const linePickerValues = values(fake.prompts[0]);
    expect(linePickerValues).not.toContain("freevibe/agent");
    expect(linePickerValues).toContain("ollama/fake-coder:7b");
    expect(linePickerValues).not.toContain("ollama/fake-chat:3b");
  });

  it("with the team off, a provider-side router is not a row (Review Focus 2); typed it still works, and the team brings it back", async () => {
    const off = fakeApp({ plain: true, live: PAGE_LIVE });
    await chooseModel(off.app, "", deps(off.events));
    expect(values(off.prompts[0])).not.toContain("kilo/kilo-auto/free");
    expect(values(off.prompts[0])).not.toContain("openrouter/openrouter/free");
    expect(values(off.prompts[0])).toContain("kilo/nvidia/nemotron-3-ultra-550b-a55b:free");
    const held = fakeApp({ plain: true, live: PAGE_LIVE, current: "kilo/kilo-auto/free" });
    await chooseModel(held.app, "", deps(held.events));
    expect(values(held.prompts[0])).toContain("kilo/kilo-auto/free");
    const on = fakeApp({ plain: true, live: PAGE_LIVE, team: true });
    await chooseModel(on.app, "", deps(on.events));
    expect(values(on.prompts[0])).toContain("kilo/kilo-auto/free");
  });

  it("with the team off, a route the session holds is not offered and Enter picks a model", async () => {
    const fake = enterOnce(fakeApp({ plain: true, live: PAGE_LIVE, current: "freevibe/agent" }));
    await chooseModel(fake.app, "", deps(fake.events));
    expect(values(fake.prompts[0])).not.toContain("freevibe/agent");
    expect(fake.chosen).toHaveLength(1);
    expect(fake.chosen[0]).not.toMatch(/^freevibe\//u);
  });

  it("with nothing to offer, the plain picker says to connect a provider instead of an empty list", async () => {
    const fake = fakeApp({ plain: true, live: [], local: OLLAMA_OFF, current: "freevibe/agent", config: { disabledProviders: catalog.providers.map((provider) => provider.id) } });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(fake.prompts).toHaveLength(0);
    expect(fake.committed.join("\n")).toMatch(/\/conectar/u);
    expect(fake.chosen).toEqual([]);
  });

  it("with the team on, routes come back, Solo local only when the local model can be used", async () => {
    const fake = fakeApp({ plain: true, live: PAGE_LIVE, team: true });
    await chooseModel(fake.app, "", deps(fake.events));
    expect(values(fake.prompts[0])).toContain("freevibe/agent");
    expect(values(fake.prompts[0])).not.toContain("freevibe/agent-local");
  });
});
