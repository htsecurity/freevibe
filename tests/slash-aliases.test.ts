import { afterEach, describe, expect, it } from "vitest";
import { classifyInput, suggestCommand, unknownCommandText } from "../src/app/slash.js";
import { allNames, HELP_COMMANDS } from "../src/app/views/help.js";
import { setLang } from "../src/lib/lang.js";

afterEach(() => setLang("en"));

/** Hard-coded on purpose (reviewed by hand, not derived from HELP_COMMANDS): every name -> the handler that must run. */
const EXPECTED: readonly (readonly [string, string])[] = [
  ["/apis", "/apis"], ["/conectar", "/apis"], ["/conectar-api", "/apis"], ["/connect", "/apis"], ["/login", "/apis"], ["/api", "/apis"],
  ["/roles", "/roles"], ["/modelos-rol", "/roles"],
  ["/plan-uso", "/plan-uso"], ["/plan", "/plan-uso"], ["/strategy", "/plan-uso"], ["/optimize", "/plan-uso"],
  ["/esfuerzo", "/esfuerzo"], ["/effort", "/esfuerzo"],
  ["/goal", "/goal"], ["/objetivo", "/goal"],
  ["/maxcost", "/maxcost"], ["/presupuesto", "/maxcost"],
  ["/advisor", "/advisor"],
  ["/subtareas", "/subtareas"], ["/subtasks", "/subtareas"],
  ["/modelo", "/modelo"], ["/modelos", "/modelo"], ["/m", "/modelo"], ["/model", "/modelo"], ["/models", "/modelo"],
  ["/local", "/local"],
  ["/privado", "/privado"], ["/private", "/privado"],
  ["/claves", "/claves"], ["/keys", "/claves"],
  ["/setup", "/setup"], ["/inicio", "/setup"],
  ["/pensar", "/pensar"], ["/think", "/pensar"],
  ["/herramientas", "/herramientas"], ["/tools", "/herramientas"],
  ["/configurar", "/configurar"], ["/configure", "/configurar"],
  ["/sandbox", "/sandbox"],
  ["/modo", "/modo"], ["/mode", "/modo"],
  ["/seguridad", "/seguridad"], ["/security", "/seguridad"],
  ["/privacidad", "/privacidad"], ["/privacy", "/privacidad"],
  ["/loops", "/loops"], ["/bucles", "/loops"],
  ["/diff", "/diff"], ["/cambios", "/diff"],
  ["/deshacer", "/deshacer"], ["/undo", "/deshacer"],
  ["/salida", "/salida"], ["/output", "/salida"],
  ["/permisos", "/permisos"], ["/permissions", "/permisos"],
  ["/init", "/init"],
  ["/pensamiento", "/pensamiento"], ["/thinking", "/pensamiento"],
  ["/estadisticas", "/estadisticas"], ["/stats", "/estadisticas"],
  ["/uso", "/uso"], ["/usage", "/uso"],
  ["/probar", "/probar"], ["/test", "/probar"],
  ["/nuevo", "/nuevo"], ["/limpiar", "/nuevo"], ["/new", "/nuevo"], ["/clear", "/nuevo"],
  ["/reanudar", "/reanudar"], ["/resume", "/reanudar"], ["/continuar", "/continuar"], ["/continue", "/continuar"],
  ["/compactar", "/compactar"], ["/compact", "/compactar"],
  ["/contexto", "/contexto"], ["/context", "/contexto"],
  ["/estado", "/estado"], ["/status", "/estado"],
  ["/ajustes", "/ajustes"], ["/settings", "/ajustes"],
  ["/ide", "/ide"], ["/editor", "/ide"],
  ["/gateway", "/gateway"],
  ["/doctor", "/doctor"], ["/revisar", "/doctor"],
  ["/actualizar", "/actualizar"], ["/update", "/actualizar"],
  ["/idioma", "/idioma"], ["/lang", "/idioma"],
  ["/ayuda", "/ayuda"], ["/?", "/ayuda"], ["/help", "/ayuda"],
  ["/salir", "/salir"], ["/exit", "/salir"], ["/quit", "/salir"],
];
/** Spellings from the user's own history: trailing space, capitals. */
const TYPED: readonly (readonly [string, string])[] = [["/modelos ", "/modelo"], ["/MODELS", "/modelo"], ["/plan ", "/plan-uso"]];

describe("slash aliases", () => {
  for (const [typed, handler] of [...EXPECTED, ...TYPED]) {
    it(`${JSON.stringify(typed)} runs ${handler}`, () => {
      expect(classifyInput(typed)).toEqual({ kind: "slash", name: handler, arg: "", known: true });
    });
  }

  it("the table covers every name in the help list, and no name belongs to two commands", () => {
    const tabled = new Set(EXPECTED.map(([name]) => name));
    const names = HELP_COMMANDS.flatMap((entry) => allNames(entry));
    expect([...new Set(names)].filter((name) => !tabled.has(name))).toEqual([]);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
    expect(tabled.size).toBe(EXPECTED.length);
  });

  it("keeps the argument after an alias", () => {
    expect(classifyInput("/models openrouter/x")).toEqual({ kind: "slash", name: "/modelo", arg: "openrouter/x", known: true });
    expect(classifyInput("/plan programar toda la tarde < 20$")).toMatchObject({ name: "/plan-uso", arg: "programar toda la tarde < 20$" });
  });
});

describe("did you mean", () => {
  it("suggests the closest name within two edits, in the current language first", () => {
    setLang("es");
    expect(suggestCommand("/ayda")).toBe("/ayuda");
    expect(suggestCommand("/estadistcas")).toBe("/estadisticas");
    expect(suggestCommand("/sandbx")).toBe("/sandbox");
    setLang("en");
    expect(suggestCommand("/hlep")).toBe("/help");
    expect(suggestCommand("/stast")).toBe("/stats");
  });

  it("stays quiet for far-off or very short input", () => {
    setLang("es");
    expect(suggestCommand("/s")).toBeUndefined();
    expect(suggestCommand("/")).toBeUndefined();
    expect(suggestCommand("/xyzzyplugh")).toBeUndefined();
  });
});

describe("unknown command reply", () => {
  it("offers the suggestion in the interface language and never runs it", () => {
    setLang("es");
    expect(String(unknownCommandText("/ayda"))).toBe("Comando desconocido /ayda. ¿Quisiste decir /ayuda?");
    expect(String(unknownCommandText("/qqqqq"))).toBe("Comando desconocido /qqqqq. Prueba /ayuda.");
    setLang("en");
    expect(String(unknownCommandText("/hlep"))).toBe("Unknown command /hlep. Did you mean /help?");
  });
});
