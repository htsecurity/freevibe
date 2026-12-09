/**
 * TextHoldBack's allow-listed cut (S2-R3-05 and the plugin finding, PENDIENTE "S2 automated security
 * finding"): the window is cut only right after a `\n`, only where stripTerminalChunk over the head ends
 * in its start state (no open escape, CR or surrogate), and never while a `-----BEGIN` header or block is
 * open in the head. Releasing also stops before an unfinished key-character run or BEGIN header, so a
 * later delta can never change text that already left. The property: for random delta splits, after
 * every push the text sent so far is a prefix of redactText(whole step), and the step ends exactly on it.
 */
import { describe, expect, it } from "vitest";
import { redactWith } from "../src/agent/fs/secret-set.js";
import { redactText } from "../src/agent/service/event-redact.js";
import { createTextHoldBack } from "../src/agent/service/text-hold-back.js";
import type { Redactor } from "../src/agent/types.js";
import { pick, randomInt, seededRandom } from "./helpers/seeded-random.js";

/** 160 seeds of up to 24,000 characters each: about 10 s alone, more on a loaded machine. */
const PROPERTY_TIMEOUT_MS = 90_000;
const LITERALS = ["Pa ss.wo/rd+=:x 9876 zz", "QWERTYUIOPASDFGHJKLZXCVB12345678", "tok;en?%25^[mid-99xy"];

function redactorFor(literals: readonly string[]): Pick<Redactor, "redact" | "longestSecret"> {
  return { redact: (text) => redactWith(text, literals), longestSecret: Math.max(100, ...literals.map((literal) => literal.length)) };
}

interface Streamed {
  readonly out: string;
  /** The first push after which the text sent so far was not a prefix of the whole redaction. */
  readonly badPrefixAt?: number;
}

function streamChecked(text: string, deltas: readonly number[], redactor: Pick<Redactor, "redact" | "longestSecret">): Streamed {
  const whole = redactText(text, redactor);
  const holdBack = createTextHoldBack(redactor);
  let out = "";
  let at = 0;
  let push = 0;
  let badPrefixAt: number | undefined;
  while (at < text.length) {
    const size = deltas[push % deltas.length] ?? 1;
    out += holdBack.push(text.slice(at, at + size));
    at += size;
    push += 1;
    if (badPrefixAt === undefined && !whole.startsWith(out)) badPrefixAt = push;
  }
  out += holdBack.flush();
  return badPrefixAt === undefined ? { out } : { out, badPrefixAt };
}

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ESCAPES = [
  "\x1b[31m", "\x1b[0m", "\x1b]0;t\x07", "\x1b]0;a b c", "\x1bP q\x1b\\", "\x07", "\x1b\\", "\x9c", "\x1b[ ", "\x1b]8;;http://x y\x1b\\",
  "\r\n", "\r", "%25", "^[[", "\\u001b[0m", "\x18", "\x1b", "\x1b[?25l", "​",
] as const;
const PROSE = ["the quick brown fox ", "jumps over\n", "lazy dog. ", "función ñandú ", "emoji 🦫🎉 ", "line\r\n", "\t", "x = 1;\n", "a; b? c% d^ e[ f\\ "] as const;

function alnum(random: () => number, length: number): string {
  return Array.from({ length }, () => ALNUM[randomInt(random, 0, ALNUM.length - 1)] ?? "a").join("");
}

/** Escapes sprinkled between the characters of `text` (stripped before redaction, so they join runs). */
function withEscapes(random: () => number, text: string): string {
  return [...text].map((char) => (random() < 0.15 ? `${char}${pick(random, ESCAPES)}` : char)).join("");
}

