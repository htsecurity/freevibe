/**
 * SEC-02: a key split by a zero-width or other invisible format character is still a key in command output
 * (`!` output, run_command lines and results, /output), as J28 already made it for card fields. What the
 * plain, bare and boundary passes hide is joined by position (src/agent/tools/redact-split.ts); invisible
 * characters outside the hidden stretches stay, newlines and tabs stay, and output with no key hiding in it
 * is untouched. Streamed model text is not covered (its hold-back sends prefixes).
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
  const Z = "\u200B";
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
    expect(clean.startsWith("KEY=")).toBe(true);
    expect(clean).toContain("[redacted]");
  });

  it("text around the keys and invisible characters away from them stay as they were", () => {
    // Glued to "sk" once the character is out, the 14-character ghp_ run matches the GitHub rule (16+), which
    // gives "sk" back to the sk- rule: both are hidden as one stretch.
    const clean = redactOutput(`a${Z}b ghp_A1b2C3d4E5f6G7${Z}${sk} c${Z}d\n`, real);
    expect(clean).toBe(`a${Z}b [redacted] c${Z}d\n`);
  });
});

/**
 * J34 review: an sk- key that is itself split, with only invisible characters between it and the run or
 * word before it. The plain pass sees no 16-character tail; the bare pass glues it to the run (a greedy
 * `gh?_` eats its "sk") or to the word (no left boundary). A run of invisible characters right before
 * `sk-` keeps standing for a boundary in a third pass.
 */
describe("a split sk- key right after a run or a word (J34 review)", () => {
  const Z = "\u200B";
  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34r-")), globalSecrets: [] });
  const akia = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  it.each([
    ["after a ghp_ token", `ghp_A1b2C3d4E5f6G7h8I9j0K1${Z}${["sk", "proj", "Qw12"].join("-")}${Z}Er34Ty56Ui78Op90As12Df34Gh56Jk78`, ["proj-Qw12", "Er34Ty56Ui78", "Df34Gh56Jk78"]],
    ["after an AKIA key", `${akia}${Z}${["sk", "Ab12Cd"].join("-")}${Z}34Ef56Gh78Ij90`, ["Ab12Cd", "34Ef56Gh78Ij90"]],
    ["after a word", `Bearer${Z}${["sk", "Ab12"].join("-")}${Z}Cd34Ef56Gh78Ij90Kl12`, ["Cd34Ef56Gh78Ij90Kl12", "Ab12"]],
  ])("%s", (label, output, hidden) => {
    const clean = redactOutput(`${output}\n`, real).replaceAll(Z, "");
    for (const part of hidden) expect(clean).not.toContain(part);
    if (label === "after a word") expect(clean.startsWith("Bearer")).toBe(true);
  });
});

describe("cost of joining the hidden stretches (J34 review)", () => {
  it("one invisible character and 80,000 secrets stay fast (the join is linear, not quadratic)", () => {
    const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34p-")), globalSecrets: [] });
    const tokens = Array.from({ length: 80_000 }, (_unused, i) => `${i} ghp_${String(i).padStart(8, "0")}A1b2C3d4E5f6`);
    const output = `\u26A0\uFE0F 1 warning\n${tokens.join("\n")}\n`;
    const started = performance.now();
    const clean = redactOutput(output, real);
    const ms = performance.now() - started;
    expect(clean.split("[redacted]").length - 1).toBe(80_000);
    expect(ms).toBeLessThan(5_000);
  }, 120_000);
});

/**
 * J34 review, round 2: the boundary pass covers every key prefix (not only `sk-`), also when the prefix is
 * itself split, and each pass is applied twice as 0.3.0 effectively did (tool, then wire), so a marker
 * stops a greedy run before the next key. A long run of invisible characters stays linear.
 */
