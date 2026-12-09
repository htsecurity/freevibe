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
    for (const mode of ["ask", "auto-edit", "auto", "plan", "full"] as const) {
      expect(translate("es", MODE_KEYS[mode])).toBe(String(modeLabel(mode)));
    }
  });

  it("the Shift+Tab hint names Full the same way", () => {
    expect(translate("es", "modeTitle", { value: "Preguntar" })).toBe("Modo: Preguntar. Mayús + Tab lo cambia (nunca a Permisos completos).");
    expect(translate("en", "modeTitle", { value: "Ask" })).toBe("Mode: Ask. Shift+Tab changes it (never to Full permissions).");
  });
});
