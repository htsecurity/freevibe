import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { SLASH_ALIASES } from "../src/app/slash.js";
import { BASIC_COMMANDS, helpFor, HELP_COMMANDS, isBasicCommand, KEY_GROUPS } from "../src/app/views/help.js";
import { setLang } from "../src/lib/lang.js";
import { commandMeta, helpMeta } from "../src/web/routes/meta.js";
import { plain, viewContext } from "./app-views-fixtures.js";

afterAll(() => setLang("en"));

/** Command names shown at the start of help rows (the summaries may quote examples). */
function shownNames(text: string): string[] {
  return [...text.matchAll(/^\s+(\/\S+)/gmu)].map((match) => match[1] ?? "");
}

/** The command ids /ayuda [arg] shows a row for, without repeats. */
function helpIds(arg: string, lang: "es" | "en" = "es"): string[] {
  const names = shownNames(plain(helpFor(arg, viewContext(100, lang))).join("\n"));
  return [...new Set(names.map((name) => SLASH_ALIASES.get(name) ?? name))];
}

/** The README kit's literal shape of one HELP_COMMANDS entry (freevibe-launch/readme-kit/src/lib/facts.mjs:59). */
const KIT_ENTRY_RX = /\{ group: "[^"]+", id: "([^"]+)", names: \{ es: \[([^\]]*)\], en: \[([^\]]*)\] \}(?:, risky: true)?, summary: \{ en: "([^"]*)", es: "([^"]*)" \} \}/g;
const helpSource = readFileSync(new URL("../src/app/views/help.ts", import.meta.url), "utf8");
const empezar: readonly string[] = KEY_GROUPS.find((group) => group.title.es === "Empezar")?.ids ?? [];

/** A 100x30 terminal shows 25 rows of output above the prompt box (two rules, the prompt and the status line). */
const HELP_ROWS_SHOWN_AT_100X30 = 25;
/** One row of margin, so «Empezar» is not the very top row. */
const SPARE_ROWS = 1;

const KEY_ES = ["/modelo", "/conectar", "/modo", "/ajustes", "/nuevo", "/reanudar", "/deshacer", "/uso", "/privacidad", "/idioma", "/ayuda", "/salir"];
const KEY_EN = ["/model", "/connect", "/mode", "/settings", "/new", "/resume", "/undo", "/usage", "/privacy", "/lang", "/help", "/exit"];