describe("keys glued by invisible characters, round 2 (J34 review)", () => {
  const Z = "\u200B";
  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34r2-")), globalSecrets: [] });
  const akia = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const sk20 = "Ab12Cd34Ef56Gh78Ij90";
  it.each([
    ["an sk- prefix split after a ghp_ run", `ghp_A1b2C3d4E5f6G7h8I9j0K1L2${Z}s${Z}k-proj-Qw12Er34Ty56Ui78Op90As12Df34Gh56Jk78`, ["proj-Qw12", "Er34Ty56Ui78", "Gh56Jk78"]],
    ["a split github_pat_ key after a ghp_ run", `ghp_A1b2C3d4E5f6G7h8I9j0K1L2${Z}github_pat_11ABCDEF${Z}G0123456789abcdefghij`, ["_pat_11ABCDEF", "G0123456789abcdefghij"]],
    ["a split xoxb- token after a ghp_ run", `ghp_A1b2C3d4E5f6G7h8I9j0K1L2${Z}xoxb-12345${Z}67890-abcdefABCDEF`, ["67890-abcdef", "xoxb-12345"]],
    ["an sk- key glued to an AKIA key after a split ghp_ key", `token ghp_A1b2C3d4${Z}E5f6G7h8I9j0K1L2M3N4O5P6Q7R8${akia}${["sk", sk20].join("-")} end`, [sk20, "E5f6G7h8I9j0"]],
    ["an sk- prefix split after a word", `Bearer${Z}s${Z}k-${sk20}`, [sk20]],
  ])("%s", (_label, output, hidden) => {
    const clean = redactOutput(`${output}\n`, real).replaceAll(Z, "");
    for (const part of hidden) expect(clean).not.toContain(part);
  });

  it("words around the keys stay visible", () => {
    const clean = redactOutput(`token ghp_A1b2C3d4${Z}E5f6G7h8I9j0K1L2M3N4O5P6Q7R8${akia}${["sk", sk20].join("-")} end\n`, real);
    expect(clean.startsWith("token ")).toBe(true);
    expect(clean.endsWith(" end\n")).toBe(true);
  });

  it("a run of 100,000 invisible characters stays fast", () => {
    const output = `before ${"\u200B".repeat(100_000)} after\n${"\u{E0041}".repeat(20_000)}\n`;
    const started = performance.now();
    expect(redactOutput(output, real)).toBe(output);
    expect(performance.now() - started).toBeLessThan(3_000);
  }, 120_000);
});

/**
 * J34 review, round 3: the redactor is resolved once per text (the command set re-stamps the .env files on
 * every call), and keys glued straight to a gh*_ token keep their own match (the greedy body stops before
 * the next known prefix).
 */
describe("round 3 (J34 review)", () => {
  it("a text with invisible characters resolves the command redaction once, not once per pass", () => {
    let snapshots = 0;
    let direct = 0;
    const counting: Redactor = {
      redact: (text) => text,
      redactCommandOutput: (text) => {
        direct += 1;
        return text.replaceAll(SECRET, "[redacted]");
      },
      commandOutputSnapshot: () => {
        snapshots += 1;
        return (text) => text.replaceAll(SECRET, "[redacted]");
      },
      longestSecret: SECRET.length,
    };
    expect(redactOutput(`a\u200Bb ${split("\u200B")} \u26A0\uFE0F\n`, counting)).toBe("a\u200Bb [redacted] \u26A0\uFE0F\n");
    expect(snapshots).toBe(1);
    expect(direct).toBe(0);
  });

  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34r3-")), globalSecrets: [] });
  const ghp = "ghp_A1b2C3d4E5f6G7h8I9j0K1L2";
  it.each([
    ["an sk- key", `${ghp}${["sk", "proj", "Qw12Er34Ty56Ui78Op90As12Df34Gh56Jk78"].join("-")}`, "Qw12Er34Ty56"],
    ["an sk- key split inside its prefix", `${ghp}s\u200Bk-proj-Qw12Er34Ty56Ui78Op90As12Df34Gh56Jk78`, "Qw12Er34Ty56"],
    ["an xoxb- token", `${ghp}xoxb-1234567890-abcdefGHIJ`, "abcdefGHIJ"],
    ["a github_pat_ token", `${ghp}github_pat_11ABCDEFG0123456789abcdef_XyZ`, "11ABCDEFG0123"],
  ])("a ghp_ token glued straight to %s hides both", (_label, output, tail) => {
    expect(redactOutput(`${output}\n`, real)).not.toContain(tail);
    expect(real.redact(output.replace("\u200B", ""))).not.toContain(tail);
  });
});

