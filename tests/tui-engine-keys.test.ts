import { describe, expect, it } from "vitest";
import { MAX_PASTE, createKeyDecoder, type KeyEvent } from "../src/tui/keys.js";
import { FUZZ_SEED, NONE, forbidden, hostileString, prng } from "./helpers/terminal-fuzz.js";

const key = (name: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}): KeyEvent => ({
  type: "key",
  name,
  ctrl: mods.ctrl ?? false,
  alt: mods.alt ?? false,
  shift: mods.shift ?? false,
});
const text = (value: string): KeyEvent => ({ type: "text", text: value });
const paste = (value: string): KeyEvent => ({ type: "paste", text: value });

function decode(...chunks: readonly (string | Uint8Array)[]): KeyEvent[] {
  const decoder = createKeyDecoder();
  return chunks.flatMap((chunk) => decoder.push(chunk));
}

/** The §12.3 decoder table plus the keys §7.8 binds. */
const TABLE: readonly (readonly [string, string, readonly KeyEvent[]])[] = [
  ["Enter", "\r", [key("enter")]],
  ["Ctrl+J (LF)", "\n", [key("j", { ctrl: true })]],
  ["Alt+Enter", "\x1b\r", [key("enter", { alt: true })]],
  ["kitty CSI-u Shift+Enter", "\x1b[13;2u", [key("enter", { shift: true })]],
  ["Shift+Tab", "\x1b[Z", [key("tab", { shift: true })]],
  ["lone Esc", "\x1b", [key("escape")]],
  ["Esc then Ctrl+C in one chunk", "\x1b\x03", [key("escape"), key("c", { ctrl: true })]],
  ["Tab", "\t", [key("tab")]],
  ["Backspace (DEL)", "\x7f", [key("backspace")]],
  ["Backspace (BS)", "\b", [key("backspace")]],
  ["Alt+Backspace", "\x1b\x7f", [key("backspace", { alt: true })]],
  ["Ctrl+A", "\x01", [key("a", { ctrl: true })]],
  ["Ctrl+C", "\x03", [key("c", { ctrl: true })]],
  ["Ctrl+D", "\x04", [key("d", { ctrl: true })]],
  ["Ctrl+L", "\x0c", [key("l", { ctrl: true })]],
  ["Ctrl+W", "\x17", [key("w", { ctrl: true })]],
  ["up", "\x1b[A", [key("up")]],
  ["down", "\x1b[B", [key("down")]],
  ["right", "\x1b[C", [key("right")]],
  ["left", "\x1b[D", [key("left")]],
  ["SS3 up", "\x1bOA", [key("up")]],
  ["SS3 home", "\x1bOH", [key("home")]],
  ["home CSI H", "\x1b[H", [key("home")]],
  ["end CSI F", "\x1b[F", [key("end")]],
  ["home 1~", "\x1b[1~", [key("home")]],
  ["end 4~", "\x1b[4~", [key("end")]],
  ["delete 3~", "\x1b[3~", [key("delete")]],
  ["page up", "\x1b[5~", [key("pageup")]],
  ["Alt+left (xterm)", "\x1b[1;3D", [key("left", { alt: true })]],
  ["Ctrl+right", "\x1b[1;5C", [key("right", { ctrl: true })]],
  ["Alt+left (ESC ESC)", "\x1b\x1b[D", [key("left", { alt: true })]],
  ["Alt+b", "\x1bb", [key("b", { alt: true })]],
  ["Alt+f", "\x1bf", [key("f", { alt: true })]],
  ["Alt+Shift+B", "\x1bB", [key("b", { alt: true, shift: true })]],
  ["kitty CSI-u Shift+a types A", "\x1b[97;2u", [text("A")]],
  ["kitty CSI-u Ctrl+Shift+a", "\x1b[97;6u", [key("a", { ctrl: true, shift: true })]],
  ["Linux console / Windows F1", "\x1b[[A", [key("f1")]],
  ["Linux console / Windows F5", "\x1b[[E", [key("f5")]],
  ["console sequence with an unknown letter is dropped", "\x1b[[Zx", [text("x")]],
  ["plain text run", "hola", [text("hola")]],
  ["accents", "añade ñandú", [text("añade ñandú")]],
  ["text then Enter", "ok\r", [text("ok"), key("enter")]],
  ["paste with newlines", "\x1b[200~uno\rdos\r\ntres\n\x1b[201~", [paste("uno\ndos\ntres\n")]],
  ["paste holding escapes stays text", "\x1b[200~a\x1b[31mb\x1b[201~", [paste("a\x1b[31mb")]],
  ["focus events ignored", "\x1b[I\x1b[O", []],
  ["SGR mouse ignored", "\x1b[<0;10;5M", []],
];

