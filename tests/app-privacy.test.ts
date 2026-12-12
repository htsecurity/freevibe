import { describe, expect, it } from "vitest";
import { privacyCommand, privacyPrompt, type PrivacyApp, type PrivacyDeps } from "../src/app/commands/privacy.js";
import { classifyInput } from "../src/app/slash.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { catalog, overflowing, plain, viewContext, WIDTHS } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";

const GEMINI_KEY = { value: ["AIza", "SyTestTestTestTestTestTestTestTest0"].join(""), source: "env" as const };
const OR_KEY = { value: "sk-or-v1-test", source: "env" as const };

function runtime(keys: Runtime["keys"]): Runtime {
  return { catalog, config: testConfig(), keys };
}

function fakeApp(keys: Runtime["keys"], choice: unknown, local = false): { app: PrivacyApp; prompts: ChoicePrompt<unknown>[]; chosen: string[] } {
  const prompts: ChoicePrompt<unknown>[] = [];
  const chosen: string[] = [];
  const app: PrivacyApp = {
    state: { modelTeam: false },
    view: () => viewContext(100, "es"),
    commit: () => undefined,
    chooseModel: async (ref: string) => { chosen.push(ref); },
    gateway: { runtime: () => runtime(keys), localInfo: () => (local ? { capabilities: ["tools"] } : undefined) },
    screen: {
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        prompts.push(prompt as ChoicePrompt<unknown>);
        return prompt.options.find((option) => option.value === choice)?.value ?? prompt.cancelValue;
      },
    },
  };
  return { app, prompts, chosen };
}

describe("/privacidad", () => {
  it("is a command with an English alias, and /seguridad leads to it", () => {
    expect(classifyInput("/privacidad")).toEqual({ kind: "slash", name: "/privacidad", arg: "", known: true });
    expect(classifyInput("/privacy")).toEqual({ kind: "slash", name: "/privacidad", arg: "", known: true });
    expect(classifyInput("/seguridad privacidad")).toEqual({ kind: "slash", name: "/seguridad", arg: "privacidad", known: true });
  });

  it("lists each ready provider with the catalog's training verdict and note", () => {
    const text = plain(privacyPrompt(runtime({ GEMINI_API_KEY: GEMINI_KEY, OPENROUTER_API_KEY: OR_KEY }), viewContext(100, "es")).body).join(" ");
    expect(text).toContain("Google AI Studio (Gemini)");
    expect(text).toContain("usa tus datos");
    expect(text).toContain("Google usa tus mensajes");
    expect(text).toContain("OpenRouter");
    expect(text).toContain("se puede desactivar");
    expect(text).not.toContain("Anthropic");
  });

  it("offers Ollama only, OpenRouter's privacy settings and each provider's data policy", () => {
    const prompt = privacyPrompt(runtime({ GEMINI_API_KEY: GEMINI_KEY, OPENROUTER_API_KEY: OR_KEY }), viewContext(100, "es"));
    const options = prompt.options.map((option) => option.value);
    expect(options).toContain("local");
    expect(options).toContain("https://openrouter.ai/settings/privacy");
    expect(options.some((value) => typeof value === "string" && value.startsWith("https://ai.google.dev"))).toBe(true);
  });

  it("says when it can only offer the docs instead of a data policy", () => {
    const prompt = privacyPrompt(runtime({ GEMINI_API_KEY: GEMINI_KEY }), viewContext(100, "es"));
    const labels = plain(prompt.options.map((option) => option.label));
    expect(labels).toContain("Abrir la documentación de Google AI Studio (Gemini)");
    expect(labels.some((label) => label.startsWith("Ver la política de datos de Google"))).toBe(false);
  });

  it("fits every terminal width", () => {
    for (const width of WIDTHS) {
      const ctx = viewContext(width, "es");
      expect(overflowing(privacyPrompt(runtime({ OPENROUTER_API_KEY: OR_KEY }), ctx).body, ctx.width - 4)).toEqual([]);
    }
  });

  it("«Usar solo Ollama» talks about one model unless the model team is on (v0.6.0)", () => {
    const detail = (team?: boolean): string => {
      const prompt = privacyPrompt(runtime({}), viewContext(100, "es"), team);
      return plain(prompt.options[0]?.detail ? [prompt.options[0].detail] : []).join(" ");
    };
    expect(detail()).toBe("las peticiones a la IA se quedan en este equipo; la búsqueda web y las páginas web siguen usando internet");
    expect(detail(false)).not.toMatch(/asesor|subtareas/u);
    expect(detail(true)).toMatch(/también las del asesor y las subtareas/u);
  });

  it("opens the chosen opt-out page", async () => {
    const opened: string[] = [];
    const fake = fakeApp({ OPENROUTER_API_KEY: OR_KEY }, "https://openrouter.ai/settings/privacy");
    const deps: PrivacyDeps = { openUrl: (url) => { opened.push(url); return true; }, onLocal: async () => undefined };
    await privacyCommand(fake.app, deps);
    expect(opened).toEqual(["https://openrouter.ai/settings/privacy"]);
  });

  it("switches to the local route when Ollama has a tools model, else runs the local setup", async () => {
    const withTools = fakeApp({}, "local", true);
    await privacyCommand(withTools.app, { openUrl: () => true, onLocal: async () => undefined });
    expect(withTools.chosen).toEqual(["freevibe/agent-local"]);

    let setup = 0;
    const without = fakeApp({}, "local", false);
    await privacyCommand(without.app, { openUrl: () => true, onLocal: async () => { setup += 1; } });
    expect(without.chosen).toEqual([]);
    expect(setup).toBe(1);
  });
});
