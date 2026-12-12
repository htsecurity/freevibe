/**
 * 0.5.2 item 4: a model name the arena refuses says why (a router, a model the provider no longer offers,
 * a bare id without its provider, a provider not connected, superseded, no tools) and names models that
 * can race now; `freevibe models` marks the models that can race and says when a starred one is gone.
 */
import { afterEach, describe, expect, it } from "vitest";
import { judgeModelProblem } from "../src/arena/judge-model.js";
import { modelProblems, raceableModels } from "../src/arena/models.js";
import { markArena, modelRow, modelsHint, type ProviderModelsView } from "../src/commands/models.js";
import { setLang } from "../src/lib/lang.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { liveModel } from "./helpers/arena-fixtures.js";

const self = (ref: string): readonly string[] => [ref];
const kilo = (id: string, over: Parameters<typeof liveModel>[1] = {}): ReturnType<typeof liveModel> =>
  liveModel(`kilo/${id}`, { providerName: "Kilo Gateway", keyState: "keyless", ...over });

const LIVE = [
  kilo("kilo-auto/free", { eligible: false, ineligible: "route" }),
  kilo("google/gemma-4-31b-it:free", { eligible: false, ineligible: "superseded" }),
  kilo("acme/old:free", { eligible: false, ineligible: "expires-soon" }),
  kilo("acme/guess", { eligible: false, ineligible: "price-guessed", isFree: false }),
  kilo("acme/thing:batch", { eligible: false, ineligible: "variant" }),
  kilo("acme/notools:free", { supportsTools: false }),
  kilo("meta/muse-ember-1.1:free", { coding: 60 }),
  kilo("nvidia/nemotron-3.5-super-vl:free", { coding: 50 }),
  kilo("nvidia/nemotron-3-ultra-550b-a55b:free", { coding: 40 }),
  kilo("recursive/flint-v1.1:free", { coding: 30 }),
  kilo("scaledown/toolcall:free", { coding: 20 }),
  kilo("liquid/lfm-3-1.7b:free", { coding: 10 }),
  liveModel("ollama/qwen-local", { keyState: "local", coding: 99 }),
];

afterEach(() => setLang("en"));

describe("modelProblems says why each name cannot race", () => {
  const refusal = (ref: string): { en: string; es: string } => {
    const problem = modelProblems([ref], LIVE, self);
    expect(problem).toMatchObject({ code: "unknown-model", models: [ref] });
    return problem?.message ?? { en: "", es: "" };
  };

  it("a router: it picks another model on each request", () => {
    expect(refusal("kilo/kilo-auto/free")).toEqual({
      en: "Not available for the arena: kilo/kilo-auto/free is a router: it picks another model on each request, so pick a fixed model.",
      es: "No disponible para la arena: kilo/kilo-auto/free es un enrutador: elige otro modelo en cada petición, así que elige un modelo fijo.",
    });
  });

  it("a starred model the provider no longer offers", () => {
    expect(refusal("kilo/baidu/ernie-5.5-flash-preview:free")).toEqual({
      en: "Not available for the arena: kilo/baidu/ernie-5.5-flash-preview:free: Kilo Gateway does not offer baidu/ernie-5.5-flash-preview:free to you right now (it may be gone, or need your own key for that provider).",
      es: "No disponible para la arena: kilo/baidu/ernie-5.5-flash-preview:free: Kilo Gateway no te ofrece baidu/ernie-5.5-flash-preview:free ahora mismo (puede que ya no exista o que necesite tu propia clave de ese proveedor).",
    });
  });

  it("a bare id whose full name cannot race either says why in one step, not 'write it as X' and then X's refusal", () => {
    expect(refusal("kilo-auto/free")).toEqual({
      en: "Not available for the arena: kilo-auto/free: kilo/kilo-auto/free is a router: it picks another model on each request, so pick a fixed model.",
      es: "No disponible para la arena: kilo-auto/free: kilo/kilo-auto/free es un enrutador: elige otro modelo en cada petición, así que elige un modelo fijo.",
    });
    expect(refusal("acme/notools:free").en).toBe("Not available for the arena: acme/notools:free: kilo/acme/notools:free cannot call tools, which the arena needs.");
    // Only full names that can race are offered when two providers list the same id.
    const twice = [...LIVE, liveModel("other/acme/notools:free", { providerName: "Other" })];
    expect(modelProblems(["acme/notools:free"], twice, self)?.message.en).toBe(
      "Not available for the arena: acme/notools:free: write it with its provider, other/acme/notools:free.",
    );
    // A judge needs no tools, so the same bare id gets the full name to use.
    expect(judgeModelProblem("acme/notools:free", LIVE, self)?.message.en).toContain("acme/notools:free: write it with its provider, kilo/acme/notools:free");
  });

  it("a bare id as freevibe models prints it: the full name to use, even when its vendor looks like a provider", () => {
    expect(refusal("nvidia/nemotron-3-ultra-550b-a55b:free")).toEqual({
      en: "Not available for the arena: nvidia/nemotron-3-ultra-550b-a55b:free: write it with its provider, kilo/nvidia/nemotron-3-ultra-550b-a55b:free.",
      es: "No disponible para la arena: nvidia/nemotron-3-ultra-550b-a55b:free: escríbelo con su proveedor, kilo/nvidia/nemotron-3-ultra-550b-a55b:free.",
    });
  });

  it("a provider that is not connected", () => {
    expect(refusal("openrouter/qwen/qwen3-coder:free").en).toContain('no connected provider is called "openrouter" (freevibe setup connects one)');
    expect(refusal("openrouter/qwen/qwen3-coder:free").es).toContain("no hay ningún proveedor conectado llamado «openrouter»");
  });

  it("superseded, about to be retired, a guessed price, a batch/TEE variant, no tools, and no reason recorded", () => {
    expect(refusal("kilo/google/gemma-4-31b-it:free").en).toContain("has been replaced by a newer version");
    expect(refusal("kilo/acme/old:free").es).toContain("se va a retirar pronto");
    expect(refusal("kilo/acme/guess").en).toContain("has no published price, so its spending cannot be capped");
    expect(refusal("kilo/acme/thing:batch").en).toContain("is a batch or private-compute (TEE) variant");
    expect(refusal("kilo/acme/notools:free")).toEqual({
      en: "Not available for the arena: kilo/acme/notools:free cannot call tools, which the arena needs.",
      es: "No disponible para la arena: kilo/acme/notools:free no puede usar herramientas, y la arena las necesita.",
    });
    expect(modelProblems(["a/old"], [liveModel("a/old", { eligible: false })], self)?.message.en).toBe("Not available for the arena: a/old is kept out of the arena.");
  });

  it("a model that returns tool calls only (no text answer)", () => {
    const caller = liveModel("kilo/acme/caller:free", { eligible: false, ineligible: "no-text" });
    expect(modelProblems(["kilo/acme/caller:free"], [caller], self)?.message.es).toContain("solo devuelve llamadas a herramientas y nunca responde con texto");
  });

  it("several names: one reason each; and up to five models that can race now, in picker order, never a local one", () => {
    const problem = modelProblems(["kilo/kilo-auto/free", "kilo/meta/muse-ember-1.1:free", "kilo/acme/notools:free"], LIVE, self);
    expect(problem).toMatchObject({ code: "unknown-model", models: ["kilo/kilo-auto/free", "kilo/acme/notools:free"] });
    expect(problem?.message.en).toMatch(/kilo\/kilo-auto\/free is a router.*; kilo\/acme\/notools:free cannot call tools/u);
    expect(problem && "raceable" in problem ? problem.raceable : undefined).toEqual([
      "kilo/meta/muse-ember-1.1:free", "kilo/nvidia/nemotron-3.5-super-vl:free", "kilo/nvidia/nemotron-3-ultra-550b-a55b:free",
      "kilo/recursive/flint-v1.1:free", "kilo/scaledown/toolcall:free",
    ]);
    expect(raceableModels([])).toEqual([]);
  });
});

