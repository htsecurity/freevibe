/**
 * The T4 fuzz corpus (spec §11 T4, §12.1): hostile and benign fragments, a seeded PRNG, string and
 * chunk generators, and an independent checker for code points that must never reach a terminal.
 * Owned by S1. It imports nothing from src/ and registers no suites, so any test (S24's jobs CLI
 * included) can push the same corpus through its own output fields.
 */

export const ESC = "\u001b";
export const BEL = "\u0007";
export const ST = `${ESC}\\`;
export const FUZZ_SEED = 0x5eed_f00d;

/** Emoji, flags, keycaps, combining marks, CJK, RTL letters: all must survive stripTerminal unchanged. */
export const BENIGN = [
  "hola",
  "añade tests",
  "ñandú",
  "e\u0301",
  "a\u0308\u0323",
  "日本語のテキスト",
  "中文",
  "한국어",
  "مرحبا",
  "שלום",
  "👨\u200d👩\u200d👧\u200d👦",
  "🇪🇸",
  "1\ufe0f\u20e3",
  "✓ ✗ ! › ● ○ ↪ │ ─",
  "क\u094d\u200dष",
  "می\u200cخواهم",
  "🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
  "\u{1f600}",
  "{ \"a\": [1, 2] }",
  "~/proyectos/panaderia",
  " ",
  "\n",
  "\t",
] as const;

/** Hostile fragments, biased so the fuzz loop hits sequence starts, ends and their splits often. */
export const HOSTILE = [
  ESC,
  `${ESC}[`,
  `${ESC}]`,
  `${ESC}P`,
  `${ESC}X`,
  `${ESC}^`,
  `${ESC}_`,
  `${ESC}(`,
  `${ESC}#`,
  `${ESC}c`,
  `${ESC}[2J`,
  `${ESC}[31;1m`,
  `${ESC}[?2026h`,
  `${ESC}[?1049h`,
  `${ESC}]52;c;ZXZpbA==${BEL}`,
  `${ESC}]8;;https://evil.example${ST}`,
  `${ESC}]0;pwned${BEL}`,
  `${ESC}P+q544e${ST}`,
  "\u009b",
  "\u009b6n",
  "\u009d",
  "\u009d0;title\u009c",
  "\u0090",
  "\u0098",
  "\u009e",
  "\u009f",
  "\u009c",
  "\u0085",
  "\u008d",
  BEL,
  ST,
  "\\",
  "\r",
  "\r\n",
  "\u0000",
  "\u0008",
  "\u000b",
  "\u000c",
  "\u0018",
  "\u001a",
  "\u007f",
  "\u202a",
  "\u202b",
  "\u202c",
  "\u202d",
  "\u202e",
  "\u2066",
  "\u2067",
  "\u2068",
  "\u2069",
  "\u200e",
  "\u200f",
  "\u061c",
  "\ud800",
  "\udfff",
  "\ud83d",
  "\ude00",
  "[",
  "]",
  ";",
  "?",
  "0",
  "9",
  "m",
  "J",
  "H",
  "P",
] as const;

const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
/** Zero-width characters revealInvisible must never leave in its output. */
export const ZERO_WIDTH: ReadonlySet<number> = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
/** What multi-line output (stripTerminal) may keep: newline and tab. */
export const MULTI_LINE: ReadonlySet<number> = new Set([0x0a, 0x09]);
/** One-line output (safeLabel, revealInvisible) may keep no control at all. */
export const NONE: ReadonlySet<number> = new Set<number>();

/** Independent of src: the code points that must never reach the terminal, as `U+XXXX`. */
export function forbidden(text: string, allowed: ReadonlySet<number>): string[] {
  const found: string[] = [];
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;
    if (allowed.has(cp)) continue;
    const control = cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
    const surrogate = cp >= 0xd800 && cp <= 0xdfff;
    if (control || surrogate || BIDI.has(cp)) found.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
  }
  return found;
}

/** mulberry32: small, seeded, deterministic. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function pick<T>(random: () => number, list: readonly T[]): T {
  const item = list[Math.floor(random() * list.length)];
  if (item === undefined) throw new Error("empty list");
  return item;
}

function randomCodePoint(random: () => number): string {
  return String.fromCodePoint(Math.floor(random() * 0x110000));
}

/** 1–40 parts: mostly hostile fragments, some benign text, some random code points. */
export function hostileString(random: () => number): string {
  const parts = Array.from({ length: 1 + Math.floor(random() * 40) }, () => {
    const roll = random();
    if (roll < 0.55) return pick(random, HOSTILE);
    if (roll < 0.85) return pick(random, BENIGN);
    return randomCodePoint(random);
  });
  return parts.join("");
}

/** 1–20 benign fragments. */
export function benignString(random: () => number): string {
  return Array.from({ length: 1 + Math.floor(random() * 20) }, () => pick(random, BENIGN)).join("");
}

/** Cuts at random UTF-16 offsets, so surrogate pairs and sequences are split too. */
export function randomChunks(random: () => number, text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(text.length, start + 1 + Math.floor(random() * 6));
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}
