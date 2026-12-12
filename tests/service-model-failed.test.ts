/**
 * The model-failed card and the single-model quota card (spec 2026-12-11, Task 2): the shared CardSpec,
 * how its answers decode, what the service does with them (pick-model opens /modelo in every client,
 * use-local pins the concrete local model through the existing model port and says it stays), and the
 * TUI prompts drawn from the same specs (values, words, default, cancel; es and en).
 */
import { afterAll, describe, expect, it } from "vitest";
import { createAgentService, type AgentServiceDeps } from "../src/agent/service/agent-service.js";
import type { CardSpec } from "../src/agent/service/card-spec.js";
import { questionCard, quotaCard, type QuotaCardFacts } from "../src/agent/service/cards.js";
import type { ModelPort } from "../src/agent/service/model-control.js";
import { decodeQuestionAnswer, TUI_CLIENT, type PendingPrompt } from "../src/agent/service/prompt-broker.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { LoopError, LoopQuestion, Redactor } from "../src/agent/types.js";
import type { ViewContext } from "../src/app/views/format.js";
import { quotaCardPrompt } from "../src/app/views/quota-card.js";
import { questionPrompt } from "../src/app/views/turn.js";
import { getLang, setLang, type Lang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { createTheme } from "../src/tui/theme.js";
import { LANGS, NOW, plain, ZONE } from "./app-views-fixtures.js";

const initialLang = getLang();
afterAll(() => setLang(initialLang));

const error: LoopError = { kind: "all_failed", attempts: [] };
const values = (card: CardSpec): string[] => card.options.map((option) => option.value);
const tz = "UTC";
const facts: QuotaCardFacts = { model: "alpha/a", waitUntil: { at: 3_600_000, basis: "provider" }, addKeySuggestions: ["Groq"] };
const FAILED: LoopQuestion = { kind: "model-failed", model: "alpha/a", error, localModel: "ollama/fake-coder:7b" };

describe("the model-failed card", () => {
  it("offers retry, another model, a local model (only when usable) and stop", () => {
    expect(values(questionCard({ kind: "model-failed", model: "alpha/a", error, localModel: "ollama/fake-coder:7b" }))).toEqual(["retry", "pick-model", "use-local", "stop"]);
    expect(values(questionCard({ kind: "model-failed", model: "alpha/a", error }))).toEqual(["retry", "pick-model", "stop"]);
  });

  it("names the model in the title and the retry, and says in plain words what happened", () => {
    const card = questionCard(FAILED);
    expect(card.title).toEqual({ es: "alpha/a no responde", en: "alpha/a is not answering" });
    expect(card.options.map((option) => option.label.es)).toEqual(["Reintentar con alpha/a", "Elegir otro modelo…", "Usar fake-coder:7b (en tu ordenador)", "Parar aquí"]);
    expect(card.defaultValue).toBe("retry");
    expect(card.cancelValue).toBe("stop");
    const body = (failure: LoopError): string => questionCard({ kind: "model-failed", model: "alpha/a", error: failure }).body.map((line) => line.es).join(" ");
    expect(body({ kind: "http", status: 503, message: "x" })).toMatch(/está ocupado/iu);
    expect(body({ kind: "no_providers" })).toMatch(/está ocupado/iu);
    expect(body(error)).toMatch(/falló/iu);
    expect(body({ kind: "stall" })).toMatch(/tardó demasiado/iu);
    expect(body({ kind: "empty", provider: "alpha", model: "a" })).toMatch(/contestó vacío/iu);
  });

  it("pick-model stops the turn and opens /modelo", () => {
    expect(decodeQuestionAnswer({ value: "pick-model" }, {})).toEqual({ answer: { kind: "stop" }, openModels: true });
  });

  it("the card's retry decodes to continue, not to stop", () => {
    expect(decodeQuestionAnswer({ value: "retry" }, {})).toEqual({ answer: { kind: "continue" } });
  });
});

describe("the single-model quota card", () => {
  it("the single-model quota card offers another model", () => {
    expect(values(quotaCard({ ...facts, single: true }, tz))).toContain("pick-model");
    expect(values(quotaCard(facts, tz))).not.toContain("pick-model");
  });

  it("names the local model by its own name, as the model-failed card does", () => {
    const card = quotaCard({ ...facts, single: true, localModel: "ollama/fake-coder:7b" }, tz);
    expect(values(card)).toEqual(["wait-until", "add-key", "use-local", "pick-model", "stop"]);
    expect(card.options.find((option) => option.value === "use-local")?.label.es).toBe("Usar fake-coder:7b (en tu ordenador)");
  });
});

/* ───────────────────────── The service ───────────────────────── */

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };

