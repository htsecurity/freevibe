import { afterAll, describe, expect, it } from "vitest";
import { firstRunPrompt, languagePrompt } from "../src/app/views/first-run.js";
import { footerLines, type FooterModel } from "../src/app/views/footer.js";
import { setLang } from "../src/lib/lang.js";
import { plain, viewContext } from "./app-views-fixtures.js";

afterAll(() => setLang("en"));

const idle: FooterModel = { model: "kilo/muse-ember-1.1", turnRequests: 0, mode: "ask", chatOnly: false, running: false, meters: [] };

describe("key hints on the first screens", () => {
  it("language card: says how to move and choose, in both languages whatever the detected one", () => {
    for (const detected of ["en", "es"] as const) {
      setLang(detected);
      const hint = plain([languagePrompt(detected).hint ?? languagePrompt(detected).title])[0] ?? "";
      expect(hint).toBe("Use ↑ ↓ and press Enter · Usa ↑ ↓ y pulsa Enter");
    }
  });

  it("trust card: says how to move, confirm and quit (en and es)", () => {
    const en = firstRunPrompt({ folder: "~/p" }, viewContext(80, "en"));
    expect(plain([en.hint ?? en.title])[0]).toBe("↑↓ to move · Enter to confirm · Esc to quit");
    const es = firstRunPrompt({ folder: "~/p" }, viewContext(80, "es"));
    expect(plain([es.hint ?? es.title])[0]).toBe("↑↓ para moverte · Enter para confirmar · Esc para salir");
  });
});

describe("key hints on the status line", () => {
  it("idle: only where the commands are; Mayús+Tab and Ctrl+C twice live in /modo and /ayuda todo (en)", () => {
    const line = plain(footerLines(idle, viewContext(100, "en")))[0] ?? "";
    expect(line).toContain("/help");
    expect(line).not.toMatch(/Tab|Ctrl\+C|Esc/u);
  });

  it("idle: the same in Spanish", () => {
    const line = plain(footerLines(idle, viewContext(100, "es")))[0] ?? "";
    expect(line).toContain("/ayuda");
    expect(line).not.toMatch(/Tab|Ctrl\+C|Esc/u);
  });

  it("narrow: /ayuda gives way before the mode and the model, and nothing overflows", () => {
    for (const lang of ["en", "es"] as const) {
      const ctx = viewContext(24, lang);
      const lines = plain(footerLines(idle, ctx));
      expect(lines).toHaveLength(1);
      expect((lines[0] ?? "").length).toBeLessThanOrEqual(ctx.width);
      expect(lines[0]).toContain(lang === "es" ? "Preguntar" : "Ask");
      expect(lines[0]).not.toMatch(/\/ayuda|\/help/u);
    }
  });

  it("while a turn runs Esc joins /ayuda, and outlasts it on a narrow line; never the quit hint", () => {
    const line = plain(footerLines({ ...idle, running: true, turnRequests: 1 }, viewContext(100, "en")))[0] ?? "";
    expect(line).toContain("/help · Esc stop");
    expect(line).not.toContain("Ctrl+C");
    const narrow = plain(footerLines({ ...idle, running: true, turnRequests: 1 }, viewContext(36, "en")))[0] ?? "";
    expect(narrow).toContain("Esc stop");
    expect(narrow).not.toContain("/help");
  });
});
