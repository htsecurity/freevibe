/**
 * F3 (web spec §1.3, §5.4 rule 6): the prompt-guard constants live once, in the pure
 * src/agent/service/prompt-guard.ts, and the TUI imports them from there (the web's /meta sends them).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PERMISSION_KEY_GUARD_MS, TYPING_KEY_GUARD_MS, TYPING_PAUSE_MS } from "../src/agent/service/prompt-guard.js";

const source = (file: string): string => readFileSync(path.join(import.meta.dirname, "..", file), "utf8");

describe("prompt-guard constants (F3)", () => {
  it("keeps the TUI's values", () => {
    expect(PERMISSION_KEY_GUARD_MS).toBe(250);
    expect(TYPING_PAUSE_MS).toBe(1_500);
    expect(TYPING_KEY_GUARD_MS).toBe(1_000);
  });

  it("is the only definition: the rich screen imports them instead of keeping its own", () => {
    const rich = source("src/tui/rich-screen.ts");
    expect(rich).not.toMatch(/const\s+TYPING_(PAUSE|KEY_GUARD)_MS\s*=/u);
    expect(rich).toMatch(/from "\.\.\/agent\/service\/prompt-guard\.js"/u);
  });
});
