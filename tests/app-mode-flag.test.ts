/** --mode: the error names the modes as the app and app.json do, and each of those names is accepted. */
import { describe, expect, it } from "vitest";
import { MODE_FLAG_ERROR, modeFor } from "../src/app/modes.js";

describe("--mode names", () => {
  it("accepts every name its error message lists, in both languages", () => {
    expect(["ask", "auto-edit", "auto", "plan"].map(modeFor)).toEqual(["ask", "auto-edit", "auto", "plan"]);
    expect(["preguntar", "auto-editar", "auto", "plan"].map(modeFor)).toEqual(["ask", "auto-edit", "auto", "plan"]);
    for (const name of ["ask", "auto-edit", "auto", "plan"]) expect(MODE_FLAG_ERROR.en).toContain(name);
    for (const name of ["preguntar", "auto-editar", "auto", "plan"]) expect(MODE_FLAG_ERROR.es).toContain(name);
  });

  it("says Full permissions is per session and never accepts it as a saved mode", () => {
    expect(MODE_FLAG_ERROR.en).toContain("Full permissions is per session: use /mode");
    expect(MODE_FLAG_ERROR.es).toContain("Permisos completos es por sesión: usa /modo");
    expect(modeFor("full")).toBeUndefined();
    expect(modeFor("bogus")).toBeUndefined();
  });
});
