/**
 * The web's card text spells invisible characters as `⟨U+…⟩` exactly as the TUI's revealInvisible does
 * (web spec P45, P46, §7.4): a command, path, URL or the model's words hide nothing; a diff row keeps its
 * tabs (code indentation, as prompt-rules' lineHides ignores them) and spells everything else.
 */
import { describe, expect, it } from "vitest";
import { hasInvisible, revealInvisible } from "../src/lib/sanitize.js";
import { revealDiffText, revealText } from "../web/project/reveal.js";

const SAMPLES = ["npm test", "rm -rf /‮txt.exe", "hola​mundo", "a\nb\tc", "\u{E0041}\u{E0042}", "x­y", "﻿bom", " sep", "ok"];

describe("revealing invisible characters in cards", () => {
  it("matches the TUI's revealInvisible on every sample", () => {
    for (const sample of SAMPLES) expect(revealText(sample)).toBe(String(revealInvisible(sample)));
  });

  it("keeps a diff row's tabs and spells the rest", () => {
    expect(revealDiffText("\tif (x)​ {")).toBe("\tif (x)⟨U+200B⟩ {");
    for (const sample of SAMPLES) expect(hasInvisible(revealDiffText(sample).replaceAll("\t", ""))).toBe(false);
  });
});
