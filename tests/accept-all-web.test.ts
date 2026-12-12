/**
 * Accept all in the web panel (spec 2026-12-11): the Modo menu, chip and refusal toast use the terminal's
 * words in es and en, and the Shift+Tab hints say it is never reached by the cycle.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ACCEPT_ALL_SANDBOX_REFUSAL } from "../src/agent/service/copy.js";
import { modeLabel } from "../src/app/views/footer.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { WEB_SHORTCUTS } from "../src/web/routes/meta.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import { runWebSlash, type SlashService } from "../src/web/project/slash-run.js";
import { translate } from "../web/i18n-strings.js";
import { MODE_KEYS } from "../web/project/labels.js";

const initialLang = getLang();
afterEach(() => setLang(initialLang, false));

describe("Accept all in the web panel", () => {
  for (const lang of ["es", "en"] as const) {
    it(`its name matches the terminal's in ${lang}`, () => {
      setLang(lang, false);
      expect(translate(lang, MODE_KEYS["accept-all"])).toBe(String(modeLabel("accept-all")));
    });

    it(`the sandbox refusal toast is the terminal's line in ${lang}`, () => {
      expect(translate(lang, "modeHostOnly")).toBe(ACCEPT_ALL_SANDBOX_REFUSAL[lang]);
    });
  }

  it("the Shift+Tab hints name only the three modes the cycle reaches", () => {
    expect(translate("es", "modeTitle", { value: "Preguntar" })).toBe("Modo: Preguntar. Mayús + Tab cambia entre Preguntar, Editar sin preguntar y Solo planear.");
    expect(translate("en", "modeTitle", { value: "Ask" })).toBe("Mode: Ask. Shift+Tab cycles Ask, Edit without asking and Plan only.");
    const shiftTab = WEB_SHORTCUTS.find((key) => key.keys === "Shift+Tab");
    expect(shiftTab?.action).toEqual({ es: "Cambiar entre Preguntar, Editar sin preguntar y Solo planear", en: "Cycle Ask, Edit without asking and Plan only" });
  });
});

describe("a typed /modo aceptar-todo in a sandbox session (review 2026-12-11)", () => {
  it("says why, in the terminal's words, instead of saying nothing", async () => {
    const events: ServiceEvent[] = [];
    const service = {
      publish: (event: ServiceEvent) => { events.push(event); },
      setMode: async () => ({ status: "refused", code: "host-only" }),
    } as unknown as SlashService;
    await runWebSlash("/modo", "aceptar-todo", true, { id: "tab", kind: "web" }, {
      chatOnly: false, service, turn: async () => undefined,
      newSession: async () => ({ status: "applied" }), continueLatest: async () => ({ status: "none" }),
    });
    expect(events).toEqual([{ type: "info", tone: "warn", text: ACCEPT_ALL_SANDBOX_REFUSAL }]);
  });
});
