/**
 * S6-R2-03: a refused resume says why in the terminal's words (src/app/views/in-use.ts
 * sessionInOtherProcess for `other-process`), in the sidebar, the Conversaciones panel and the header,
 * instead of the bare «No se pudo abrir esa conversación».
 */
import { describe, expect, it } from "vitest";
import { sessionInOtherProcess } from "../src/app/views/in-use.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { translate } from "../web/i18n-strings.js";
import { sessionRefusalKey } from "../web/project/session-refusal.js";

describe("the words for a refused session action (S6-R2-03)", () => {
  it("maps each refusal code to its sentence", () => {
    expect(sessionRefusalKey("busy")).toBe("sessionBusy");
    expect(sessionRefusalKey("other-process")).toBe("sessionOtherProcess");
    expect(sessionRefusalKey("not-found")).toBe("sessionNotFound");
    expect(sessionRefusalKey("unreadable")).toBe("sessionRefused");
    expect(sessionRefusalKey(undefined)).toBe("sessionRefused");
  });

  it("another freevibe window says what the terminal says, in both languages", () => {
    const initial = getLang();
    try {
      for (const lang of ["es", "en"] as const) {
        setLang(lang, false);
        expect(translate(lang, sessionRefusalKey("other-process"))).toBe(String(sessionInOtherProcess()));
      }
    } finally {
      setLang(initial, false);
    }
  });

  it("a conversation that is gone says so and what to do", () => {
    expect(translate("es", "sessionNotFound")).toBe("Esa conversación ya no existe. Elige otra.");
    expect(translate("en", "sessionNotFound")).toBe("That conversation no longer exists. Pick another one.");
  });
});
