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
  it("idle and wide: how to change mode, where the commands are and how to quit (en)", () => {
    const line = plain(footerLines(idle, viewContext(100, "en")))[0] ?? "";
    expect(line).toContain("Tab mode");
    expect(line).toContain("/help");
    expect(line).toContain("Ctrl+C twice: quit");
  });

  it("idle and wide: the same hints in Spanish", () => {
    const line = plain(footerLines(idle, viewContext(100, "es")))[0] ?? "";
    expect(line).toContain("Tab modo");
    expect(line).toContain("/ayuda");
    expect(line).toContain("Ctrl+C dos veces: salir");
  });

  it("narrow: the extra hints give way before the mode hint, and nothing overflows", () => {
    for (const lang of ["en", "es"] as const) {
      const ctx = viewContext(48, lang);
      const lines = plain(footerLines(idle, ctx));
      expect(lines).toHaveLength(1);
      expect((lines[0] ?? "").length).toBeLessThanOrEqual(ctx.width);
      expect(lines[0]).toContain(lang === "es" ? "Tab modo" : "Tab mode");
      expect(lines[0]).not.toContain("Ctrl+C");
    }
  });

  it("while a turn runs the only key hint is Esc: the quit hint is not shown", () => {
    const line = plain(footerLines({ ...idle, running: true, turnRequests: 1 }, viewContext(100, "en")))[0] ?? "";
    expect(line).toContain("Esc stop");
    expect(line).not.toContain("Ctrl+C");
    expect(line).not.toContain("/help");
  });
});
