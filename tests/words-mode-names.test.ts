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
    expect(plain([modeUsage()])[0]).toBe("Use ask, auto-edit, auto, plan or full.");
  });

  it("lists them by their Spanish names in Spanish", () => {
    setLang("es");
    expect(plain([modeUsage()])[0]).toBe("Usa preguntar, auto-editar, auto, plan o completo.");
  });

  it("accepts every word it lists, and the name each mode shows on screen", () => {
    expect(["ask", "auto-edit", "auto", "plan", "full"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto", "plan", "full"]);
    expect(["preguntar", "auto-editar", "auto", "plan", "completo"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto", "plan", "full"]);
    for (const lang of ["en", "es"] as const) {
      setLang(lang);
      for (const mode of ["ask", "auto-edit", "auto"] as const) expect(sessionModeFor(plain([modeLabel(mode)])[0] ?? "")).toBe(mode);
    }
  });

  it("keeps the old words working", () => {
    expect(["manual", "edit", "editar", "automático"].map(sessionModeFor)).toEqual(["ask", "auto-edit", "auto-edit", "auto"]);
  });
});