function piece(random: () => number, keys: string[]): string {
  const plant = (): string => {
    const key = `${alnum(random, 8)}7Qz${alnum(random, randomInt(random, 14, 40))}`;
    keys.push(key);
    return key;
  };
  const roll = random();
  if (roll < 0.3) return pick(random, PROSE).repeat(randomInt(random, 1, 40));
  if (roll < 0.36) return pick(random, ["", "\n"]) + withEscapes(random, pick(random, ["Pa ss.wo/rd+=:x 9876 zz", "QWERTYUIOPASDFGHJKLZXCVB12345678", "tok;en?%25^[mid-99xy"]));
  if (roll < 0.46) return `${pick(random, [" ", "\n", ".", "(", "\x1b[0m", "\\e[1m", "%41", "%2541", "\\n", "^[[0m"])}sk-${plant()}${pick(random, [" ", ".", "\n", ""])}`;
  if (roll < 0.52) return `${pick(random, [" ", "\n"])}${withEscapes(random, `sk-${plant()}`)} `;
  if (roll < 0.56) return ` ghp_${plant()} `;
  if (roll < 0.6) return `task_sk-${"a".repeat(randomInt(random, 10, 3_000))}${plant()} `;
  if (roll < 0.64) return alnum(random, randomInt(random, 300, 2_500));
  if (roll < 0.7) return `${pick(random, ESCAPES)}${pick(random, PROSE)}${pick(random, ESCAPES)}`;
  if (roll < 0.76) {
    const header = `-----BEGIN ${"RSA ".repeat(randomInt(random, 0, 900))}PRIVATE KEY-----`;
    keys.push("BODYMARKER");
    return `\n${header}\nMIIEvQIBADANBgkq${alnum(random, 40)}BODYMARKER\n${"abc ".repeat(randomInt(random, 0, 40))}\n-----END RSA PRIVATE KEY-----\n`;
  }
  if (roll < 0.8) return `\n-----BEGIN ${pick(random, ["CERTIFICATE-----\n", "RSA RSA ", "PRIV", "X\n"])}`;
  return pick(random, PROSE);
}

describe("S2-R3-05: a long unfinished BEGIN header is never cut or released half", () => {
  const redactor = redactorFor([]);
  const BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7BODYMARKER";

  it.each([100, 1_000, 4_000, 7_000])("with %i characters of prose before it", (prose) => {
    for (const middle of [0, 50, 200, 1_000, 3_000, 6_000, 10_000]) {
      for (const step of [1, 7, 16, 64, 300]) {
        const header = `-----BEGIN ${"RSA ".repeat(Math.ceil(middle / 4)).slice(0, middle)}PRIVATE KEY-----\n`;
        const text = `${"word ".repeat(prose / 5)}${header}${BODY}\n${"abc ".repeat(30)}\n-----END RSA PRIVATE KEY-----\nafter text ${"z ".repeat(100)}`;
        const streamed = streamChecked(text, [step], redactor);
        expect(streamed.out, `middle ${middle} step ${step}`).toBe(redactText(text, redactor));
        expect(streamed.out).not.toContain("BODYMARKER");
        expect(streamed.badPrefixAt, `middle ${middle} step ${step}`).toBeUndefined();
      }
    }
  });
});

describe("TextHoldBack property: what left is always a prefix of the whole step's redaction", () => {
  it("random text with keys, sk- boundaries, escapes, %25, ^[, CRLF and PEM headers, split at random", () => {
    const redactor = redactorFor(LITERALS);
    for (let seed = 1; seed <= 160; seed += 1) {
      const random = seededRandom(seed);
      const keys: string[] = [];
      let text = "";
      const target = randomInt(random, 2_000, 24_000);
      while (text.length < target) text += piece(random, keys);
      const deltas = Array.from({ length: 17 }, () => randomInt(random, 1, pick(random, [3, 40, 300])));
      const whole = redactText(text, redactor);
      const streamed = streamChecked(text, deltas, redactor);
      expect(streamed.badPrefixAt, `seed ${seed}`).toBeUndefined();
      expect(streamed.out, `seed ${seed}`).toBe(whole);
      for (const key of keys) if (!whole.includes(key)) expect(streamed.out.includes(key), `seed ${seed} key ${key}`).toBe(false);
    }
  }, PROPERTY_TIMEOUT_MS);
});
