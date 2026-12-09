/**
 * S2-R1-04: TextHoldBack redacts a bounded window, not the whole step on every pass, so a long answer
 * costs linear work. The work is counted (characters handed to the redactor), not timed, so the guard
 * does not flake under load. The output must stay exactly the redaction of the whole step.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSecretSet } from "../src/agent/fs/secret-set.js";
import { redactText } from "../src/agent/service/event-redact.js";
import { createTextHoldBack } from "../src/agent/service/text-hold-back.js";
import type { Redactor } from "../src/agent/types.js";
import { randomInt, seededRandom } from "./helpers/seeded-random.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const LITERAL = "QWERTYUIOPASDFGHJKLZXCVB12345678";
const PATTERN = "sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab";

let project: TempProject;
beforeAll(async () => { project = await createTempProject(); });
afterAll(async () => { await project.cleanup(); });

/** The real redactor, counting the characters it is asked to redact. */
function counting(): { readonly redactor: Pick<Redactor, "redact" | "longestSecret">; readonly work: () => number } {
  const base = createSecretSet({ projectRoot: project.root, globalSecrets: [LITERAL] });
  let work = 0;
  return {
    redactor: { redact: (text) => { work += text.length; return base.redact(text); }, longestSecret: base.longestSecret },
    work: () => work,
  };
}

function stream(text: string, delta: number, redactor: Pick<Redactor, "redact" | "longestSecret">): string {
  const holdBack = createTextHoldBack(redactor);
  let out = "";
  for (let at = 0; at < text.length; at += delta) out += holdBack.push(text.slice(at, at + delta));
  return out + holdBack.flush();
}

const repeatTo = (unit: string, total: number): string => unit.repeat(Math.ceil(total / unit.length)).slice(0, total);

describe("TextHoldBack work is linear in the step (S2-R1-04)", () => {
  it.each([
    ["lines of code", "const value = computeSomething(alpha, beta, gamma); // a typical line of code\n"],
    ["one long line with spaces", "word another word and more words "],
    ["no whitespace at all", "abcdefghij0123456789ABCDEFGHIJ-_.,;:"],
  ])("%s: 400k characters in 16-character deltas", (_name, unit) => {
    const text = repeatTo(unit, 400_000);
    const { redactor, work } = counting();
    const out = stream(text, 16, redactor);
    expect(out).toBe(text);
    // The whole-step design redacted ~1.25 G characters here; a bounded window needs a small multiple of the text.
    expect(work()).toBeLessThan(text.length * 40);
  });

  it("stays the redaction of the whole step, secrets and escapes included (differential)", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const random = seededRandom(seed);
      const pieces = ["hola ", "mundo\n", "x=1; ", LITERAL, PATTERN, "\x1b[31m", "\x1b]0;t\x07", "\r\n", "🦫", "  ", "ghp_ABCDEFGHIJKLMNOPQRSTUV12"];
      let text = "";
      while (text.length < 20_000) text += pieces[randomInt(random, 0, pieces.length - 1)] ?? "";
      const { redactor } = counting();
      const expected = redactText(text, redactor);
      expect(stream(text, randomInt(random, 1, 40), redactor), `seed ${seed}`).toBe(expected);
    }
  });

  it("an open private-key block is never cut (released only when the step ends, redacted)", () => {
    const key = `-----BEGIN RSA PRIVATE KEY-----\n${repeatTo("MIIEowIBAAKCAQEA0123456789abcdef\n", 30_000)}-----END RSA PRIVATE KEY-----\n`;
    const text = `${repeatTo("intro line\n", 10_000)}${key}${repeatTo("after\n", 10_000)}`;
    const { redactor } = counting();
    const out = stream(text, 32, redactor);
    expect(out).toBe(redactText(text, redactor));
    expect(out).not.toContain("MIIEowIBAAKCAQEA");
  });
});

