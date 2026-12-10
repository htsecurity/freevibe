import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseThemeArg } from "../src/app/commands/theme.js";
import { isThemeChoice } from "../src/tui/theme.js";

const read = (name: string): Promise<string> => readFile(join(import.meta.dirname, "..", "docs", name), "utf8");

/** Everything the accessibility guide tells a user to type has to exist. */
describe("docs/accessibility.md and docs/accesibilidad.md", () => {
  const SWITCHES = ["--plain", "FREEVIBE_TUI=plain", "FREEVIBE_THEME=light", "NO_COLOR=1", "FREEVIBE_ASCII=1", "FREEVIBE_REDUCED_MOTION=1", 'freevibe -p "'];

  it("name every switch, in both languages", async () => {
    for (const name of ["accessibility.md", "accesibilidad.md"]) {
      const text = await read(name);
      for (const word of SWITCHES) expect(text, `${name}: ${word}`).toContain(word);
    }
  });

  it("only show /theme and /tema names the command understands", async () => {
    const en = await read("accessibility.md");
    const es = await read("accesibilidad.md");
    const names = [...en.matchAll(/`\/theme ([a-z-]+)`/gu), ...es.matchAll(/`\/tema ([a-z-]+)`/gu)].map((match) => match[1] ?? "");
    expect(names.length).toBeGreaterThanOrEqual(8);
    for (const name of names) expect(parseThemeArg(name), name).toBeDefined();
  });

  it("only show FREEVIBE_THEME values the variable accepts", async () => {
    const text = await read("accessibility.md");
    const values = /`FREEVIBE_THEME=light` \(or ([^)]*)\)/u.exec(text)?.[1]?.replaceAll("`", "").split(/,\s*/u) ?? [];
    expect(values).toEqual(["dark", "high-contrast", "none", "auto"]);
    for (const value of values) expect(isThemeChoice(value)).toBe(true);
  });
});
