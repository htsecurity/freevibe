/**
 * Line mode (--plain) for screen readers and simple terminals: plain text printed once, hints that are
 * true for a typed answer, one status line only when it changed, and a printed progress line while waiting.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { footerLines } from "../src/app/views/footer.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { LINE_STATUS_TICK_MS } from "../src/app/status-ticker.js";
import { getLang, setLang } from "../src/lib/lang.js";
import { ui, type SafeText } from "../src/lib/safe-text.js";
import { createLineScreen, PROGRESS_MIN_GAP_MS, PROGRESS_REPEAT_MS } from "../src/tui/line-screen.js";
import { EMPTY_LIVE, type ChoicePrompt, type Screen } from "../src/tui/screen.js";
import { createTheme, themeOptions } from "../src/tui/theme.js";
import { NOW, ZONE } from "./app-views-fixtures.js";

interface Harness {
  readonly screen: Screen;
  readonly input: PassThrough;
  readonly text: () => string;
  readonly lines: () => string[];
  advance(ms: number): void;
}

function open(): Harness {
  const input = new PassThrough();
  let rendered = "";
  let clock = 0;
  const output = new Writable({ write(chunk: Buffer, _encoding, done) { rendered += String(chunk); done(); } });
  const screen = createLineScreen(input, output, { now: () => clock });
  screen.start();
  return { screen, input, text: () => rendered, lines: () => rendered.split("\n"), advance: (ms) => { clock += ms; } };
}

/** Built when called, so its words follow the language the test set. */
const trustPrompt = (): ChoicePrompt<"trust" | "exit"> => ({
  title: ui({ en: "Do you trust this folder?", es: "¿Confías en esta carpeta?" }), body: [],
  options: [{ value: "trust", label: ui({ en: "Yes, trust it", es: "Sí, confío" }) }, { value: "exit", label: ui({ en: "No, quit", es: "No, salir" }) }],
  initialIndex: 0, cancelValue: "exit", tone: "normal",
  hint: ui({ en: "Enter to confirm · Esc to quit", es: "Enter para confirmar · Esc para salir" }),
});

const waiting = (seconds: number): SafeText => ui({ en: `waiting for kilo › Muse Ember 1.1 · ${seconds} s`, es: `esperando a kilo › Muse Ember 1.1 · ${seconds} s` });
const spinning = (status: SafeText) => ({ ...EMPTY_LIVE, status, spinning: true });

