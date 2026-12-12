/**
 * S6-R2-07: the Modo menu and chip name every mode as the terminal's /modo picker and footer do
 * (src/app/views/footer.ts modeLabel): Full is «Permisos completos» / «Full permissions»; the detail line
 * already says «Solo esta sesión», so the name does not repeat it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { modeLabel } from "../src/app/views/footer.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { translate } from "../web/i18n-strings.js";
import { MODE_KEYS } from "../web/project/labels.js";
import { MODE_NAMES } from "../src/web/project/sandbox-desk.js";

const initialLang = getLang();
afterEach(() => setLang(initialLang, false));

describe("mode names (P44, S6-R2-07)", () => {
  for (const lang of ["es", "en"] as const) {
    it(`Full matches the terminal's in ${lang}`, () => {
      setLang(lang, false);
      expect(translate(lang, MODE_KEYS.full)).toBe(String(modeLabel("full")));
    });
  }

  it("every Spanish name matches the terminal's", () => {
    setLang("es", false);
    for (const mode of ["ask", "auto-edit", "auto", "plan", "full", "accept-all"] as const) {
      expect(translate("es", MODE_KEYS[mode])).toBe(String(modeLabel(mode)));
    }
  });

  it("every English name matches the terminal's", () => {
    setLang("en", false);
    for (const mode of ["ask", "auto-edit", "auto", "plan", "full", "accept-all"] as const) {
      expect(translate("en", MODE_KEYS[mode])).toBe(String(modeLabel(mode)));
    }
  });

  it("the Shift+Tab hint names the three modes it cycles, as the terminal does", () => {
    expect(translate("es", "modeTitle", { value: "Preguntar" })).toBe("Modo: Preguntar. Mayús + Tab cambia entre Preguntar, Editar sin preguntar y Solo planear.");
    expect(translate("en", "modeTitle", { value: "Ask" })).toBe("Mode: Ask. Shift+Tab cycles Ask, Edit without asking and Plan only.");
  });

  it("Ajustes › Modo por defecto names Edit without asking and Plan only as the terminal does (T6-review-2)", () => {
    for (const lang of ["es", "en"] as const) {
      setLang(lang, false);
      expect(translate(lang, "defaultModeAutoEdit")).toBe(String(modeLabel("auto-edit")));
      expect(translate(lang, "defaultModePlan")).toBe(String(modeLabel("plan")));
    }
  });

  it("the sandbox desk's exit line names the modes as the terminal does", () => {
    for (const lang of ["es", "en"] as const) {
      setLang(lang, false);
      for (const mode of ["ask", "auto-edit", "auto", "plan", "full", "accept-all"] as const) expect(MODE_NAMES[mode][lang]).toBe(String(modeLabel(mode)));
    }
  });
});