describe("/ayuda", () => {
  it("es: the 12 basic commands in Empezar / Tu trabajo / Más, ending with how to see all of them", () => {
    const text = plain(helpFor("", viewContext(100, "es"))).join("\n");
    for (const group of ["Empezar", "Tu trabajo", "Más"]) expect(text).toContain(group);
    expect(shownNames(text)).toEqual(KEY_ES);
    expect(text).toContain("Todos los comandos y lo que la IA hace sin preguntar en cada modo: /ayuda todo");
  });

  it("en: the same commands under their English names, ending with /help all", () => {
    const text = plain(helpFor("", viewContext(100, "en"))).join("\n");
    for (const group of ["Get started", "Your work", "More"]) expect(text).toContain(group);
    expect(shownNames(text)).toEqual(KEY_EN);
    expect(text).toContain("Every command, and what the AI does without asking in each mode: /help all");
  });

  it("the /ajustes summary names page 1's settings, not the ones under Avanzado", () => {
    const entry = HELP_COMMANDS.find((item) => item.id === "/ajustes");
    expect(entry?.summary.es).toMatch(/^Modelo, modo, idioma, colores, tope de gasto/u);
    expect(entry?.summary.en).toMatch(/^Model, mode, language, colours, spend cap/u);
    for (const text of [entry?.summary.es, entry?.summary.en]) expect(text).not.toMatch(/pasos|premium|step cap/u);
  });

  it("the short /ayuda points to /ayuda todo once, on one row at 100 columns", () => {
    for (const [lang, word] of [["es", "/ayuda todo"], ["en", "/help all"]] as const) {
      const rows = plain(helpFor("", viewContext(100, lang)));
      const pointers = rows.filter((row) => row.includes(word));
      expect(pointers).toEqual([lang === "es" ? "   Todos los comandos y lo que la IA hace sin preguntar en cada modo: /ayuda todo" : "   Every command, and what the AI does without asking in each mode: /help all"]);
    }
  });

  it("the short /ayuda leaves «Empezar» on screen in a 100x30 terminal (25 rows above the prompt)", () => {
    for (const lang of ["es", "en"] as const) {
      const rows = plain(helpFor("", viewContext(100, lang)));
      const started = rows.findIndex((row) => row.trim() === (lang === "es" ? "Empezar" : "Get started"));
      expect(rows.length - started).toBeLessThanOrEqual(HELP_ROWS_SHOWN_AT_100X30 - SPARE_ROWS);
    }
  });

  it("the short /ayuda keeps the shortcuts on one row and the usage footnote, without the /uso legend", () => {
    for (const lang of ["es", "en"] as const) {
      const rows = plain(helpFor("", viewContext(100, lang)));
      const shortcuts = rows.filter((row) => row.includes("Alt+Enter"));
      expect(shortcuts).toEqual([lang === "es" ? "   Atajos: Enter enviar · Alt+Enter nueva línea · / comandos · @ archivo · !cmd shell · Esc parar" : "   Shortcuts: Enter send · Alt+Enter newline · / commands · @ file · !cmd shell · Esc stop"]);
      const text = rows.join(" ").replace(/\s+/gu, " ");
      expect(text).toContain(lang === "es" ? "Cifras de uso: * Solo cuenta lo que pasa por freevibe" : "Usage numbers: * Counts only what goes through freevibe");
      expect(text).not.toContain(lang === "es" ? "~ = estimado" : "~ = estimated");
    }
  });

  it("/ayuda todo keeps the full shortcuts block and the usage legend", () => {
    for (const [lang, word] of [["es", "todo"], ["en", "all"]] as const) {
      const text = plain(helpFor(word, viewContext(100, lang))).join("\n");
      expect(text).toMatch(lang === "es" ? /^ {3}Atajos$/mu : /^ {3}Shortcuts$/mu);
      expect(text).toContain("⇧Tab");
      expect(text).toContain("Ctrl+C ×2");
      expect(text).toMatch(lang === "es" ? /^ {3}Cifras de uso$/mu : /^ {3}Usage numbers$/mu);
      expect(text).toContain(lang === "es" ? "~ = estimado · ? = desconocido" : "~ = estimated · ? = unknown");
    }
  });

  it("/ayuda lists the 12 basics; /ayuda todo lists all 45", () => {
    expect(helpIds("")).toHaveLength(12);
    expect(new Set(helpIds(""))).toEqual(new Set(BASIC_COMMANDS));
    expect(helpIds("todo")).toHaveLength(HELP_COMMANDS.length);
  });

  it("the short groups hold exactly the basic commands, in their order", () => {
    expect(BASIC_COMMANDS).toEqual(["/modelo", "/apis", "/modo", "/nuevo", "/reanudar", "/deshacer", "/ajustes", "/uso", "/privacidad", "/idioma", "/ayuda", "/salir"]);
    const grouped = KEY_GROUPS.flatMap((group) => group.ids);
    expect(grouped).toHaveLength(BASIC_COMMANDS.length);
    expect(new Set(grouped)).toEqual(new Set(BASIC_COMMANDS));
    expect(KEY_GROUPS.map((group) => group.title.es)).toEqual(["Empezar", "Tu trabajo", "Más"]);
    expect(HELP_COMMANDS.filter((entry) => isBasicCommand(entry.id))).toHaveLength(12);
    expect(isBasicCommand("/doctor")).toBe(false);
  });

  it("the Empezar group is about getting started, not money", () => {
    expect(empezar).toEqual(["/modelo", "/apis", "/modo", "/ajustes"]);
    expect(empezar).not.toEqual(expect.arrayContaining(["/maxcost"]));
    expect(empezar).not.toContain("/plan-uso");
    expect(empezar).not.toContain("/goal");
  });

  it("every HELP_COMMANDS entry still matches the README kit's literal shape (no new field inside an entry)", () => {
    expect(helpSource.match(KIT_ENTRY_RX)?.length).toBe(HELP_COMMANDS.length);
  });

  it("the web palette marks the same 12 commands as basic, and the web's short help has the same groups", () => {
    const basic = commandMeta().filter((command) => command.basic).map((command) => command.id);
    expect(basic).toHaveLength(12);
    expect(new Set(basic)).toEqual(new Set(BASIC_COMMANDS));
    expect(commandMeta().find((command) => command.id === "/modelo")?.paletteRank).toBe(0);
    expect(helpMeta().key.map((group) => group.ids)).toEqual(KEY_GROUPS.map((group) => [...group.ids]));
  });

  it("/ayuda todo explains Auto mode: outside the sandbox, tests and builds ask once the AI wrote something (es and en)", () => {
    const es = plain(helpFor("todo", viewContext(100, "es"))).join(" ").replace(/\s+/gu, " ");
    expect(es).toContain("Modo Auto: Edita archivos y ejecuta los tests y builds del proyecto (npm test, pytest, make…); fuera del sandbox, si la IA ha escrito algo, preguntan antes;");
    const en = plain(helpFor("all", viewContext(100, "en"))).join(" ").replace(/\s+/gu, " ");
    expect(en).toContain("Auto mode: Edit files and run the project's tests and builds (npm test, pytest, make…); outside the sandbox, once the AI has written something they ask first;");
  });

  it("/ayuda todo explains Full mode: exactly what runs unasked, everything else asks (es and en)", () => {
    const es = plain(helpFor("todo", viewContext(100, "es"))).join(" ").replace(/\s+/gu, " ");
    expect(es).toContain("Permisos completos: Solo esta sesión. Sin preguntar puede leer archivos, ejecutar cualquier script del proyecto (npm run …, make …), también deploy o publish si existen, y cambiar archivos dentro del proyecto; git y todo lo demás siguen preguntando.");
    expect(es).toContain("En PowerShell, todo pregunta; con un shell que no sea bash ni /bin/sh en /ajustes, todo pregunta salvo consultas como ls o pwd, que no preguntan en ningún modo.");
    expect(es).not.toMatch(/Permisos completos: [^.]*:/u);
    expect(es).not.toContain("Modo Completo");
    const en = plain(helpFor("all", viewContext(100, "en"))).join(" ").replace(/\s+/gu, " ");
    expect(en).toContain("Full permissions: This session only. Without asking it can read files, run any project script (npm run …, make …), deploy or publish too if they exist, and change files inside the project; git and everything else still ask.");
    expect(en).toContain("In PowerShell, everything asks; with a shell other than bash or /bin/sh in /settings, everything asks except look-ups such as ls or pwd, which no mode asks about.");
  });

  it("'/ayuda todo' and '/help all' list every command, in the current language only", () => {
    for (const [lang, word] of [["es", "todo"], ["en", "all"], ["es", "TODOS"]] as const) {
      const text = plain(helpFor(word, viewContext(100, lang))).join("\n");
      const names = shownNames(text);
      expect(names).toHaveLength(HELP_COMMANDS.length);
      for (const entry of HELP_COMMANDS) expect(names).toContain(entry.names[lang][0]);
      const other = lang === "es" ? "en" : "es";
      const foreign = HELP_COMMANDS.flatMap((entry) => entry.names[other].filter((name) => !entry.names[lang].includes(name)));
      for (const name of foreign) expect(names).not.toContain(name);
    }
  });

  it("English help never shows Spanish-only names (the reported /conectar-api, /modelos-rol, /objetivo...)", () => {
    const text = plain(helpFor("all", viewContext(100, "en"))).join("\n");
    for (const name of ["/conectar-api", "/modelos-rol", "/inicio", "/objetivo", "/presupuesto", "/bucles", "/cambios", "/revisar"]) {
      expect(shownNames(text)).not.toContain(name);
    }
  });

  it("'/ayuda <cmd>' still explains one command by any alias", () => {
    const text = plain(helpFor("models", viewContext(100, "es"))).join("\n");
    expect(text).toContain("/modelo");
    expect(text).not.toContain("/models");
  });
});