describe("line mode: a numbered choice", () => {
  const lang = getLang();
  afterEach(() => setLang(lang));

  it("says how to answer by typing, and marks the default option", async () => {
    setLang("en");
    const { screen, input, lines } = open();
    const choice = screen.choose(trustPrompt());
    expect(lines()).toContain("  1. Yes, trust it (default)");
    expect(lines()).toContain("  2. No, quit");
    expect(lines()).toContain("Type the number and press Enter (Enter alone = 1)");
    expect(lines().join("\n")).not.toContain("Enter to confirm");
    expect(lines().join("\n")).not.toContain("Esc");
    input.write("\n");
    await expect(choice).resolves.toBe("trust");
    screen.stop();
  });

  it("says it in Spanish", async () => {
    setLang("es");
    const { screen, input, lines } = open();
    const choice = screen.choose({ ...trustPrompt(), initialIndex: 1 });
    expect(lines()).toContain("  2. No, salir (por defecto)");
    expect(lines()).toContain("Escribe el número y pulsa Enter (solo Enter = 2)");
    input.write("1\n");
    await expect(choice).resolves.toBe("trust");
    screen.stop();
  });

  it("keeps the parts of a hint that are not about keys", async () => {
    setLang("en");
    const { screen, input, lines } = open();
    const choice = screen.choose({ ...trustPrompt(), hint: ui({ en: "Enter to choose · change it later with /lang", es: "Enter para elegir · cámbialo luego con /idioma" }) });
    expect(lines()).toContain("Type the number and press Enter (Enter alone = 1) · change it later with /lang");
    input.write("1\n");
    await choice;
    const permission = screen.choose({ ...trustPrompt(), keyGuardMs: 0, extraKeys: { d: "exit" as const }, hint: ui({ en: "1-3 or ↑↓ Enter · Esc = No · d = see the whole change", es: "1-3 o ↑↓ Enter · Esc = No · d = ver el cambio completo" }) });
    expect(lines()).toContain("Type the number and press Enter");
    expect(lines()).toContain("Or type a letter and press Enter: d = see the whole change");
    input.write("1\n");
    await permission;
    screen.stop();
  });

  it("puts an option's detail under its label", async () => {
    setLang("en");
    const { screen, input, lines } = open();
    const choice = screen.choose({ ...trustPrompt(), options: [{ value: "trust" as const, label: ui({ en: "Light", es: "Claro" }), detail: ui({ en: "For a white terminal", es: "Para una terminal blanca" }) }] });
    expect(lines()).toContain("  1. Light (default)");
    expect(lines()).toContain("     For a white terminal");
    input.write("1\n");
    await choice;
    screen.stop();
  });

  it("a guarded prompt (a permission) has no default: it asks for the number", async () => {
    setLang("en");
    const { screen, input, lines, text } = open();
    const choice = screen.choose({ ...trustPrompt(), keyGuardMs: 0 });
    expect(lines()).toContain("  1. Yes, trust it");
    expect(lines()).toContain("Type the number and press Enter");
    expect(text()).not.toContain("(default)");
    input.write("\n");
    input.write("2\n");
    await expect(choice).resolves.toBe("exit");
    screen.stop();
  });

  it("keeps the letters a prompt accepts, and drops the arrow keys it does not have", async () => {
    setLang("en");
    const { screen, input, lines, text } = open();
    const choice = screen.choose<"open" | "refresh" | "close">({
      title: ui({ en: "Usage", es: "Uso" }), body: [], options: [{ value: "open", label: ui({ en: "kilo", es: "kilo" }) }],
      initialIndex: 0, cancelValue: "close", tone: "normal", extraKeys: { r: "refresh" },
      hint: ui({ en: "↑↓ Enter detail per model · r refresh · Esc close", es: "↑↓ Enter detalle por modelo · r actualizar · Esc cerrar" }),
    });
    expect(lines()).toContain("Or type a letter and press Enter: r refresh");
    expect(text()).not.toContain("↑↓");
    input.write("r\n");
    await expect(choice).resolves.toBe("refresh");
    screen.stop();
  });
});

describe("line mode: the status line before the prompt", () => {
  it("is printed once while it says the same, and again when it changes", async () => {
    const { screen, input, text } = open();
    const footer = ui({ en: " Ask · Muse Ember 1.1 free", es: " Preguntar · Muse Ember 1.1 gratis" });
    const placeholder = ui({ en: "", es: "" });
    const count = (needle: string): number => text().split(needle).length - 1;
    screen.setLive({ ...EMPTY_LIVE, footer: [footer] });
    for (const word of ["one", "two"]) {
      const result = screen.readInput({ placeholder, history: [] });
      input.write(`${word}\n`);
      await result;
    }
    expect(count(footer)).toBe(1);
    const changed = ui({ en: " Auto · Muse Ember 1.1 free", es: " Auto · Muse Ember 1.1 gratis" });
    screen.setLive({ ...EMPTY_LIVE, footer: [changed] });
    const result = screen.readInput({ placeholder, history: [] });
    input.write("three\n");
    await result;
    expect(count(changed)).toBe(1);
    expect(count(footer)).toBe(1);
    screen.stop();
  });
});

