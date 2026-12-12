/**
 * A menu taller than the terminal is windowed (v0.4 audit a7#0, a0#4): the title, the highlighted
 * option and the hint always stay on screen, "↑ n more / ↓ n more" count what is hidden, and nothing
 * of the menu is left in the scrollback after it closes.
 */
import { describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { openSelect, renderSelect, renderSelectView, selectKey, type SelectState } from "../src/tui/select-list.js";
import { createTerminal } from "../src/tui/terminal.js";
import { createTheme } from "../src/tui/theme.js";
import { textWidth } from "../src/tui/width.js";
import { createMirroredTty, stripSgr } from "./helpers/fake-tty.js";

const theme = createTheme({ color: false, ascii: false });
const s = (text: string) => stripTerminal(text);
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripSgr(line));

function providers(count: number, extra: Partial<ChoicePrompt<string>> = {}): ChoicePrompt<string> {
  return {
    title: s("Keys"),
    body: [],
    options: [
      ...Array.from({ length: count - 1 }, (_, index) => ({ label: s(`Provider ${index + 1}`), value: `p${index + 1}`, detail: s("not set · no key") })),
      { label: s("Cancel"), value: "cancel" },
    ],
    initialIndex: 0,
    cancelValue: "cancel",
    tone: "normal",
    hint: s("↑↓ Enter · Esc close"),
    ...extra,
  };
}

const at = (prompt: ChoicePrompt<string>, index: number, scroll = 0): SelectState => ({ ...openSelect(prompt, 0), index, scroll });
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("renderSelectView: a list taller than the terminal", () => {
  const prompt = providers(17);

  it("draws the full box when no height is given or everything fits", () => {
    const full = renderSelect(prompt, at(prompt, 0), { width: 59, theme });
    expect(full).toHaveLength(2 + 16 * 2 + 1 + 2);
    expect(renderSelectView(prompt, at(prompt, 0), { width: 59, theme, maxRows: 40 }).lines).toEqual(full);
  });

  it.each([19, 12, 8])("keeps the title, the highlighted option and the hint in %i rows, for every option", (maxRows) => {
    let scroll = 0;
    for (let index = 0; index < prompt.options.length; index += 1) {
      const view = renderSelectView(prompt, at(prompt, index, scroll), { width: 59, theme, maxRows });
      scroll = view.scroll;
      const lines = plain(view.lines);
      expect(lines.length).toBeLessThanOrEqual(maxRows);
      expect(lines[0]).toContain("Keys");
      expect(lines.filter((line) => line.includes("›"))).toHaveLength(1);
      expect(lines.find((line) => line.includes("›"))).toContain(index === 16 ? "17. Cancel" : `${index + 1}. Provider ${index + 1}`);
      expect(lines.at(-2)).toContain("Esc close");
      for (const line of view.lines) expect(textWidth(line)).toBe(59);
    }
  });

  it("counts the hidden options above and below", () => {
    const top = plain(renderSelectView(prompt, at(prompt, 0), { width: 59, theme, maxRows: 19 }).lines);
    expect(top.join("\n")).not.toMatch(/↑ \d+ more/u);
    const shownAtTop = top.filter((line) => /\d+\. /u.test(line)).length;
    expect(top.join("\n")).toContain(`↓ ${17 - shownAtTop} more`);
    const end = plain(renderSelectView(prompt, at(prompt, 16), { width: 59, theme, maxRows: 19 }).lines);
    expect(end.join("\n")).not.toMatch(/↓ \d+ more/u);
    const shownAtEnd = end.filter((line) => /\d+\. /u.test(line)).length;
    expect(end.join("\n")).toContain(`↑ ${17 - shownAtEnd} more`);
  });

  it("the window stays put while the highlight moves inside it", () => {
    const first = renderSelectView(prompt, at(prompt, 0), { width: 59, theme, maxRows: 19 });
    const second = renderSelectView(prompt, at(prompt, 2, first.scroll), { width: 59, theme, maxRows: 19 });
    expect(second.scroll).toBe(0);
    const later = renderSelectView(prompt, at(prompt, 12, second.scroll), { width: 59, theme, maxRows: 19 });
    expect(later.scroll).toBeGreaterThan(0);
    const back = renderSelectView(prompt, at(prompt, 11, later.scroll), { width: 59, theme, maxRows: 19 });
    expect(back.scroll).toBe(later.scroll);
  });

  it("with very little room only the highlighted option keeps its detail line", () => {
    const lines = plain(renderSelectView(prompt, at(prompt, 4), { width: 59, theme, maxRows: 9 }).lines);
    expect(lines.filter((line) => line.includes("not set")).length).toBe(1);
    expect(lines.filter((line) => /\d+\. /u.test(line)).length).toBeGreaterThanOrEqual(2);
  });

  it("says «más» in Spanish and «more» in English", () => {
    const previous = getLang();
    try {
      setLang("es");
      const es = plain(renderSelectView(prompt, at(prompt, 8), { width: 59, theme, maxRows: 12 }).lines).join("\n");
      expect(es).toMatch(/↑ \d+ más/u);
      expect(es).toMatch(/↓ \d+ más/u);
      setLang("en");
      const en = plain(renderSelectView(prompt, at(prompt, 8), { width: 59, theme, maxRows: 12 }).lines).join("\n");
      expect(en).toMatch(/↑ \d+ more/u);
      expect(en).toMatch(/↓ \d+ more/u);
    } finally {
      setLang(previous);
    }
  });
});

