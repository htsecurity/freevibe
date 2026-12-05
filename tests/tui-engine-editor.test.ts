import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import { ui } from "../src/lib/safe-text.js";
import type { Completion } from "../src/tui/screen.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createEditor, editorKey, renderEditor, submittedText, type EditorContext, type EditorState, type EditorStep } from "../src/tui/editor.js";
import { createKeyDecoder, type KeyEvent } from "../src/tui/keys.js";
import { createTheme } from "../src/tui/theme.js";
import { textWidth } from "../src/tui/width.js";
import { hasControl, stripSgr } from "./helpers/fake-tty.js";
import { FUZZ_SEED, NONE, forbidden, hostileString, prng } from "./helpers/terminal-fuzz.js";

const theme = createTheme({ color: true, ascii: false });
const placeholder = ui({ en: "Ask for something…", es: "Pide algo…" });
const ctx: EditorContext = { now: 10_000 };

/** Feeds raw terminal input through the real decoder into the editor; returns the last step. */
function type(state: EditorState, input: string, context: EditorContext = ctx): { state: EditorState; effects: EditorStep["effect"][] } {
  const decoder = createKeyDecoder();
  return feed(state, decoder.push(input), context);
}

function feed(state: EditorState, events: readonly KeyEvent[], context: EditorContext = ctx): { state: EditorState; effects: EditorStep["effect"][] } {
  let current = state;
  const effects: EditorStep["effect"][] = [];
  for (const event of events) {
    const step = editorKey(current, event, context);
    current = step.state;
    if (step.effect) effects.push(step.effect);
  }
  return { state: current, effects };
}

const typed = (input: string, history: readonly string[] = []): EditorState => type(createEditor(history), input).state;

