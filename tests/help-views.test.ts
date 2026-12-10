import { afterAll, describe, expect, it } from "vitest";
import { helpFor, HELP_COMMANDS } from "../src/app/views/help.js";
import { setLang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";

afterAll(() => setLang("en"));

/** Command names shown at the start of help rows (the summaries may quote examples). */
function shownNames(text: string): string[] {
  return [...text.matchAll(/^\s+(\/\S+)/gmu)].map((match) => match[1] ?? "");
}

const KEY_ES = ["/plan-uso", "/modelo", "/objetivo", "/presupuesto", "/sandbox", "/diff", "/deshacer", "/seguridad", "/estadisticas", "/nuevo", "/reanudar", "/ayuda"];
const KEY_EN = ["/plan", "/model", "/goal", "/maxcost", "/sandbox", "/diff", "/undo", "/security", "/stats", "/new", "/resume", "/help"];

describe("/ayuda", () => {
  it("es: about 12 key commands in Empezar / Trabajo / Sesión, ending with /ayuda todo", () => {
    const text = plain(helpFor("", viewContext(100, "es"))).join("\n");
    for (const group of ["Empezar", "Trabajo", "Sesión"]) expect(text).toContain(group);
    expect(shownNames(text)).toEqual(KEY_ES);
    expect(text).toContain("/ayuda todo");
  });

  it("en: the same commands under their English names, ending with /help all", () => {
    const text = plain(helpFor("", viewContext(100, "en"))).join("\n");
    for (const group of ["Get started", "Work", "Session"]) expect(text).toContain(group);
    expect(shownNames(text)).toEqual(KEY_EN);
    expect(text).toContain("/help all");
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
