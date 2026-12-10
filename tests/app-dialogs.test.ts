import { beforeEach, describe, expect, it } from "vitest";
import { confirm, prose, select, type DialogApp } from "../src/app/commands/dialogs.js";
import { setLang } from "../src/lib/lang.js";
import { ui } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { plain } from "./app-views-fixtures.js";

/** A screen that records the prompt and presses Enter on whatever row is preselected. */
function enterOnDefault(): { app: DialogApp; prompts: ChoicePrompt<unknown>[] } {
  const prompts: ChoicePrompt<unknown>[] = [];
  const app: DialogApp = {
    screen: {
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        prompts.push(prompt as ChoicePrompt<unknown>);
        const row = prompt.options[prompt.initialIndex];
        return row ? row.value : prompt.cancelValue;
      },
    },
  };
  return { app, prompts };
}

beforeEach(() => setLang("es"));

const title = () => ui({ en: "Remove the stored key for openrouter?", es: "¿Quitar la clave guardada de openrouter?" });

describe("confirm dialogs", () => {
  it("preselect Cancel, so Enter on the default does not say yes", async () => {
    const { app, prompts } = enterOnDefault();
    expect(await confirm(app, title())).toBe(false);
    const prompt = prompts[0];
    expect(prompt).toBeDefined();
    if (!prompt) return;
    expect(plain([prompt.options[prompt.initialIndex]?.label ?? title()])).toEqual(["Cancelar"]);
    expect(plain(prompt.options.map((option) => option.label))).toEqual(["Sí", "Cancelar"]);
  });

  it("answer yes only when the Yes row is chosen", async () => {
    const app: DialogApp = { screen: { choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => prompt.options[0]?.value ?? prompt.cancelValue } };
    expect(await confirm(app, title())).toBe(true);
  });

  it("treat Esc as no", async () => {
    const app: DialogApp = { screen: { choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => prompt.cancelValue } };
    expect(await confirm(app, title())).toBe(false);
  });
});

describe("pickers", () => {
  it("keep Enter on the first choice", async () => {
    const { app, prompts } = enterOnDefault();
    const picked = await select(app, ui({ en: "Language", es: "Idioma" }), [{ label: ui({ en: "Spanish", es: "Español" }), value: "es" }]);
    expect(picked).toBe("es");
    expect(prompts[0]?.initialIndex).toBe(0);
  });
});

describe("prose bodies (v0.4 audit a7#8)", () => {
  it("a picker's body wraps between words", async () => {
    const { app, prompts } = enterOnDefault();
    await select(app, title(), [{ label: ui({ en: "One", es: "Uno" }), value: 1 }], [ui({ en: "Some prose.", es: "Un texto." })]);
    expect(prompts[0]?.bodyWrap).toBe("words");
  });

  it("prose() marks a panel's body as prose and changes nothing else; a confirm stays exact by default", async () => {
    const { app, prompts } = enterOnDefault();
    await confirm(app, title(), [ui({ en: "rm -rf dist", es: "rm -rf dist" })]);
    const exact = prompts[0];
    if (!exact) throw new Error("no prompt");
    expect(exact.bodyWrap).toBe("exact");
    expect(prose(exact)).toEqual({ ...exact, bodyWrap: "words" });
  });
});
