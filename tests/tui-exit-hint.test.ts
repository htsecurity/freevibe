/**
 * v0.4 audit a6#7: the first Ctrl+C at the prompt says what a second one does, for as long as it
 * would quit (3 s), in the user's language. The second one inside that window quits.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { EXIT_WINDOW_MS } from "../src/tui/editor.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
import { createTerminal } from "../src/tui/terminal.js";
import { createMirroredTty } from "./helpers/fake-tty.js";

const saved = getLang();
afterEach(() => { vi.useRealTimers(); setLang(saved); });

const footer = [stripTerminal(" ⏵ Ask · ⇧Tab mode")];
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function open(lang: "en" | "es") {
  setLang(lang);
  const tty = createMirroredTty(80, 24);
  const screen = createRichScreen(createTerminal({ input: tty.input, output: tty.output, env: {}, platform: process.platform }));
  screen.start();
  screen.setLive({ stream: [], spinning: false, popup: [], footer });
  const input = screen.readInput({ placeholder: stripTerminal("Ask for a task"), history: [] });
  return { tty, screen, input };
}

describe("Ctrl+C at the prompt", () => {
  it("waits 3 seconds for the second press", () => {
    expect(EXIT_WINDOW_MS).toBe(3_000);
  });

  it.each([["en", "Press Ctrl+C again to quit"], ["es", "Pulsa Ctrl+C otra vez para salir"]] as const)("the first press shows the hint in place of the footer (%s)", async (lang, hint) => {
    const { tty, screen, input } = open(lang);
    await wait(50);
    await tty.screen.flush();
    expect(tty.screen.viewport().join("\n")).toContain("⇧Tab mode");
    expect(tty.screen.viewport().join("\n")).not.toContain(hint);
    tty.input.send("\x03");
    await wait(80);
    await tty.screen.flush();
    expect(tty.screen.viewport().join("\n")).toContain(hint);
    tty.input.send("\x03");
    await expect(input).resolves.toEqual({ kind: "exit" });
    screen.stop();
  });

  it("typing anything else puts the footer back", async () => {
    const { tty, screen } = open("en");
    tty.input.send("\x03");
    await wait(80);
    tty.input.send("h");
    await wait(80);
    await tty.screen.flush();
    const view = tty.screen.viewport().join("\n");
    expect(view).not.toContain("Press Ctrl+C again to quit");
    expect(view).toContain("⇧Tab mode");
    screen.stop();
  });

  it("the hint goes away by itself when the window closes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { tty, screen } = open("en");
    tty.input.send("\x03");
    await vi.advanceTimersByTimeAsync(200);
    await tty.screen.flush();
    expect(tty.screen.viewport().join("\n")).toContain("Press Ctrl+C again to quit");
    await vi.advanceTimersByTimeAsync(EXIT_WINDOW_MS + 200);
    await tty.screen.flush();
    const view = tty.screen.viewport().join("\n");
    expect(view).not.toContain("Press Ctrl+C again to quit");
    expect(view).toContain("⇧Tab mode");
    screen.stop();
  });
});
