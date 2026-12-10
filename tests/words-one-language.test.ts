import { afterAll, describe, expect, it } from "vitest";
import { SLASH_ALIASES } from "../src/app/slash.js";
import { helpFor, HELP_COMMANDS } from "../src/app/views/help.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";

afterAll(() => setLang("en"));

const LANGS: readonly Lang[] = ["en", "es"];

/** `/word` tokens of a text: a command name, not a path (`/bin/sh`) or a price (`$2/$10`). */
function commandTokens(text: string): string[] {
  return [...text.matchAll(/(?<![\w$/.~])\/[a-zñ?][a-zñ-]*(?![\w/])/giu)].map((match) => match[0].toLowerCase());
}

/** The one name each command shows in `lang`. */
function shownNames(lang: Lang): ReadonlySet<string> {
  return new Set(HELP_COMMANDS.map((entry) => entry.names[lang][0] ?? entry.id));
}

/** Names that exist only in the other language: they must never be shown in `lang`. */
function foreignNames(lang: Lang): ReadonlySet<string> {
  const other: Lang = lang === "es" ? "en" : "es";
  const own = new Set(HELP_COMMANDS.flatMap((entry) => entry.names[lang]));
  return new Set(HELP_COMMANDS.flatMap((entry) => entry.names[other]).filter((name) => !own.has(name)));
}

const newUser: WelcomeModel = {
  version: "0.4.0",
  folder: "~/proyectos/app",
  git: false,
  mode: "ask",
  model: "kilo/muse-ember-1.1",
  facts: { name: "Muse Ember 1.1", isFree: true, inputPer1M: 0, outputPer1M: 0 },
  ready: [{ name: "Kilo AI Gateway", keyless: true }],
  instructions: [],
  effort: "medium",
  isolated: false,
};

const paidNoCap: WelcomeModel = {
  ...newUser,
  model: "anthropic/claude-sonnet-5.5",
  facts: { name: "Anthropic: Claude Sonnet 5.5", isFree: false, inputPer1M: 2, outputPer1M: 10 },
  ready: [],
};

describe("one language per screen: command names", () => {
  it("shows an English name first in English and a Spanish name first in Spanish", () => {
    const first = (id: string, lang: Lang): string | undefined => HELP_COMMANDS.find((entry) => entry.id === id)?.names[lang][0];
    expect(first("/plan-uso", "en")).toBe("/plan");
    expect(first("/plan-uso", "es")).toBe("/plan-uso");
    expect(first("/goal", "es")).toBe("/objetivo");
    expect(first("/goal", "en")).toBe("/goal");
    expect(first("/maxcost", "es")).toBe("/presupuesto");
    expect(first("/maxcost", "en")).toBe("/maxcost");
  });

  it("keeps every old name working when typed, in either language", () => {
    for (const [typed, id] of [["/plan-uso", "/plan-uso"], ["/plan", "/plan-uso"], ["/strategy", "/plan-uso"], ["/goal", "/goal"], ["/objetivo", "/goal"], ["/maxcost", "/maxcost"], ["/presupuesto", "/maxcost"], ["/apis", "/apis"]] as const) {
      expect(SLASH_ALIASES.get(typed)).toBe(id);
    }
  });

  for (const lang of LANGS) {
    it(`${lang}: every command a summary mentions is the name shown in that language`, () => {
      const shown = shownNames(lang);
      for (const entry of HELP_COMMANDS) {
        for (const token of commandTokens(entry.summary[lang])) expect(shown, `${entry.id}: ${entry.summary[lang]}`).toContain(token);
      }
    });

    it(`${lang}: /help and /help all never show a name of the other language`, () => {
      const foreign = foreignNames(lang);
      for (const scope of ["", "all"]) {
        const text = plain(helpFor(scope, viewContext(100, lang))).join("\n");
        for (const token of commandTokens(text)) expect(foreign, `${token} in ${lang} help`).not.toContain(token);
      }
    });

    it(`${lang}: the welcome card only names commands by the name shown in that language`, () => {
      const shown = shownNames(lang);
      for (const model of [newUser, paidNoCap]) {
        const text = plain(welcomeLines(model, viewContext(100, lang))).join("\n");
        const tokens = commandTokens(text);
        expect(tokens.length).toBeGreaterThan(0);
        for (const token of tokens) expect(shown, `${token} in the ${lang} welcome`).toContain(token);
      }
    });
  }
});

describe("the welcome card says what to do", () => {
  it("leads with 'type what you want' and one example task, before any command (en)", () => {
    const text = plain(welcomeLines(newUser, viewContext(100, "en"))).join("\n");
    expect(text).toContain("Type what you want, for example: make a to-do list page");
    expect(text.indexOf("Type what you want")).toBeLessThan(text.indexOf("/help"));
    expect(text).toContain("/help shows the commands");
    expect(text).not.toContain("plan-uso");
  });

  it("leads with 'escribe lo que quieres' and one example task, before any command (es)", () => {
    const text = plain(welcomeLines(newUser, viewContext(100, "es"))).join("\n");
    expect(text).toContain("Escribe lo que quieres, por ejemplo: haz una página con una lista de tareas");
    expect(text.indexOf("Escribe lo que quieres")).toBeLessThan(text.indexOf("/ayuda"));
    expect(text).toContain("/ayuda muestra los comandos");
  });

  it("keeps the start lines inside a narrow terminal", () => {
    for (const lang of LANGS) {
      const ctx = viewContext(40, lang);
      for (const line of plain(welcomeLines(newUser, ctx))) expect(line.length).toBeLessThanOrEqual(ctx.width);
    }
  });
});
