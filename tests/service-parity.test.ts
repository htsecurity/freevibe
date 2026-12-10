import { describe, expect, it } from "vitest";
import { HELP_COMMAND_IDS, WEB_PARITY } from "../src/agent/service/parity.js";
import { HELP_COMMANDS } from "../src/app/views/help.js";

/** Web spec §1.2 parity.ts, §4 gate (a): every HELP_COMMANDS id has a web entry, as data. */
describe("WEB_PARITY", () => {
  it("lists exactly the 45 HELP_COMMANDS ids, in order", () => {
    expect(HELP_COMMAND_IDS).toEqual(HELP_COMMANDS.map((entry) => entry.id));
    expect(HELP_COMMAND_IDS).toHaveLength(45);
    expect(Object.keys(WEB_PARITY).sort()).toEqual([...HELP_COMMAND_IDS].sort());
  });

  it("gives every id a web kind, and a reason in es and en to every terminal-only one", () => {
    for (const id of HELP_COMMAND_IDS) {
      const entry = WEB_PARITY[id];
      expect(["action", "panel", "card", "terminal-only"]).toContain(entry.web);
      if (entry.web === "terminal-only" || entry.reason) {
        expect(entry.reason?.es.trim()).toBeTruthy();
        expect(entry.reason?.en.trim()).toBeTruthy();
      }
    }
  });

  it("follows the §4 matrix for the rows it names", () => {
    const kinds = (ids: readonly (typeof HELP_COMMAND_IDS)[number][]) => ids.map((id) => WEB_PARITY[id].web);
    expect(kinds(["/modelo", "/apis", "/sandbox", "/modo", "/ajustes"])).toEqual(["panel", "panel", "panel", "panel", "panel"]);
    expect(kinds(["/seguridad", "/loops", "/contexto", "/salida", "/estado", "/estadisticas", "/ayuda"])).toEqual(Array(7).fill("card"));
    expect(kinds(["/nuevo", "/continuar", "/compactar", "/init", "/privado", "/salir"])).toEqual(Array(6).fill("action"));
  });
});