/**
 * J34 review, round 4: the pattern rules run to a fixed point with the private-key rule first, and a gh*_ /
 * github_pat_ match gives back a key prefix glued after it (a replacer, not a lookahead inside the body loop,
 * which overflowed the regexp stack sooner than 0.3.0). These hold on the single-pass global redaction too.
 */
describe("pattern rules, round 4 (J34 review)", () => {
  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34r4-")), globalSecrets: [] });
  const ghp36 = "ghp_A1b2C3d4E5f6G7h8I9j0K1L2M3N4O5P6Q7R8";
  const pemBody = "MIIEpAIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun";
  const pem = `-----BEGIN RSA PRIVATE KEY-----\n${pemBody}\n-----END RSA PRIVATE KEY-----\n`;
  it.each([
    ["a GitHub token, a Slack token and a PEM glued", `${ghp36}xoxb-1234567890-abcdefABCDEF${pem}`, [pemBody.slice(10, 40), "abcdefABCDEF"]],
    ["a Slack token glued before a PEM", `xoxb-1234567890-abcdefABCDEF${pem}`, [pemBody.slice(10, 40)]],
    ["an sk- key glued before a PEM", `${["sk", "proj", "Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8Ba7"].join("-")}${pem}`, [pemBody.slice(10, 40)]],
    ["two GitHub tokens glued", `x ${ghp36}ghs_Mm12Nn34Bb56Vv78Cc90Xx12Zz34Aa56Qq78 y`, ["Mm12Nn34Bb56", "Q7R8"]],
    ["a short sk- key glued after a GitHub token", `OPENAI=${ghp36}${["sk", "Ab12Cd34Ef56Gh78Ij90"].join("-")}`, ["Ab12Cd34Ef56"]],
  ])("%s", (_label, text, hidden) => {
    for (const out of [real.redact(text), redactOutput(text, real)]) {
      for (const part of hidden) expect(out).not.toContain(part);
    }
  });

  it("a GitHub token followed by 4.5 MB of letters and digits is redacted, not a regexp stack overflow", () => {
    const run = "Ab3dE5gH7j".repeat(450_000);
    expect(real.redact(`id ghp_${run}\ndone`)).toBe("id [redacted]\ndone");
  });
});

describe("pattern rules, round 5 (J34 review)", () => {
  const real = createSecretSet({ projectRoot: mkdtempSync(join(tmpdir(), "fv-j34r5-")), globalSecrets: [] });
  const ghp36 = "ghp_A1b2C3d4E5f6G7h8I9j0K1L2M3N4O5P6Q7R8";
  const pat = ["github", "pat", "11ABCDEFG0123456789abcdefghij"].join("_");
  const xoxb = ["xoxb", "1234567890", "1234567890123", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-");
  const tail = "Uv8xYz1BcD4fGh7jKl0nOp3rSt6vWx9z";
  const skProj = ["sk", "proj", `Ab3dEf6hIj9lMn2pQr5t_${tail}`].join("-");

  it.each([
    ["a GitHub token", ghp36],
    ["a fine-grained token", pat],
  ])("%s glued to an xoxb- token glued to an sk- key with '_' hides the key's tail", (_name, token) => {
    const text = `export TOKENS=${token}${xoxb}${skProj}\n`;
    for (const out of [real.redact(text), redactOutput(text, real)]) {
      expect(out).not.toContain(tail.slice(0, 8));
      expect(out).not.toContain("AbCdEfGh");
    }
  });

  it("a long run of invisible characters inside a key prefix is not a regexp stack overflow", () => {
    const text = `build log\n\u200Bs${"\u200B".repeat(4_500_000)}k-\ndone\n`;
    const out = redactOutput(text, real);
    expect(out.startsWith("build log\n")).toBe(true);
    expect(out.endsWith("done\n")).toBe(true);
  });
});