interface Harness {
  readonly service: ReturnType<typeof createAgentService>;
  readonly prompts: PendingPrompt[];
  readonly local: ServiceEvent[];
}

function harness(overrides: Partial<AgentServiceDeps> = {}): Harness {
  const prompts: PendingPrompt[] = [];
  const local: ServiceEvent[] = [];
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: tz, clock: () => 5_000,
    quotaFacts: (question, at) => ({
      model: "alpha/a", waitUntil: { at: at + 60_000, basis: "freevibe" }, addKeySuggestions: [],
      ...(question.single === true ? { single: true } : {}),
      // As the TUI does: the single model's concrete ref, else the team's configured local model.
      ...(question.localModel !== undefined ? { localModel: question.localModel } : question.localAvailable ? { localModel: "qwen3:8b" } : {}),
    }),
    local: { onPrompt: (prompt) => prompts.push(prompt), onServiceEvent: (event) => local.push(event) },
    ...overrides,
  });
  return { service, prompts, local };
}

function modelPort(applied: Array<[string, boolean]>, fail = false): ModelPort {
  return {
    current: () => "alpha/a", live: () => [], offers: () => [], runtime: () => { throw new Error("not used"); },
    apply: async (ref, pin) => {
      if (fail) throw new Error("no se pudo");
      applied.push([ref, pin]);
    },
  };
}

const infoText = (events: readonly ServiceEvent[]): string => events.flatMap((event) => (event.type === "info" ? [event.text.es] : [])).join("\n");

describe("the service", () => {
  it("opens question/model-failed with the card; pick-model answers stop and sends action open-models", async () => {
    const { service, prompts, local } = harness();
    const answer = service.host.ask({ kind: "model-failed", model: "alpha/a", error });
    expect(prompts[0]?.kind).toBe("question/model-failed");
    service.answer(prompts[0]?.id ?? "", { value: "pick-model" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "stop" });
    expect(local).toContainEqual({ type: "action", kind: "open-models" });
  });

  it("retry answers continue", async () => {
    const { service, prompts } = harness();
    const answer = service.host.ask({ kind: "model-failed", model: "alpha/a", error });
    service.answer(prompts[0]?.id ?? "", { value: "retry" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "continue" });
  });

  it("use-local pins the concrete local model through the existing model port and says it stays", async () => {
    const applied: Array<[string, boolean]> = [];
    const { service, prompts, local } = harness({ models: modelPort(applied) });
    const answer = service.host.ask(FAILED);
    service.answer(prompts[0]?.id ?? "", { value: "use-local" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "continue" });
    expect(applied).toEqual([["ollama/fake-coder:7b", true]]); // deps.models.apply(ref, pin)
    expect(infoText(local)).toContain("Se queda como modelo de este proyecto; vuelve con /modelo");
  });

  it("the single-model quota card's use-local goes through the same port; the loop just resends", async () => {
    const applied: Array<[string, boolean]> = [];
    const { service, prompts } = harness({ models: modelPort(applied) });
    const answer = service.host.ask({ kind: "quota", attempts: [], localAvailable: true, single: true, localModel: "ollama/fake-coder:7b" });
    expect(values(prompts[0]?.card ?? { options: [] } as unknown as CardSpec)).toContain("pick-model");
    service.answer(prompts[0]?.id ?? "", { value: "use-local" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "continue" });
    expect(applied).toEqual([["ollama/fake-coder:7b", true]]);
  });

  it("a team-on quota card's use-local still reaches the loop as use-local (the local route)", async () => {
    const applied: Array<[string, boolean]> = [];
    const { service, prompts } = harness({ models: modelPort(applied) });
    const answer = service.host.ask({ kind: "quota", attempts: [], localAvailable: true });
    service.answer(prompts[0]?.id ?? "", { value: "use-local" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "use-local" });
    expect(applied).toEqual([]);
  });

  it("a service with no model port does not offer use-local", () => {
    const { service, prompts } = harness();
    void service.host.ask(FAILED);
    expect(values(prompts[0]?.card ?? { options: [] } as unknown as CardSpec)).toEqual(["retry", "pick-model", "stop"]);
  });

  it("a failed switch to the local model is reported and stops the turn", async () => {
    const { service, prompts, local } = harness({ models: modelPort([], true) });
    const answer = service.host.ask(FAILED);
    service.answer(prompts[0]?.id ?? "", { value: "use-local" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "stop" });
    expect(local).toContainEqual(expect.objectContaining({ type: "info", tone: "error" }));
  });
});