describe("TextHoldBack backs off when nothing can be released or cut (S2-R1-04)", () => {
  it.each([
    ["an unterminated private-key block", `-----BEGIN PRIVATE KEY-----\n${repeatTo("ordinary line of text\n", 400_000)}`],
    ["one long token that starts as a pattern secret", `ghp_${repeatTo("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij0123456789", 400_000)}`],
  ])("%s: 400k characters stay linear and fully redacted", (_name, text) => {
    const { redactor, work } = counting();
    const out = stream(text, 16, redactor);
    expect(out).toBe(redactText(text, redactor));
    expect(work()).toBeLessThan(text.length * 40);
  });
});

/**
 * S2-R2-03 (PENDIENTE "S2, ~15:05"): the window is only cut just after a character no secret pattern can
 * continue through (outside [A-Za-z0-9_-] and the escape characters an `sk-` left boundary is written
 * with). A cut inside a long key-character run dropped the `sk-` of a glued key, so its key-like tail,
 * which arrives later, went out in clear.
 */
describe("TextHoldBack never cuts inside a key-character run (S2-R2-03)", () => {
  const KEY_TAIL = "Zq7Xk2Lm9Pw4Rt8Yv3Nb6Hc1";

  it.each([5_000, 9_000, 20_000])("a glued sk- key with a %i-character run before its key-like part stays redacted", (runLength) => {
    const text = `${"word ".repeat(1_000)}task_sk-${"a".repeat(runLength)}${KEY_TAIL} end`;
    const { redactor } = counting();
    expect(stream(text, 16, redactor)).not.toContain(KEY_TAIL);
  });

  it.each([
    ["an OSC title", "\x1b]0;t\x07"],
    ["a lone BEL", "\x07"],
    ["a CSI key code", "\x1b[1~"],
  ])("a run joined across %s (stripped before redaction) is never cut there", (_name, separator) => {
    const text = `${"word ".repeat(1_000)}task_sk-${"a".repeat(3_000)}${separator}${"a".repeat(3_000)}${KEY_TAIL} end`;
    const { redactor } = counting();
    expect(redactText(text, redactor)).not.toContain(KEY_TAIL);
    expect(stream(text, 16, redactor)).not.toContain(KEY_TAIL);
  });

  it("random prose, left boundaries, long key-character runs and random splits never put the key on the wire (property)", () => {
    const lefts = ["task_sk-", "x_sk-", "\\e[0msk-", "\\u001b[31msk-", "%41sk-", "%2541sk-", " sk-", "=3Dsk-"] as const;
    const runChars = ["a", "-", "_", "ab-", "a1"] as const;
    for (let seed = 1; seed <= 80; seed += 1) {
      const random = seededRandom(seed);
      const words = ["hola ", "mundo. ", "x=1; ", "a,b ", "\n", "(ok) ", "path/to/file "];
      let prose = "";
      const proseLength = randomInt(random, 0, 6_000);
      while (prose.length < proseLength) prose += words[randomInt(random, 0, words.length - 1)] ?? "";
      const left = lefts[randomInt(random, 0, lefts.length - 1)] ?? "sk-";
      const unit = runChars[randomInt(random, 0, runChars.length - 1)] ?? "a";
      const joiners = ["", "\x07", "\x1b[0m", "\x1b]0;t\x07", "\x1b[1~"];
      const half = repeatTo(unit, randomInt(random, 0, 6_000));
      const run = `${half}${joiners[randomInt(random, 0, joiners.length - 1)] ?? ""}${repeatTo(unit, randomInt(random, 0, 6_000))}`;
      const text = `${prose}${left}${run}${KEY_TAIL} end`;
      const { redactor } = counting();
      expect(redactText(text, redactor), `seed ${seed}`).not.toContain(KEY_TAIL);
      expect(stream(text, randomInt(random, 1, 64), redactor), `seed ${seed}`).not.toContain(KEY_TAIL);
    }
  });
});