describe("line mode: progress while waiting", () => {
  it("prints the status when a wait starts, then at most one line per repeat interval", () => {
    const { screen, lines, advance } = open();
    screen.setLive(spinning(waiting(0)));
    expect(lines().filter((line) => line.includes("kilo"))).toEqual([waiting(0)]);
    for (let second = 1; second < PROGRESS_REPEAT_MS / 1_000; second += 1) {
      advance(1_000);
      screen.setLive(spinning(waiting(second)));
    }
    expect(lines().filter((line) => line.includes("kilo"))).toHaveLength(1);
    advance(LINE_STATUS_TICK_MS - PROGRESS_REPEAT_MS + 1_000);
    screen.setLive(spinning(waiting(15)));
    expect(lines().filter((line) => line.includes("kilo"))).toEqual([waiting(0), waiting(15)]);
    screen.stop();
  });

  it("a new phase is announced, but never two lines within the minimum gap", () => {
    const { screen, lines, advance } = open();
    const thinking = ui({ en: "thinking · 0 s", es: "pensando · 0 s" });
    screen.setLive(spinning(thinking));
    advance(PROGRESS_MIN_GAP_MS - 1);
    screen.setLive(spinning(waiting(2)));
    expect(lines().filter((line) => line !== "")).toEqual([thinking]);
    advance(1);
    screen.setLive(spinning(waiting(3)));
    expect(lines().filter((line) => line !== "")).toEqual([thinking, waiting(3)]);
    screen.stop();
  });

  it("prints nothing when idle, and nothing while a question is open", async () => {
    const { screen, input, text, advance } = open();
    screen.setLive({ ...EMPTY_LIVE, status: waiting(0), spinning: false });
    screen.setLive(EMPTY_LIVE);
    expect(text()).toBe("");
    const choice = screen.choose(trustPrompt());
    const before = text();
    advance(60_000);
    screen.setLive(spinning(waiting(60)));
    expect(text()).toBe(before);
    input.write("1\n");
    await choice;
    screen.stop();
  });

  it("asks for the status every 15 seconds, not every second", () => {
    expect(LINE_STATUS_TICK_MS).toBe(15_000);
    expect(PROGRESS_REPEAT_MS).toBeLessThanOrEqual(LINE_STATUS_TICK_MS);
  });
});

describe("line mode: the theme is plain", () => {
  const lang = getLang();
  afterEach(() => setLang(lang));
  const base = { platform: "darwin" as const, isTTY: true, mode: "line" as const };

  it("has no colour unless FORCE_COLOR asks for it, and is marked plain", () => {
    expect(themeOptions({ ...base, env: { TERM: "xterm-256color" } })).toMatchObject({ color: false, plain: true, reducedMotion: true });
    expect(themeOptions({ ...base, env: { FORCE_COLOR: "1" } }).color).toBe(true);
    expect(themeOptions({ ...base, mode: "rich", env: {} })).toMatchObject({ color: true, plain: false });
  });

  const welcome: WelcomeModel = {
    version: "0.4.0", folder: "~/proyectos/app", git: false, mode: "ask", model: "kilo/kilo-auto/free",
    ready: [{ name: "Kilo", keyless: true }], instructions: [], effort: "medium", isolated: false, roles: {}, roleFacts: {},
  };
  const context = (plain: boolean) => ({ theme: createTheme({ color: false, ascii: false, plain }), width: 99, now: NOW, timeZone: ZONE });

  it("prints the welcome facts as lines, with no box around them", () => {
    setLang("en");
    const boxed = welcomeLines(welcome, context(false)).join("\n");
    const lines = welcomeLines(welcome, context(true));
    expect(boxed).toMatch(/[╭╮╰╯│]/u);
    expect(lines.join("\n")).not.toMatch(/[╭╮╰╯│─✻]/u);
    expect(lines[0]).toBe("freevibe 0.4.0");
    expect(lines.join("\n")).toContain("~/proyectos/app");
  });

  it("the status line is the same in line mode and with the rich screen: mode · model · /help, no key list", () => {
    const model = { model: "kilo/kilo-auto/free", context: { estimate: 0 }, turnRequests: 0, meters: [], mode: "ask" as const, chatOnly: false, running: false };
    setLang("en");
    const shown = (plainMode: boolean): string => footerLines(model, context(plainMode)).join("\n");
    expect(shown(true)).toContain("/help");
    expect(shown(true)).not.toMatch(/Tab|change mode/u);
    expect(shown(false)).not.toMatch(/Tab/u);
    setLang("es");
    expect(shown(true)).toContain("/ayuda");
    expect(shown(true)).not.toContain("cambiar modo");
  });
});
