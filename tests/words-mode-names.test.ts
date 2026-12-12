import { afterAll, describe, expect, it } from "vitest";
import { sessionModeFor } from "../src/agent/service/slash-dispatch.js";
import { modeUsage } from "../src/app/commands/mode.js";
import { modeLabel } from "../src/app/views/footer.js";
import { setLang } from "../src/lib/lang.js";
import { plain } from "./app-views-fixtures.js";

afterAll(() => setLang("en"));

describe("/mode with a wrong word", () => {
  it("lists the modes by the names the menu and the status line show (en)", () => {
    setLang("en");
    expect(plain([modeUsage()])[0]).toBe("Use ask, auto-edit, auto, plan, full or accept-all.");
  });

  it("lists them by their Spanish names in Spanish", () => {
    setLang("es");
    expect(plain([modeUsage()])[0]).toBe("Usa preguntar, auto-editar, auto, plan, completo o aceptar-todo.");
  });

  it("accepts every word it lists, and the name each mode shows on screen", () => {
    expect(["ask", "auto-edit", "auto", "plan", "full", "accept-all"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto", "plan", "full", "accept-all"]);
    expect(["preguntar", "auto-editar", "auto", "plan", "completo", "aceptar-todo"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto", "plan", "full", "accept-all"]);
    for (const lang of ["en", "es"] as const) {
      setLang(lang);
      for (const mode of ["ask", "auto-edit", "auto", "plan"] as const) expect(sessionModeFor(plain([modeLabel(mode)])[0] ?? "")).toBe(mode);
    }
  });

  it("reads the new names in either case, with any spacing", () => {
    expect(["Editar sin preguntar", "editar SIN preguntar", "Solo planear", "  solo   planear ", "Edit without asking", "PLAN ONLY"].map(sessionModeFor)).toEqual(["auto-edit", "auto-edit", "plan", "plan", "auto-edit", "plan"]);
  });

  it("keeps the old words working", () => {
    expect(["auto-editar", "plan", "editar", "solo plan"].map(sessionModeFor)).toEqual(["auto-edit", "plan", "auto-edit", "plan"]);
    expect(["manual", "edit", "editar", "automático"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto-edit", "auto"]);
  });
});
