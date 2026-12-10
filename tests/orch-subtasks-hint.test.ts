/**
 * v0.4 orch a5#11: the English /subtasks output told the user to type the Spanish command (/subtareas).
 * Each language names its own command; both exist (slash aliases).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("/subtasks hint", () => {
  const source = readFileSync(new URL("../src/app/commands/index.ts", import.meta.url), "utf8");
  const line = source.split("\n").find((row) => row.includes("Change worker model in /roles")) ?? "";

  it("names /subtasks in English and /subtareas in Spanish", () => {
    expect(line).toContain('en: "Change worker model in /roles or toggle with /subtasks on|off."');
    expect(line).toContain("con /subtareas on|off.");
  });
});
