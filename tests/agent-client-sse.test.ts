import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSseDecoder, type SseMessage } from "../src/agent/client/sse.js";

const encoder = new TextEncoder();
const KILO = readFileSync(new URL("./fixtures/kilo-stream.sse", import.meta.url));

function decodeChunks(chunks: readonly Uint8Array[]): SseMessage[] {
  const decoder = createSseDecoder();
  const out: SseMessage[] = [];
  for (const chunk of chunks) out.push(...decoder.push(chunk));
  out.push(...decoder.end());
  return out;
}

function decodeText(...parts: string[]): SseMessage[] {
  return decodeChunks(parts.map((part) => encoder.encode(part)));
}

/** Every way of cutting the bytes in two, plus one byte at a time. */
function everySplit(bytes: Uint8Array): Uint8Array[][] {
  const splits: Uint8Array[][] = [];
  for (let cut = 1; cut < bytes.length; cut += 1) splits.push([bytes.subarray(0, cut), bytes.subarray(cut)]);
  splits.push(Array.from(bytes, (_byte, index) => bytes.subarray(index, index + 1)));
  return splits;
}

describe("SSE decoder", () => {
  it("dispatches one message per blank line with LF, CRLF and CR line ends", () => {
    for (const end of ["\n", "\r\n", "\r"]) {
      const messages = decodeText(`data: a${end}${end}data: b${end}${end}`);
      expect(messages.map((message) => message.data)).toEqual(["a", "b"]);
    }
  });

  it("treats a CR at the end of one chunk and an LF at the start of the next as one line end", () => {
    const messages = decodeText("data: a\r", "\ndata: b\r\n\r\n");
    expect(messages).toEqual([{ event: "message", data: "a\nb" }]);
  });

  it("does not dispatch twice when the CRLF of the blank line is split", () => {
    expect(decodeText("data: x\r\n\r", "\ndata: y\n\n").map((message) => message.data)).toEqual(["x", "y"]);
  });

  it("joins multi-line data with LF and strips exactly one leading space", () => {
    expect(decodeText("data: one\ndata:two\ndata:  three\n\n")).toEqual([{ event: "message", data: "one\ntwo\n three" }]);
  });

  it("ignores comments, ids, retry and unknown fields, and keeps the event type", () => {
    const messages = decodeText(": keep-alive\n\n: OPENROUTER PROCESSING\nid: 7\nretry: 10\nfoo: bar\nevent: error\ndata: {}\n\n");
    expect(messages).toEqual([{ event: "error", data: "{}" }]);
  });

  it("does not dispatch a block with no data line and resets its event type", () => {
    expect(decodeText("event: error\n\ndata: x\n\n")).toEqual([{ event: "message", data: "x" }]);
  });

  it("treats a field name with no colon as an empty value", () => {
    expect(decodeText("data\n\n")).toEqual([{ event: "message", data: "" }]);
  });

  it("flushes the last message when the final newline is missing", () => {
    expect(decodeText("data: a\n\ndata: [DONE]")).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "[DONE]" },
    ]);
    expect(decodeText("data: last\n")).toEqual([{ event: "message", data: "last" }]);
  });

  it("strips a leading byte order mark", () => {
    expect(decodeChunks([new Uint8Array([0xef, 0xbb]), new Uint8Array([0xbf, ...encoder.encode("data: x\n\n")])])).toEqual([
      { event: "message", data: "x" },
    ]);
  });

  it("decodes UTF-8 split at every byte, inside multi-byte sequences too", () => {
    const text = 'data: {"content":"año ñ 你好 🚀","arguments":"{\\"path\\":\\"café.txt\\"}"}\r\n\r\n';
    const expected = decodeText(text);
    expect(expected).toHaveLength(1);
    for (const chunks of everySplit(encoder.encode(text))) expect(decodeChunks(chunks)).toEqual(expected);
  });

  it("gives the same messages for the Kilo capture however its bytes are cut", () => {
    const whole = decodeChunks([KILO]);
    expect(whole).toHaveLength(8);
    expect(whole.at(-1)).toEqual({ event: "message", data: "[DONE]" });
    for (let cut = 1; cut < KILO.length; cut += 37) {
      expect(decodeChunks([KILO.subarray(0, cut), KILO.subarray(cut)])).toEqual(whole);
    }
    expect(decodeChunks(Array.from(KILO, (_byte, index) => KILO.subarray(index, index + 1)))).toEqual(whole);
  });

  it("gives the same messages when the capture's LF line ends become CRLF or CR", () => {
    const whole = decodeChunks([KILO]);
    const text = KILO.toString("utf8");
    expect(decodeText(text.replaceAll("\n", "\r\n"))).toEqual(whole);
    expect(decodeText(text.replaceAll("\n", "\r"))).toEqual(whole);
  });
});

describe("SSE decoder cost", () => {
  it("decodes one 16 MiB line fed in 16 KiB pieces in linear time, and reports what it holds", () => {
    const decoder = createSseDecoder();
    const piece = encoder.encode("x".repeat(16 * 1024));
    const started = performance.now();
    decoder.push(encoder.encode("data: "));
    for (let count = 0; count < 1024; count += 1) decoder.push(piece);
    expect(decoder.buffered()).toBe(16 * 1024 * 1024 + "data: ".length);
    const messages = decoder.push(encoder.encode("\n\n"));
    // Measured before the fix: 13.2 s (every piece rescanned the whole line). Now well under a second.
    expect(performance.now() - started).toBeLessThan(3000);
    expect(messages[0]?.data.length).toBe(16 * 1024 * 1024);
    expect(decoder.buffered()).toBe(0);
  });

  it("costs about the same for one long line in 16 KiB pieces as in one piece (no rescan of what it holds)", () => {
    const line = 16 * 1024 * 1024;
    const piece = encoder.encode("x".repeat(16 * 1024));
    const whole = encoder.encode("x".repeat(line));
    const decodeIn = (pieces: readonly Uint8Array[]): number => {
      const decoder = createSseDecoder();
      const started = performance.now();
      decoder.push(encoder.encode("data: "));
      for (const part of pieces) decoder.push(part);
      const messages = decoder.push(encoder.encode("\n\n"));
      const elapsed = performance.now() - started;
      expect(messages[0]?.data.length).toBe(line);
      return elapsed;
    };
    const median = (pieces: readonly Uint8Array[]): number => [0, 1, 2].map(() => decodeIn(pieces)).sort((a, b) => a - b)[1] ?? Infinity;
    const inOne = median([whole]);
    const inPieces = median(Array.from({ length: line / piece.length }, () => piece));
    // Measured: about 25 ms both ways; joining or regex-rescanning the held text per piece takes 600–950 ms.
    expect(inPieces).toBeLessThan(inOne * 6 + 100);
  });

  it("counts held data lines until the blank line dispatches them", () => {
    const decoder = createSseDecoder();
    decoder.push(encoder.encode("data: abc\ndata: de\n"));
    expect(decoder.buffered()).toBeGreaterThanOrEqual(5);
    decoder.push(encoder.encode("\n"));
    expect(decoder.buffered()).toBe(0);
  });
});