describe("editor model (§7.8)", () => {
  const lang = getLang();
  beforeEach(() => setLang("es"));
  afterEach(() => setLang(lang));

  it("inserts text at the cursor and submits on Enter", () => {
    const state = typed("hola mundo");
    expect(state.text).toBe("hola mundo");
    expect(state.cursor).toBe(10);
    const { state: after, effects } = type(state, "\r");
    expect(effects).toEqual([{ kind: "submit", text: "hola mundo" }]);
    expect(after.text).toBe("");
  });

  it("does not submit an empty or blank input", () => {
    expect(type(typed("   "), "\r").effects).toEqual([]);
  });

  it.each([
    ["Alt+Enter", "\x1b\r"],
    ["Ctrl+J", "\n"],
    ["Shift+Enter (CSI-u)", "\x1b[13;2u"],
  ])("inserts a new line with %s", (_name, keys) => {
    const { state, effects } = type(typed("uno"), `${keys}dos`);
    expect(effects).toEqual([]);
    expect(state.text).toBe("uno\ndos");
  });

  it("continues on the next line when Enter follows a trailing backslash", () => {
    const { state, effects } = type(typed("uno \\"), "\rdos");
    expect(effects).toEqual([]);
    expect(state.text).toBe("uno \ndos");
  });

  it("moves by grapheme and deletes whole graphemes", () => {
    let state = typed("ae\u0301😀");
    state = type(state, "\x7f").state;
    expect(state.text).toBe("ae\u0301");
    state = type(state, "\x1b[D\x1b[3~").state;
    expect(state.text).toBe("a");
  });

  it("edits lines with Ctrl+A/E/U/K/W, Home/End and word moves", () => {
    expect(type(typed("uno dos"), "\x01X").state.text).toBe("Xuno dos");
    expect(type(type(typed("uno dos"), "\x01").state, "\x05Y").state.text).toBe("uno dosY");
    expect(type(typed("uno dos"), "\x1b[D\x1b[D\x15").state.text).toBe("os");
    expect(type(typed("uno dos"), "\x1b[H\x0b").state.text).toBe("");
    expect(type(typed("uno dos tres"), "\x17").state.text).toBe("uno dos ");
    expect(type(typed("uno dos tres"), "\x1b\x7f").state.text).toBe("uno dos ");
    expect(type(typed("uno dos tres"), "\x1b[1;3D\x1b[1;3DX").state.text).toBe("uno Xdos tres");
    expect(type(typed("uno dos tres"), "\x1bb\x1bbX").state.text).toBe("uno Xdos tres");
    expect(type(type(typed("uno dos tres"), "\x01").state, "\x1bfX").state.text).toBe("unoX dos tres");
    expect(type(typed("uno\ndos"), "\x01X").state.text).toBe("uno\nXdos");
  });

  it("moves between lines with ↑/↓ inside a multi-line input", () => {
    const state = type(typed("abc\nde"), "\x1b[AX").state;
    expect(state.text).toBe("abXc\nde");
  });

  it("walks the history on the first/last line and restores the draft", () => {
    let state = typed("borrador", ["primero", "segundo"]);
    state = type(state, "\x1b[A").state;
    expect(state.text).toBe("segundo");
    state = type(state, "\x1b[A").state;
    expect(state.text).toBe("primero");
    state = type(state, "\x1b[A").state;
    expect(state.text).toBe("primero");
    state = type(state, "\x1b[B\x1b[B").state;
    expect(state.text).toBe("borrador");
  });

  it("clears on Ctrl+C and exits on a second Ctrl+C within 1.5 s", () => {
    const first = editorKey(typed("algo"), keyCtrl("c"), { now: 1_000 });
    expect(first.state.text).toBe("");
    expect(first.effect).toEqual({ kind: "exit-armed" });
    expect(editorKey(first.state, keyCtrl("c"), { now: 2_400 }).effect).toEqual({ kind: "exit" });
    const late = editorKey(first.state, keyCtrl("c"), { now: 2_600 });
    expect(late.effect).toEqual({ kind: "exit-armed" });
  });

  it("exits on Ctrl+D only when the input is empty", () => {
    expect(editorKey(createEditor(), keyCtrl("d"), ctx).effect).toEqual({ kind: "exit" });
    const step = type(type(typed("ab"), "\x1b[D").state, "\x04");
    expect(step.effects).toEqual([]);
    expect(step.state.text).toBe("a");
  });

  it("reports Esc, Shift+Tab and Ctrl+L to the screen", () => {
    expect(type(typed("x"), "\x1b").effects).toEqual([{ kind: "escape" }]);
    expect(type(typed("x"), "\x1b[Z").effects).toEqual([{ kind: "shift-tab" }]);
    expect(type(typed("x"), "\x0c").effects).toEqual([{ kind: "redraw" }]);
  });

  it("inserts a short paste inline and never submits it", () => {
    const { state, effects } = type(createEditor(), "\x1b[200~uno\rdos\r\n\x1b[201~");
    expect(effects).toEqual([]);
    expect(state.text).toBe("uno\ndos\n");
  });

  it("collapses a paste over 20 lines and sends the full text", () => {
    const body = Array.from({ length: 34 }, (_, i) => `línea ${i + 1}`).join("\n");
    const { state, effects } = type(typed("mira: "), `\x1b[200~${body}\x1b[201~`);
    expect(effects).toEqual([]);
    expect(state.text).toBe("mira: [pegado: 34 líneas]");
    const sent = type(state, "\r").effects;
    expect(sent).toEqual([{ kind: "submit", text: `mira: ${body}` }]);
  });

  it("numbers a second long paste and deletes a placeholder whole", () => {
    const body = Array.from({ length: 25 }, () => "x").join("\n");
    let state = type(createEditor(), `\x1b[200~${body}\x1b[201~ \x1b[200~${body}\x1b[201~`).state;
    expect(state.text).toBe("[pegado: 25 líneas] [pegado #2: 25 líneas]");
    state = type(state, "\x7f").state;
    expect(state.text).toBe("[pegado: 25 líneas] ");
    expect(type(state, "\r").effects).toEqual([{ kind: "submit", text: `${body} ` }]);
  });

  it("uses the English placeholder in English", () => {
    setLang("en");
    const body = Array.from({ length: 21 }, () => "y").join("\n");
    expect(type(createEditor(), `\x1b[200~${body}\x1b[201~`).state.text).toBe("[pasted: 21 lines]");
  });

  it("completes a single candidate and lists several", () => {
    const complete = (text: string, cursor: number): Completion | undefined =>
      text.startsWith("/u")
        ? { start: 0, end: cursor, candidates: [{ insert: "/uso", label: stripTerminal("/uso") }] }
        : text.startsWith("/c")
          ? {
              start: 0,
              end: cursor,
              candidates: [
                { insert: "/claves", label: stripTerminal("/claves") },
                { insert: "/compactar", label: stripTerminal("/compactar") },
              ],
            }
          : undefined;
    expect(type(typed("/u"), "\t", { now: 0, complete }).state.text).toBe("/uso");
    const many = type(typed("/c"), "\t", { now: 0, complete });
    expect(many.state.text).toBe("/c");
    expect(many.effects[0]?.kind).toBe("candidates");
  });

  it("collapses at 21 lines, not at exactly 20", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    expect(type(createEditor(), `\x1b[200~${twenty}\x1b[201~`).state.text).toBe(twenty);
    expect(type(createEditor(), `\x1b[200~${twenty}\nl20\x1b[201~`).state.text).toBe("[pegado: 21 líneas]");
  });

  it("exits on a second Ctrl+C at exactly 1.5 s, not a millisecond later", () => {
    const armed = editorKey(typed("x"), keyCtrl("c"), { now: 1_000 }).state;
    expect(editorKey(armed, keyCtrl("c"), { now: 2_500 }).effect).toEqual({ kind: "exit" });
    expect(editorKey(armed, keyCtrl("c"), { now: 2_501 }).effect).toEqual({ kind: "exit-armed" });
  });

  it("counts a tab as two cells when moving between lines", () => {
    // Tab is completion when typed, so tabs come in through a paste.
    const pasted = (text: string): EditorState => type(createEditor(), `\x1b[200~${text}\x1b[201~`).state;
    expect(type(pasted("12345\n\tx"), "\x1b[A").state.cursor).toBe(3);
    const below = type(type(pasted("\tx\n123"), "\x1b[A").state, "\x1b[B").state;
    expect(below.cursor).toBe(6);
    expect(type(pasted("\tx\n12345"), "\x01\x1b[C\x1b[C\x1b[A").state.cursor).toBe(1);
  });

  it("cleans a single completion before it enters the buffer", () => {
    const complete = (): Completion => ({ start: 0, end: 2, candidates: [{ insert: "/u\x1b[2J\u202e\x07\u0085so", label: stripTerminal("/uso") }] });
    const state = type(typed("/u"), "\t", { now: 0, complete }).state;
    expect(state.text).toBe("/u[2Jso");
    expect(hasControl(state.text)).toBe(false);
  });

  it("cleans a collapsed paste, so the submitted text holds no control character", () => {
    const hostile = Array.from({ length: 25 }, (_, i) => `l${i}\x1b[31m\u0000\u202e\u0085\x07`).join("\r\n");
    const state = type(createEditor(), `\x1b[200~${hostile}\x1b[201~`).state;
    expect(state.text).toBe("[pegado: 25 líneas]");
    const sent = submittedText(state);
    expect(hasControl(sent)).toBe(false);
    expect(sent).not.toMatch(/[\u202e\u0085]/);
    expect(sent.split("\n")).toHaveLength(25);
  });

  it("keeps control characters and escapes out of the buffer (pastes, typing, history)", () => {
    const state = type(createEditor(["\x1b]0;pwned\x07hist"]), "\x1b[200~a\x1b[2Jb\u202ec\x1b[201~\x1b[A").state;
    expect(state.text).toBe("]0;pwnedhist");
    const pasted = type(createEditor(), "\x1b[200~a\x1b[2Jb\u202ec\u0000\x1b[201~").state;
    expect(pasted.text).toBe("a[2Jbc");
  });
});

