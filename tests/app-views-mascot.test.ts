import { describe, expect, it } from "vitest";
import { MASCOT_ART, MASCOT_COLUMNS, MASCOT_MIN_WIDTH, MASCOT_PALETTE, MASCOT_ROWS, mascotLines, showMascot } from "../src/app/views/mascot.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { createTheme, pixelArt } from "../src/tui/theme.js";
import { textWidth } from "../src/tui/width.js";
import { plain, viewContext } from "./app-views-fixtures.js";

const HALF_TOP = "▀";
const HALF_BOTTOM = "▄";

const model: WelcomeModel = {
  version: "0.1.0",
  folder: "~/proyectos/panaderia",
  git: true,
  branch: "main",
  mode: "ask",
  model: "freevibe/agent",
  ready: [{ name: "Kilo", keyless: true }],
  instructions: [],
};

const hasMascot = (lines: readonly string[]): boolean => lines.some((line) => line.includes(HALF_TOP) || line.includes(HALF_BOTTOM));

describe("pixelArt (half-block pixels)", () => {
  const theme = createTheme({ color: true, ascii: false });

  it("draws ▀ with fg = top and bg = bottom, ▄ for bottom only, ▀ fg-only for top only, a space for none", () => {
    const [row] = pixelArt([[52, 95, undefined, undefined], [130, undefined, 92, undefined]], theme);
    expect(row).toBe(
      "\u001b[38;5;52;48;5;130m▀\u001b[39;49m" + "\u001b[38;5;95m▀\u001b[39m" + "\u001b[38;5;92m▄\u001b[39m" + " ",
    );
  });

  it("treats a missing last row and out-of-range indexes as transparent", () => {
    expect(pixelArt([[300, -1, 1.5]], theme)).toEqual(["   "]);
    expect(pixelArt([[7]], theme)).toEqual(["\u001b[38;5;7m▀\u001b[39m"]);
  });

  it("is blank without colour", () => {
    expect(pixelArt([[52], [95]], createTheme({ color: false, ascii: false }))).toEqual([" "]);
  });
});

describe("welcome FV mark", () => {
  it("holds 16×12 pixels whose symbols all have a colour", () => {
    expect(MASCOT_ART).toHaveLength(12);
    for (const row of MASCOT_ART) {
      expect([...row]).toHaveLength(16);
      for (const symbol of row) expect(symbol === "." || MASCOT_PALETTE[symbol] !== undefined).toBe(true);
    }
  });

  it("renders as 16 columns × 6 rows of half blocks", () => {
    const lines = mascotLines(createTheme({ color: true, ascii: false }));
    expect(lines).toHaveLength(MASCOT_ROWS);
    expect(MASCOT_ROWS).toBe(6);
    expect(MASCOT_COLUMNS).toBe(16);
    for (const line of lines) expect(textWidth(line)).toBe(16);
    for (const line of plain(lines)) expect(line).toMatch(/^[▀▄ ]{16}$/u);
    // Both halves of the solid F bar use a single ink. Only the ink changes in light mode.
    expect(lines[2]?.startsWith(" \u001b[38;5;231;48;5;231m▀\u001b[39;49m")).toBe(true);
    const light=mascotLines(createTheme({ color:true, ascii:false, palette:"light" }));
    expect(light[2]?.startsWith(" \u001b[38;5;16;48;5;16m▀\u001b[39;49m")).toBe(true);
    expect(plain(light)).toEqual(plain(lines));
  });

  it("shows only with colour, Unicode glyphs and room for it", () => {
    expect(showMascot(viewContext(80, "es"))).toBe(true);
    expect(showMascot(viewContext(MASCOT_MIN_WIDTH + 1, "es"))).toBe(true);
    expect(showMascot(viewContext(MASCOT_MIN_WIDTH, "es"))).toBe(false);
    expect(showMascot(viewContext(80, "es", false))).toBe(false);
    expect(showMascot({ ...viewContext(80, "es"), theme: createTheme({ color: true, ascii: true }) })).toBe(false);
  });

  it("sits at the left of the welcome box with the text vertically centred to its right", () => {
    const ctx = viewContext(80, "es");
    const lines = welcomeLines(model, ctx);
    const rows = plain(lines);
    const body = rows.slice(1, 1 + MASCOT_ROWS);
    expect(rows[1 + MASCOT_ROWS]?.startsWith("╰")).toBe(true);
    for (const row of body) {
      expect(row.startsWith("│ ")).toBe(true);
      expect(row.slice(2, 2 + MASCOT_COLUMNS)).toMatch(/^[▀▄ ]{16}$/u);
      expect(textWidth(lines[body.indexOf(row) + 1] ?? "")).toBe(textWidth(lines[0] ?? ""));
    }
    // Two text rows in six: rows 3 and 4 of the box, both starting right after the mascot and a gap.
    const text = body.map((row) => row.slice(2 + MASCOT_COLUMNS + 2).trimEnd().replace(/│$/u, "").trimEnd());
    expect(text).toEqual(["", "", expect.stringContaining("~/proyectos/panaderia"), expect.stringContaining("automático"), "", ""]);
  });

  it("is hidden for NO_COLOR, FREEVIBE_ASCII and narrow terminals, which keep the text-only welcome", () => {
    expect(hasMascot(plain(welcomeLines(model, viewContext(80, "en", false))))).toBe(false);
    expect(hasMascot(plain(welcomeLines(model, { ...viewContext(80, "en"), theme: createTheme({ color: true, ascii: true }) })))).toBe(false);
    const narrow = plain(welcomeLines(model, viewContext(MASCOT_MIN_WIDTH, "en")));
    expect(hasMascot(narrow)).toBe(false);
    expect(narrow[1]).toContain("~/proyectos/panaderia");
  });

  it("centres the mascot instead when the text is taller than six rows", () => {
    const tall: WelcomeModel = {
      ...model,
      roles: { architect: "google/gemini-4-hydrogen", advisor: "anthropic/claude-haiku-5.5", worker: "qwen/qwen3-coder-30b-a3b-instruct" },
      goal: "Una tienda online para la panadería con pedidos, pagos con tarjeta, recogida en tienda y un panel para ver los pedidos del día y las existencias",
      sandbox: "online",
    };
    const rows = plain(welcomeLines(tall, viewContext(80, "es")));
    const bottom = rows.findIndex((row) => row.startsWith("╰"));
    expect(bottom - 1).toBeGreaterThan(MASCOT_ROWS);
    const drawn = rows.slice(1, bottom).map((row) => /[▀▄]/u.test(row.slice(2, 2 + MASCOT_COLUMNS)));
    const first = drawn.indexOf(true);
    expect(drawn.lastIndexOf(true) - first + 1).toBeLessThanOrEqual(MASCOT_ROWS);
    expect(first).toBe(Math.floor((bottom - 1 - MASCOT_ROWS) / 2));
  });
});
