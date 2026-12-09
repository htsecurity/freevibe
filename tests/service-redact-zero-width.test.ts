/**
 * SEC-02: a key split by a zero-width or other invisible format character is still a key in command output
 * (`!` output, run_command lines and results, /output), as J28 already made it for card fields: the output
 * leaves redacted, with the invisible characters taken out. Newlines and tabs stay, and output with no key
 * hiding in it is untouched. Streamed model text is not covered (its hold-back sends prefixes).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSecretSet } from "../src/agent/fs/secret-set.js";
import { redactOutput } from "../src/agent/service/event-redact.js";
import type { Redactor } from "../src/agent/types.js";

const SECRET = "gsk_FAKEKEYsecretvalue1234567890ABCDEFGH";
const redactor: Redactor = {
  redact: (text) => text.replaceAll(SECRET, "[redacted]"),
  redactCommandOutput: (text) => text.replaceAll(SECRET, "[redacted]"),
  longestSecret: SECRET.length,
};
const split = (joiner: string): string => `${SECRET.slice(0, 11)}${joiner}${SECRET.slice(11)}`;

describe("a key split by an invisible character (SEC-02)", () => {
  it.each([["U+200B", "\u200B"], ["U+200D", "\u200D"], ["U+2060", "\u2060"], ["U+FEFF", "\uFEFF"], ["U+00AD", "\u00AD"]])("%s in command output", (_label, joiner) => {
    const output = `line one\nKEY=${split(joiner)}\n\tdone\n`;
    expect(redactOutput(output, redactor)).toBe("line one\nKEY=[redacted]\n\tdone\n");
  });

  it("output with invisible characters but no key keeps them", () => {
    expect(redactOutput("a\u200Bb\nc", redactor)).toBe("a\u200Bb\nc");
  });
});

/**
 * SEC-02-REG: taking the invisible characters out can glue a short `sk-` key to the word before it, where
 * the pattern no longer sees its left boundary. A key the plain output redaction caught stays caught.
 */
describe("a key the plain redaction catches is kept when another key is split (SEC-02-REG)", () => {
  const Z = "\u200B";
  const shortKey = ["sk", "Ab12Cd34Ef56Gh78Ij90"].join("-");
  const ghpTail = "A1b2C3d4E5f6G7h8I9j0K1";
  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-sec02reg-")), globalSecrets: [] });

  it.each([
    ["a plain ghp_ key after it", `token${Z}${shortKey} and ghp_${ghpTail}`],
    ["a split ghp_ key after it", `token${Z}${shortKey} and ghp_${ghpTail.slice(0, 8)}${Z}${ghpTail.slice(8)}`],
  ])("short sk- key after a zero-width character glued to a word, %s", (_label, output) => {
    const clean = redactOutput(output, real);
    expect(clean).not.toContain(shortKey.slice(3));
    expect(clean.replaceAll(Z, "")).not.toContain(ghpTail.slice(0, 12));
  });

  // A key split late: the plain pass already matches the part before the invisible character, so the whole
  // key must still leave hidden, its tail too (as SEC-02 hid it).
  const longGhp = `ghp_${"Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8"}`;
  const longSk = ["sk", "proj", "Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8Ba7"].join("-");
  const literal = `ghp_${"LiTeRaL0123456789abcdefghijKLMNOPQRST"}`;
  const withLiteral = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-sec02reg-")), globalSecrets: [literal] });
  const splitAt = (key: string, at: number): string => `${key.slice(0, at)}${Z}${key.slice(at)}`;
  const tailRuns = (key: string, from: number): readonly string[] => Array.from({ length: key.length - from - 7 }, (_unused, i) => key.slice(from + i, from + i + 8));

  it.each([
    ["a ghp_ key with a 36-character tail split after 30", real, longGhp, 34],
    ["a long sk- key split after 25 tail characters", real, longSk, 3 + 25],
    ["a known literal that also matches a pattern, split late", withLiteral, literal, 34],
    ["a short sk- key glued to a word, and a ghp_ key split late", real, longGhp, 34],
  ])("%s", (label, redactor, key, at) => {
    const prefix = label.includes("glued") ? `token${Z}${shortKey} and ` : "KEY=";
    const clean = redactOutput(`${prefix}${splitAt(key, at)}\n`, redactor).replaceAll(Z, "");
    for (const run of tailRuns(key, Math.max(4, at - 8))) expect(clean).not.toContain(run);
    expect(clean).not.toContain(key.slice(at));
    expect(clean).not.toContain(shortKey.slice(3));
  });

  it("output that already shows the marker still hides a short glued key and a split one", () => {
    const clean = redactOutput(`was [redacted] then token${Z}${shortKey} and ${splitAt(longGhp, 34)}`, real).replaceAll(Z, "");
    expect(clean).not.toContain(shortKey.slice(3));
    expect(clean).not.toContain(longGhp.slice(28));
  });
});

/**
 * J34 / SEC-02-REG round 2: once the invisible character is taken out, a greedy pattern in front (`gh?_`,
 * `github_pat_`, `xox?-`) eats the start of the next key the plain pass hid, so re-finding that key by its
 * text fails. What either pass hid is joined by position in the original output, never by string.
 */
describe("a run glued by the bare pass to a key the plain pass hid (J34)", () => {
  const Z = "​";
  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34-")), globalSecrets: [] });
  const sk = ["sk", "Ab12Cd34Ef56Gh78Ij90"].join("-");
  const skProj = ["sk", "proj", "Qw12Er34Ty56Ui78Op90As12Df34Gh56Jk78"].join("-");
  const skUnderscore = ["sk", "abc_Qw12Er34Ty56Ui78Op90"].join("-");

  it.each([
    ["a short ghp_ run before an sk- key", `ghp_A1b2C3d4E5f6G7${Z}${sk}`, sk.slice(3)],
    ["a real ghp_ token before a long sk-proj key", `ghp_A1b2C3d4E5f6G7h8I9j0K1${Z}${skProj}`, skProj.slice(8)],
    ["a github_pat_ run before an sk- key", `github_pat_A1b2C3d4E5f6G7${Z}${sk}`, sk.slice(3)],
    ["an xoxb- run before an sk- key with an underscore", `xoxb-12345678${Z}${skUnderscore}`, skUnderscore.slice(7)],
  ])("%s", (_label, output, tail) => {
    const clean = redactOutput(`KEY=${output}\n`, real).replaceAll(Z, "");
    expect(clean).not.toContain(tail);
    expect(clean).not.toContain(tail.slice(0, 12));
    expect(clean).not.toContain(tail.slice(-12));
    expect(clean.startsWith("KEY=[redacted]")).toBe(true);
  });

  it("text around the keys and invisible characters away from them stay as they were", () => {
    const clean = redactOutput(`a${Z}b ghp_A1b2C3d4E5f6G7${Z}${sk} c${Z}d\n`, real);
    expect(clean).toBe(`a${Z}b [redacted] c${Z}d\n`);
  });
});
