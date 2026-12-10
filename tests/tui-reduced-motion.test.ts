/**
 * Reduced motion: in rich mode the animated spinner redraws the live block about 11 times a second, which a
 * screen reader or a braille display follows as a flood. With FREEVIBE_REDUCED_MOTION=1 the mark is still,
 * so the block is redrawn only when its text changes.
 */
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ACCESSIBILITY_HELP } from "../src/lib/accessibility-help.js";
import { ui } from "../src/lib/safe-text.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
import { EMPTY_LIVE } from "../src/tui/screen.js";
import { createTerminal } from "../src/tui/terminal.js";

class FakeInput extends EventEmitter {
  raw = false;
  setRawMode(raw: boolean): void { this.raw = raw; }
  resume(): void { /* fixture */ }
  pause(): void { /* fixture */ }
}

class FakeOutput extends EventEmitter {
  text = "";
  columns = 100;
  rows = 30;
  isTTY = true;
  write(text: string): void { this.text += text; }
}

const SYNC_START = "\u001b[?2026h";
const WAIT_MS = 600;

async function framesWhileWaiting(env: Readonly<Record<string, string | undefined>>): Promise<{ frames: number; text: string }> {
  const output = new FakeOutput();
  const screen = createRichScreen(createTerminal({ input: new FakeInput(), output, env, platform: "darwin" }));
  screen.start();
  screen.setLive({ ...EMPTY_LIVE, status: ui({ en: "waiting for kilo · 0 s", es: "esperando a kilo · 0 s" }), spinning: true });
  await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
  screen.setLive(EMPTY_LIVE);
  screen.stop();
  return { frames: output.text.split(SYNC_START).length - 1, text: output.text };
}

describe("reduced motion in rich mode", () => {
  it("the animated spinner repaints the block many times while nothing changes", async () => {
    const animated = await framesWhileWaiting({});
    expect(animated.frames).toBeGreaterThanOrEqual(5);
    expect(animated.text).toMatch(/[⠀-⣿]/u);
  });

  it("FREEVIBE_REDUCED_MOTION=1 draws the waiting status once, with a still mark", async () => {
    const still = await framesWhileWaiting({ FREEVIBE_REDUCED_MOTION: "1" });
    // One frame to draw the status, one to take it away at the end.
    expect(still.frames).toBeLessThanOrEqual(3);
    expect(still.text).not.toMatch(/[⠀-⣿]/u);
    expect(still.text).toContain("●");
  });
});

describe("freevibe --help: accessibility lines", () => {
  it("explains --plain and names the colour and character switches, in English and Spanish", () => {
    const en = ACCESSIBILITY_HELP.map((line) => line.en).join("\n");
    const es = ACCESSIBILITY_HELP.map((line) => line.es).join("\n");
    expect(en).toContain("--plain: simple text mode, no animations or redrawing (screen readers, old terminals)");
    expect(es).toContain("--plain: modo de texto simple, sin animaciones ni redibujado (lectores de pantalla, terminales antiguas)");
    for (const text of [en, es]) {
      for (const name of ["FREEVIBE_TUI=plain", "FREEVIBE_THEME=", "NO_COLOR=1", "FREEVIBE_ASCII=1", "FREEVIBE_REDUCED_MOTION=1"]) expect(text).toContain(name);
    }
    expect(en).toContain("/theme");
    expect(es).toContain("/tema");
  });
});