/* ───────────────────────── The TUI draws the same cards ───────────────────────── */

function wideContext(lang: Lang): ViewContext {
  setLang(lang);
  return { theme: createTheme({ color: false, ascii: false }), width: 400, now: NOW, timeZone: ZONE };
}

const text = (line: SafeText): string => plain([line])[0]?.replace(/\s+/gu, " ").trim() ?? "";

function expectSameCard<T>(card: CardSpec, prompt: ChoicePrompt<T>, valueOf: (value: T) => string, lang: Lang): void {
  const tuiValues = prompt.options.map((option) => valueOf(option.value));
  expect(values(card)).toEqual(tuiValues);
  expect(card.options.map((option) => option.label[lang])).toEqual(prompt.options.map((option) => text(option.label)));
  expect(card.options.findIndex((option) => option.value === card.defaultValue)).toBe(prompt.initialIndex);
  expect(card.options.findIndex((option) => option.value === card.cancelValue)).toBe(tuiValues.indexOf(valueOf(prompt.cancelValue)));
  expect(card.title[lang]).toBe(text(prompt.title));
  const body = prompt.body.map((line) => text(line)).join(" ");
  for (const line of card.body) expect(body).toContain(line[lang]);
}

describe("the TUI prompts match the cards", () => {
  for (const lang of LANGS) {
    it(`model-failed with and without a local model · ${lang}`, () => {
      const ctx = wideContext(lang);
      for (const question of [FAILED, { kind: "model-failed", model: "alpha/a", error: { kind: "stall" } } as const]) {
        expectSameCard(questionCard(question), questionPrompt(question, ctx), String, lang);
      }
    });

    it(`the single-model markup-leak card · ${lang}`, () => {
      const ctx = wideContext(lang);
      const question = { kind: "markup-leak", origin: { provider: "alpha", model: "a" }, single: true } as const;
      expectSameCard(questionCard(question), questionPrompt(question, ctx), String, lang);
    });

    it(`the single-model quota card delivers pick-model, not stop · ${lang}`, () => {
      const ctx = wideContext(lang);
      const single = { ...facts, single: true, localModel: "ollama/fake-coder:7b" };
      const prompt = quotaCardPrompt({ ...single, rows: [] }, ctx);
      expectSameCard(quotaCard(single, ZONE), prompt, (choice) => choice.kind, lang);
      expect(prompt.options.map((option) => option.value.kind)).toContain("pick-model");
    });
  }
});
