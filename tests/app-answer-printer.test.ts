import { afterAll, describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { AnswerPrinter, MIN_THOUGHT_CHARS } from "../src/app/answer-printer.js";
import { answerLines } from "../src/app/views/turn.js";
import { renderMarkdown } from "../src/tui/markdown.js";
import { textWidth } from "../src/tui/width.js";
import { plain, viewContext } from "./app-views-fixtures.js";

/**
 * The order a turn prints in (thought line, answer, tool cards) and the Claude Code answer layout:
 * `●` on the first row of each message, a two-space indent after, wrapped at width-2 at word breaks.
 */

const LONG_THOUGHT = "x".repeat(MIN_THOUGHT_CHARS + 10);

function harness(columns = 80, lang: "es" | "en" = "es"): { printer: AnswerPrinter; out: string[]; tick: (ms: number) => void } {
  const ctx = viewContext(columns, lang, false);
  const out: string[] = [];
  let clock = 1_000;
  const printer = new AnswerPrinter({
    view: () => ctx,
    clean: (text) => stripTerminal(text),
    commit: (lines: readonly SafeText[]) => out.push(...plain(lines)),
    now: () => clock,
  });
  return { printer, out, tick: (ms) => { clock += ms; } };
}

describe("answer printer: order", () => {
  const original = getLang();
  afterAll(() => setLang(original));

  it("commits the thought line before the step's text, never in the middle: [thought, a, b, c]", () => {
    const { printer, out, tick } = harness();
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    tick(1_900);
    printer.reasoning(5, "more.");
    printer.text("a\nb\n");
    printer.text("c");
    printer.endStep();
    expect(out).toEqual(["✻ Pensó 1,9 s · Ctrl+T", "● a", "  b", "  c"]);
  });

  it("a step with only tools still gets its thought line first (the card is committed after endStep)", () => {
    const { printer, out } = harness();
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    printer.endStep();
    out.push("● Leer(package.json)");
    expect(out[0]).toMatch(/^✻ Pensó/u);
    expect(out[1]).toBe("● Leer(package.json)");
  });

  it("reasoning that arrives after the text started merges silently: one line per step", () => {
    const { printer, out } = harness();
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    printer.text("uno\n");
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    printer.text("dos\n");
    printer.endStep();
    expect(out.filter((row) => row.startsWith("✻"))).toHaveLength(1);
    expect(out).toEqual(["✻ Pensó 0 s · Ctrl+T", "● uno", "  dos"]);
    expect(printer.thoughts).toHaveLength(1);
    expect(printer.thoughts[0]?.chars).toBe(LONG_THOUGHT.length * 2);
  });

  it("skips the line for a tiny thought but keeps it for Ctrl+T", () => {
    const { printer, out } = harness();
    printer.reasoning(3, "hmm");
    printer.text("hola\n");
    printer.endStep();
    expect(out).toEqual(["● hola"]);
    expect(printer.thoughts.map((thought) => thought.text)).toEqual(["hmm"]);
  });

  it("measures the thought to its last reasoning event, not to when it is flushed", () => {
    const { printer, out, tick } = harness(80, "en");
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    tick(2_000);
    printer.reasoning(1, ".");
    tick(9_000);
    printer.text("done\n");
    expect(out[0]).toBe("✻ Thought for 2 s · Ctrl+T");
  });

  it("a thought sent in one chunk is timed from the request, not shown as 0 s", () => {
    const { printer, out, tick } = harness();
    printer.attempt();
    tick(3_400);
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    printer.text("listo\n");
    expect(out[0]).toBe("✻ Pensó 3,4 s · Ctrl+T");
    printer.endStep();
    printer.reasoning(LONG_THOUGHT.length, LONG_THOUGHT);
    printer.endStep();
    expect(out.at(-1)).toBe("✻ Pensó 0 s · Ctrl+T");
  });

  it("every step opens a new message with its own ●; leading blank lines never print a bare marker", () => {
    const { printer, out } = harness();
    printer.text("\n\nprimero\n");
    printer.endStep();
    printer.text("segundo\n\ntercero");
    printer.endStep();
    expect(out).toEqual(["● primero", "● segundo", "", "  tercero"]);
  });
});

describe("answer printer: layout", () => {
  const original = getLang();
  afterAll(() => setLang(original));

  it("wraps at width-2 on word boundaries with a hanging indent (no «peq|ueñas»)", () => {
    const { printer, out } = harness(40);
    printer.text("Este proyecto es una aplicación de ejemplo con listas pequeñas y claras.\n");
    printer.endStep();
    expect(out[0]?.startsWith("● ")).toBe(true);
    for (const row of out.slice(1)) expect(row.startsWith("  ")).toBe(true);
    for (const row of out) expect(textWidth(stripTerminal(row))).toBeLessThanOrEqual(39);
    const words = out.map((row) => row.slice(2)).join(" ").split(" ");
    expect(words).toContain("pequeñas");
  });

  it("bullets keep a hanging indent under their text", () => {
    const { printer, out } = harness(30);
    printer.text("- src/math.js contiene el código fuente principal\n");
    printer.endStep();
    expect(out[0]).toMatch(/^● - src\/math\.js/u);
    expect(out[1]?.startsWith("    ")).toBe(true);
  });

  it("code fences keep their gutter inside the indent and wrap without losing a character", () => {
    const { printer, out } = harness(30);
    printer.text("Mira:\n```\nconst nombre = 'una cadena bastante larga';\n```\n");
    printer.endStep();
    expect(out[0]).toBe("● Mira:");
    const code = out.slice(1);
    for (const row of code) expect(row.startsWith("  │ ")).toBe(true);
    expect(code.map((row) => row.slice(4)).join("")).toBe("const nombre = 'una cadena bastante larga';");
    for (const row of out) expect(textWidth(stripTerminal(row))).toBeLessThanOrEqual(29);
  });

  it("the live preview is laid out like the committed rows", () => {
    const { printer } = harness();
    expect(plain(printer.pending(stripTerminal("escribiendo")))).toEqual(["● escribiendo"]);
    printer.text("ya\n");
    expect(plain(printer.pending(stripTerminal("más")))).toEqual(["  más"]);
  });

  it("the replay path gives the same layout as the stream", () => {
    const ctx = viewContext(80, "es", false);
    const rows = renderMarkdown(stripTerminal("uno\n- dos\n```\ncode\n```"), ctx.theme, () => ctx.width - 2);
    expect(plain(answerLines(rows, true, ctx))).toEqual(["● uno", "  - dos", "  │ code"]);
  });
});