describe("rich screen at 60x20 with a 17-option menu", () => {
  it("shows title, highlighted row and hint, follows ↓, and leaves nothing behind after closing", async () => {
    const tty = createMirroredTty(60, 20);
    const screen = createRichScreen(createTerminal({ input: tty.input, output: tty.output, env: {}, platform: process.platform }));
    screen.start();
    screen.commit([s("before the menu")]);
    const choice = screen.choose(providers(17));
    await wait(60);
    await tty.screen.flush();
    const opened = tty.screen.viewport();
    expect(opened.join("\n")).toContain("Keys");
    expect(opened.join("\n")).toContain("› 1. Provider 1");
    expect(opened.join("\n")).toContain("Esc close");
    expect(opened.join("\n")).toMatch(/↓ \d+ more/u);

    for (let press = 0; press < 12; press += 1) tty.input.send("\x1b[B");
    await wait(80);
    await tty.screen.flush();
    const moved = tty.screen.viewport();
    expect(moved.join("\n")).toContain("Keys");
    expect(moved.join("\n")).toContain("› 13. Provider 13");
    expect(moved.join("\n")).toMatch(/↑ \d+ more/u);
    expect(moved.join("\n")).toContain("Esc close");
    expect(moved.filter((line) => line.includes("›"))).toHaveLength(1);

    tty.input.send("\x03");
    await expect(choice).resolves.toBe("cancel");
    await wait(60);
    await tty.screen.flush();
    const after = tty.screen.allLines().join("\n");
    expect(after).toContain("before the menu");
    expect(after).not.toContain("Provider");
    expect(after).not.toContain("Keys");
    screen.stop();
  });

  it("a picker with maxRows stays that short even when the terminal has room", async () => {
    const tty = createMirroredTty(100, 40);
    const screen = createRichScreen(createTerminal({ input: tty.input, output: tty.output, env: {}, platform: process.platform }));
    screen.start();
    const choice = screen.choose(providers(17, { maxRows: 10 }));
    await wait(60);
    await tty.screen.flush();
    const box = tty.screen.viewport().filter((line) => /^[╭│╰]/u.test(line));
    expect(box).toHaveLength(10);
    expect(box.join("\n")).toContain("› 1. Provider 1");
    expect(box.join("\n")).toMatch(/↓ \d+ more/u);
    expect(box.join("\n")).toContain("Esc close");
    tty.input.send("\x03");
    await expect(choice).resolves.toBe("cancel");
    screen.stop();
  });

  it("a guarded prompt (a permission) ignores maxRows: every option stays in view and nothing is committed", async () => {
    const tty = createMirroredTty(100, 40);
    const screen = createRichScreen(createTerminal({ input: tty.input, output: tty.output, env: {}, platform: process.platform }));
    screen.start();
    const choice = screen.choose(providers(6, { maxRows: 5, keyGuardMs: 250 }));
    await wait(60);
    await tty.screen.flush();
    const all = tty.screen.allLines().join("\n");
    expect(all).not.toMatch(/[↑↓] \d+ more/u);
    expect(all.match(/Provider 1\b/gu)).toHaveLength(1);
    expect(all).toContain("6. Cancel");
    await wait(300); // past the key guard
    tty.input.send("\x03");
    await expect(choice).resolves.toBe("cancel");
    screen.stop();
  });

  it("a body too tall for the screen goes once to the scrollback and the menu stays whole", async () => {
    const tty = createMirroredTty(60, 20);
    const screen = createRichScreen(createTerminal({ input: tty.input, output: tty.output, env: {}, platform: process.platform }));
    screen.start();
    const body = Array.from({ length: 30 }, (_, index) => s(`table row ${index + 1}`));
    const choice = screen.choose(providers(6, { body, title: s("Usage") }));
    await wait(60);
    await tty.screen.flush();
    const view = tty.screen.viewport().join("\n");
    expect(view).toContain("› 1. Provider 1");
    expect(view).toContain("Esc close");
    const all = tty.screen.allLines().join("\n");
    expect(all.match(/table row 1\b/gu)).toHaveLength(1);
    expect(all.match(/table row 30/gu)).toHaveLength(1);
    expect(all.match(/1\. Provider 1/gu)).toHaveLength(1);
    tty.input.send("\x03");
    await expect(choice).resolves.toBe("cancel");
    screen.stop();
  });
});