describe("judgeModelProblem says why too", () => {
  it("a router and an unknown provider", () => {
    expect(judgeModelProblem("kilo/kilo-auto/free", LIVE, self)?.message.en).toBe(
      "Not available as a judge: kilo/kilo-auto/free is a router: it picks another model on each request, so pick a fixed model. See freevibe models.",
    );
    expect(judgeModelProblem("nobody/nothing", LIVE, self)?.message.es).toBe(
      "No disponible como juez: nobody/nothing: no hay ningún proveedor conectado llamado «nobody» (freevibe setup conecta uno). Mira freevibe models.",
    );
    // A judge only answers: a model without tools is not refused for that.
    expect(judgeModelProblem("kilo/acme/notools:free", LIVE, self)).toBeUndefined();
  });
});

describe("freevibe models marks the models that can race", () => {
  const view: ProviderModelsView = {
    id: "kilo", name: "Kilo Gateway", ready: true, reachable: true,
    models: [
      { id: "kilo-auto/free", recommended: true, tags: ["router"], live: true },
      { id: "meta/muse-ember-1.1:free", recommended: true, tags: [], live: true },
      { id: "baidu/ernie-5.5-flash-preview:free", recommended: true, tags: ["coder"], live: false },
      { id: "acme/notools:free", recommended: false, tags: [], live: true },
    ],
  };
  const row = (model: ProviderModelsView["models"][number], reachable = true): string => stripSgr(modelRow(model, reachable).join(" | "));

  it("an arena field per model, true only for a capable model of that provider", () => {
    const marked = markArena(view, LIVE);
    expect(marked.models.map((model) => [model.id, model.arena])).toEqual([
      ["kilo-auto/free", false], ["meta/muse-ember-1.1:free", true], ["baidu/ernie-5.5-flash-preview:free", false], ["acme/notools:free", false],
    ]);
    expect(markArena(view, undefined)).toBe(view);
  });

  it("the arena tag, and a gone starred model in words (not only in gray)", () => {
    const [router, muse, ernie] = markArena(view, LIVE).models;
    if (router === undefined || muse === undefined || ernie === undefined) throw new Error("fixture");
    expect(row(router)).toBe("★ kilo-auto/free | router");
    expect(row(muse)).toBe("★ meta/muse-ember-1.1:free | arena");
    expect(row(ernie)).toBe("★ baidu/ernie-5.5-flash-preview:free | coder, not offered now");
    // An unreachable provider shows the catalog list: nothing is known to be gone.
    expect(row(ernie, false)).toBe("★ baidu/ernie-5.5-flash-preview:free | coder");
    setLang("es");
    expect(row(ernie)).toBe("★ baidu/ernie-5.5-flash-preview:free | coder, no disponible ahora");
  });

  it("the legend names the arena tag and a full <provider>/<model> name to copy", () => {
    expect(modelsHint([markArena(view, LIVE)]).en).toBe(
      "★ recommended by freevibe · arena: can race in freevibe arena. Write a model as <provider>/<model> (kilo/meta/muse-ember-1.1:free) in freevibe arena --models or your tool's model field.",
    );
    expect(modelsHint([view]).es).toBe(
      "★ recomendado por freevibe. Escribe un modelo como <proveedor>/<modelo> (kilo/kilo-auto/free) en freevibe arena --models o en el campo de modelo de tu herramienta.",
    );
    expect(modelsHint([]).en).toBe("★ recommended by freevibe. Write a model as <provider>/<model> in freevibe arena --models or your tool's model field.");
  });
});