describe("editor rendering", () => {
  it("shows the dim placeholder with a cursor when empty", () => {
    const view = renderEditor(createEditor(), { width: 40, placeholder, theme });
    expect(view.lines).toHaveLength(1);
    expect(stripSgr(view.lines[0] ?? "")).toBe(`› ${placeholder}`);
    expect(view.lines[0]).toContain("\x1b[7m");
    expect(view.cursorRow).toBe(0);
  });

  it("wraps long input to the width, prefixes continuation rows and places the cursor", () => {
    const state = typed("a".repeat(25));
    const view = renderEditor(state, { width: 12, placeholder, theme });
    expect(view.lines.map((line) => stripSgr(line).trimEnd())).toEqual(["› aaaaaaaaaa", "  aaaaaaaaaa", "  aaaaa"]);
    for (const line of view.lines) expect(textWidth(line)).toBeLessThanOrEqual(12);
    expect(view.cursorRow).toBe(2);
  });

  it("shows at most 8 rows, scrolled to keep the cursor visible", () => {
    const state = typed(Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n"));
    const view = renderEditor(state, { width: 20, placeholder, theme });
    expect(view.lines).toHaveLength(8);
    expect(stripSgr(view.lines[7] ?? "").trim()).toBe("l11");
    expect(view.cursorRow).toBe(7);
  });

  it("never draws a control character from hostile pasted input (S1 fuzz corpus)", () => {
    const random = prng(FUZZ_SEED);
    for (let round = 0; round < 300; round += 1) {
      const hostile = hostileString(random);
      const state = type(createEditor(), `\x1b[200~${hostile}\x1b[201~`).state;
      const view = renderEditor(state, { width: 30, placeholder, theme });
      for (const line of view.lines) expect(forbidden(stripSgr(line), NONE), JSON.stringify(hostile)).toEqual([]);
    }
  });
});

describe("editor fuzz: typed bytes and completions", () => {
  it("never throws and never draws a control character, whatever is typed or completed", () => {
    const random = prng(FUZZ_SEED ^ 0x1234);
    for (let round = 0; round < 300; round += 1) {
      const bytes = Buffer.from(hostileString(random), "utf8");
      const decoder = createKeyDecoder();
      const hostileInsert = hostileString(random);
      const context: EditorContext = {
        now: round * 2_000,
        complete: (_text, cursor) => ({ start: 0, end: cursor, candidates: [{ insert: hostileInsert, label: stripTerminal(hostileInsert) }] }),
      };
      let state = createEditor([hostileString(random)]);
      for (let start = 0; start < bytes.length; start += 3) {
        state = feed(state, decoder.push(bytes.subarray(start, start + 3)), context).state;
      }
      state = feed(state, [{ type: "key", name: "tab", ctrl: false, alt: false, shift: false }], context).state;
      for (const width of [3, 12, 40]) {
        for (const line of renderEditor(state, { width, placeholder, theme }).lines) {
          expect(forbidden(stripSgr(line), NONE)).toEqual([]);
        }
      }
    }
  });
});

function keyCtrl(name: string): KeyEvent {
  return { type: "key", name, ctrl: true, alt: false, shift: false };
}
