import { afterEach, describe, expect, it } from "vitest";
import { chooseFirstLanguage } from "../src/app/first-language.js";
import { languagePrompt, type LanguageChoice } from "../src/app/views/first-run.js";
import { getLang, isLangExplicit, setLang, type Lang } from "../src/lib/lang.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { plain } from "./app-views-fixtures.js";

afterEach(() => setLang("en"));

function fakeScreen(answer: LanguageChoice): { screen: { choose<T>(prompt: ChoicePrompt<T>): Promise<T> }; asked: ChoicePrompt<unknown>[] } {
  const asked: ChoicePrompt<unknown>[] = [];
  return {
    asked,
    screen: {
      choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
        asked.push(prompt as ChoicePrompt<unknown>);
        return Promise.resolve(answer as T);
      },
    },
  };
}

describe("first-run language card", () => {
  it("offers Español / English, preselecting the detected language", () => {
    const es = languagePrompt("es");
    expect(plain(es.options.map((option) => option.label))).toEqual(["Español", "English"]);
    expect(es.initialIndex).toBe(0);
    expect(languagePrompt("en").initialIndex).toBe(1);
    expect(es.cancelValue).toBe("skip");
  });

  it("asks when no language was chosen, then applies and saves the choice", async () => {
    setLang("en", false);
    const saved: Lang[] = [];
    const { screen, asked } = fakeScreen("es");
    await chooseFirstLanguage(screen, (lang) => { saved.push(lang); return Promise.resolve(); });
    expect(asked).toHaveLength(1);
    expect(getLang()).toBe("es");
    expect(isLangExplicit()).toBe(true);
    expect(saved).toEqual(["es"]);
  });

  it("never asks once a language is saved or given", async () => {
    setLang("en");
    const { screen, asked } = fakeScreen("es");
    await chooseFirstLanguage(screen, () => Promise.reject(new Error("must not save")));
    expect(asked).toHaveLength(0);
    expect(getLang()).toBe("en");
  });

  it("Esc keeps the detected language unsaved", async () => {
    setLang("es", false);
    const { screen } = fakeScreen("skip");
    await chooseFirstLanguage(screen, () => Promise.reject(new Error("must not save")));
    expect(getLang()).toBe("es");
    expect(isLangExplicit()).toBe(false);
  });

  it("Ctrl+C on the card quits: nothing is saved and the caller is told to close (v0.4 audit a6#7)", async () => {
    setLang("en", false);
    const saved: Lang[] = [];
    const { screen } = fakeScreen("quit");
    expect(await chooseFirstLanguage(screen, (lang) => { saved.push(lang); return Promise.resolve(); })).toBe(false);
    expect(saved).toEqual([]);
    expect(isLangExplicit()).toBe(false);
    expect(languagePrompt("en").interruptValue).toBe("quit");
  });

  it("Esc and a chosen language both let the app go on", async () => {
    setLang("en", false);
    expect(await chooseFirstLanguage(fakeScreen("skip").screen, () => Promise.resolve())).toBe(true);
    expect(await chooseFirstLanguage(fakeScreen("es").screen, () => Promise.resolve())).toBe(true);
  });
});