describe("key decoder table (§12.3)", () => {
  it.each(TABLE)("%s", (_name, input, expected) => {
    expect(decode(input)).toEqual(expected);
  });

  it("decodes UTF-8 split across chunks", () => {
    const bytes = Buffer.from("ñ日😀", "utf8");
    const chunks = [...bytes].map((byte) => Uint8Array.of(byte));
    const events = decode(...chunks);
    expect(events.map((e) => (e.type === "text" ? e.text : "?")).join("")).toBe("ñ日😀");
  });

  it("keeps a sequence split after `\\x1b[` and finishes it on the next chunk", () => {
    expect(decode("\x1b[", "A")).toEqual([key("up")]);
    expect(decode("\x1b[1;", "5C")).toEqual([key("right", { ctrl: true })]);
  });

  it("treats a chunk ending in a bare ESC as Esc (§7.8: a chunk that is exactly `\\x1b`)", () => {
    // ESC then "[A" in a later chunk is Esc followed by typed text, by definition.
    expect(decode("\x1b", "[A")).toEqual([key("escape"), text("[A")]);
    expect(decode("ab\x1b")).toEqual([text("ab"), key("escape")]);
  });

  it("decodes every table entry split at every offset (except a split right after ESC)", () => {
    for (const [name, input, expected] of TABLE) {
      for (let cut = 1; cut < input.length; cut += 1) {
        if (input[cut - 1] === "\x1b") continue;
        const events = decode(input.slice(0, cut), input.slice(cut));
        const merged = mergeText(events);
        expect(merged, `${name} cut at ${cut}`).toEqual(mergeText(expected));
      }
    }
  });

  it("finds the paste end marker split at every offset", () => {
    const input = "\x1b[200~línea 1\nlínea 2\x1b[201~x";
    // Cut 1 (right after the opening ESC) is a lone Esc by definition; every other cut, including
    // every cut inside the end marker, must find the paste.
    for (let cut = 2; cut < input.length; cut += 1) {
      const events = decode(input.slice(0, cut), input.slice(cut));
      expect(events, `cut at ${cut}`).toEqual([paste("línea 1\nlínea 2"), text("x")]);
    }
  });

  it("never turns a paste into Enter or a key", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\r");
    const events = decode(`\x1b[200~${lines}\x1b[201~`);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("paste");
  });

  it("drops an unterminated CSI that grows past the limit instead of buffering forever", () => {
    const decoder = createKeyDecoder();
    expect(decoder.push(`\x1b[${"1;".repeat(100)}`)).toEqual([]);
    expect(decoder.push("x")).toEqual([text("x")]);
  });

  it("drops C1 controls and other control bytes from text", () => {
    expect(mergeText(decode("a\u009bb\u0085c\x1c"))).toEqual([text("abc")]);
  });

  it("hands an over-long paste over in pieces and never types the rest", () => {
    const decoder = createKeyDecoder();
    const events = decoder.push(`\x1b[200~${"a".repeat(MAX_PASTE + 5)}`);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(paste("a".repeat(MAX_PASTE)));
    expect(decoder.push("\r1\x03")).toEqual([]);
    expect(decoder.push("b\x1b[201~\r")).toEqual([paste("aaaaa\n1\x03b"), key("enter")]);
    // Exactly one full piece, then the end marker: no trailing empty paste.
    const exact = createKeyDecoder();
    expect(exact.push(`\x1b[200~${"c".repeat(MAX_PASTE + 5)}`)).toHaveLength(1);
    expect(exact.push("\x1b[201~x")).toEqual([paste("ccccc"), text("x")]);
    expect(decode("\x1b[200~\x1b[201~")).toEqual([paste("")]);
  });

  it("scans a paste that arrives in many chunks once (linear, not quadratic)", () => {
    const decoder = createKeyDecoder();
    // 20,000 reads of 400 bytes (8 MB): the concatenating version took about 6 s here.
    const chunk = "x".repeat(400);
    const started = performance.now();
    decoder.push("\x1b[200~");
    let early = 0;
    for (let i = 0; i < 20_000; i += 1) early += decoder.push(chunk).length;
    const events = decoder.push("\x1b[201~");
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(early).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]?.type === "paste" ? events[0].text.length : 0).toBe(400 * 20_000);
  });

  it("reset forgets a pending paste", () => {
    const decoder = createKeyDecoder();
    expect(decoder.push("\x1b[200~half")).toEqual([]);
    decoder.reset();
    expect(decoder.push("x")).toEqual([text("x")]);
  });
});

/** Text events split by chunking are equivalent to one; merge adjacent ones for comparison. */
function mergeText(events: readonly KeyEvent[]): KeyEvent[] {
  return events.reduce<KeyEvent[]>((acc, event) => {
    const last = acc.at(-1);
    if (event.type === "text" && last?.type === "text") return [...acc.slice(0, -1), text(last.text + event.text)];
    return [...acc, event];
  }, []);
}

const BIDI_CODES = new Set(["U+061C", "U+200E", "U+200F", "U+202A", "U+202B", "U+202C", "U+202D", "U+202E", "U+2066", "U+2067", "U+2068", "U+2069"]);

describe("decoder fuzz (S1 hostile corpus)", () => {
  it("never throws and never lets a control character into a text event, however bytes are split", () => {
    const random = prng(FUZZ_SEED);
    for (let round = 0; round < 500; round += 1) {
      const bytes = Buffer.from(hostileString(random), "utf8");
      const decoder = createKeyDecoder();
      let start = 0;
      const events: KeyEvent[] = [];
      while (start < bytes.length) {
        const end = Math.min(bytes.length, start + 1 + Math.floor(random() * 8));
        events.push(...decoder.push(bytes.subarray(start, end)));
        start = end;
      }
      for (const event of events) {
        // Bidi controls may be typed text here; the editor removes them (tested there).
        if (event.type === "text") expect(forbidden(event.text, NONE).filter((code) => !BIDI_CODES.has(code))).toEqual([]);
        if (event.type === "key") expect(event.name).toMatch(/^(?:[a-z]+\d*|[\x21-\x7e]|\P{Cc})$/u);
      }
    }
  });
});