describe("option labels and picker bodies wrap at spaces (v0.4 audit a7#8, a0#8)", () => {
  const long = s("Yes, trust this folder and start");

  it("a picker label breaks between words, never inside one", () => {
    const picker: ChoicePrompt<string> = { title: s("Trust"), body: [], options: [{ label: long, value: "yes" }], initialIndex: 0, cancelValue: "no", tone: "normal" };
    const lines = plain(renderSelect(picker, at(picker, 0), { width: 39, theme }));
    expect(lines[1]).toContain("› 1. Yes, trust this folder and");
    expect(lines[2]).toContain("     start");
  });

  it("a permission prompt (guarded) keeps its labels lossless: every cell of the row is used", () => {
    const guarded: ChoicePrompt<string> = { title: s("Run"), body: [], options: [{ label: long, value: "yes" }], initialIndex: 0, cancelValue: "no", tone: "normal", keyGuardMs: 250 };
    const lines = plain(renderSelect(guarded, at(guarded, 0), { width: 39, theme }));
    expect(lines[1]).toContain("› 1. Yes, trust this folder and sta");
    expect(lines[2]).toContain("     rt");
  });

  it("a prose body (bodyWrap words) breaks between words; the default stays exact", () => {
    const text = s("Los mejores modelos con herramientas por puntuación, primero los recientes.");
    const base: ChoicePrompt<string> = { title: s("Modelos"), body: [text], options: [{ label: s("auto"), value: "a" }], initialIndex: 0, cancelValue: "a", tone: "normal" };
    const words = plain(renderSelect({ ...base, bodyWrap: "words" }, at(base, 0), { width: 44, theme }));
    for (const row of words.slice(1, -1)) expect(row).toMatch(/^│ (\S.*)?\s*│$/u);
    expect(words.join("\n")).toContain("primero los");
    expect(words.join("\n")).not.toMatch(/r │\n│ ecientes/u);
    const exact = plain(renderSelect(base, at(base, 0), { width: 44, theme }));
    expect(exact[1]).toHaveLength(44);
    expect(exact[1]?.slice(2, 42)).toBe("Los mejores modelos con herramientas por");
  });
});

describe("section lines in a windowed list", () => {
  const sectioned: ChoicePrompt<string> = {
    ...providers(17),
    options: providers(17).options.map((option, index) => (index >= 4 && index < 10 ? { ...option, section: s("Gratis y listos") } : index >= 10 && index < 16 ? { ...option, section: s("En tu ordenador") } : option)),
  };

  it.each([19, 12, 8])("counts the section lines in the height: %i rows hold the title, the highlighted option and the hint", (maxRows) => {
    let scroll = 0;
    for (let index = 0; index < sectioned.options.length; index += 1) {
      const view = renderSelectView(sectioned, at(sectioned, index, scroll), { width: 59, theme, maxRows });
      scroll = view.scroll;
      const lines = plain(view.lines);
      expect(lines.length).toBeLessThanOrEqual(maxRows);
      expect(lines.filter((line) => line.includes("›"))).toHaveLength(1);
      expect(lines.at(-2)).toContain("Esc close");
    }
  });

  it("draws every section line once when the whole list fits", () => {
    const lines = plain(renderSelect(sectioned, at(sectioned, 0), { width: 59, theme }));
    expect(lines.filter((line) => line.includes("Gratis y listos"))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("En tu ordenador"))).toHaveLength(1);
    expect(lines).toHaveLength(2 + 16 * 2 + 1 + 2 + 2);
  });
});

describe("Ctrl+C and Esc on a card (v0.4 audit a6#7)", () => {
  const esc = { type: "key", name: "escape", ctrl: false, alt: false, shift: false } as const;
  const ctrlC = { type: "key", name: "c", ctrl: true, alt: false, shift: false } as const;

  it("mean the same unless the prompt sets interruptValue", () => {
    const prompt = providers(3);
    expect(selectKey(prompt, at(prompt, 0), esc, 10).chosen).toEqual({ value: "cancel" });
    expect(selectKey(prompt, at(prompt, 0), ctrlC, 10).chosen).toEqual({ value: "cancel" });
  });

  it("Ctrl+C gives interruptValue when set, armed or not; Esc still gives cancelValue", () => {
    const prompt = providers(3, { interruptValue: "quit" });
    expect(selectKey(prompt, at(prompt, 0), ctrlC, 10).chosen).toEqual({ value: "quit" });
    expect(selectKey(prompt, at(prompt, 0), esc, 10).chosen).toEqual({ value: "cancel" });
    const unarmed = openSelect(prompt, 0, { unarmed: true });
    expect(selectKey(prompt, unarmed, ctrlC, 10).chosen).toEqual({ value: "quit" });
    expect(selectKey(prompt, unarmed, esc, 10).chosen).toEqual({ value: "cancel" });
  });
});
