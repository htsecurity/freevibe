import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LoopbackTransport, type FetchLike } from "../src/agent/client/loopback.js";
import { completionToSse } from "../src/gateway/router.js";
import type { ChatEvent, ChatRequest } from "../src/agent/types.js";

const encoder = new TextEncoder();
const KILO = readFileSync(new URL("./fixtures/kilo-stream.sse", import.meta.url));
const KILO_HEADERS = readFileSync(new URL("./fixtures/kilo-stream.headers", import.meta.url), "utf8");
const OLLAMA = readFileSync(new URL("./fixtures/ollama-native-stream.ndjson", import.meta.url), "utf8");

const REQUEST: ChatRequest = { model: "freevibe/agent", messages: [{ role: "user", content: "hola" }], stream: true };
const ROUTED = { "x-freevibe-provider": "kilo", "x-freevibe-model": "kilo-auto/free", "x-freevibe-attempt": "2" };

interface Recorded {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function bodyOf(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[next];
      next += 1;
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

function fakeFetch(respond: () => Response): { fetchImpl: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = (url, init) => {
    calls.push({ url: String(url), init });
    return Promise.resolve(respond());
  };
  return { fetchImpl, calls };
}

function sseResponse(chunks: readonly Uint8Array[], headers: Record<string, string> = ROUTED): Response {
  return new Response(bodyOf(chunks), { status: 200, headers: { "content-type": "text/event-stream", ...headers } });
}

async function collect(transport: LoopbackTransport, request: ChatRequest = REQUEST, signal = new AbortController().signal): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of transport.send(request, signal)) events.push(event);
  return events;
}

function transportFor(respond: () => Response): { transport: LoopbackTransport; calls: Recorded[] } {
  const { fetchImpl, calls } = fakeFetch(respond);
  return { transport: new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "tok", fetchImpl, isLocalProvider: () => false }), calls };
}

function finishOf(events: readonly ChatEvent[]): Extract<ChatEvent, { type: "finish" }> {
  const last = events.at(-1);
  if (last?.type !== "finish") throw new Error(`expected finish, got ${JSON.stringify(last)}`);
  return last;
}

function textOf(events: readonly ChatEvent[]): string {
  return events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("");
}

/** The §2.4 streaming mapping, applied in the test: native NDJSON → the SSE the adapter (S7) produces. */
function ollamaAsSse(ndjson: string): string {
  let index = 0;
  const frames: string[] = [];
  const frame = (value: unknown): void => void frames.push(`data: ${JSON.stringify(value)}\n\n`);
  for (const line of ndjson.split("\n").filter((item) => item.trim())) {
    const parsed = JSON.parse(line) as {
      model: string;
      message?: { content?: string; thinking?: string; tool_calls?: { id?: string; function: { name: string; arguments: unknown } }[] };
      done: boolean;
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const message = parsed.message ?? {};
    if (message.content) frame({ model: parsed.model, choices: [{ index: 0, delta: { content: message.content } }] });
    if (message.thinking) frame({ model: parsed.model, choices: [{ index: 0, delta: { reasoning: message.thinking } }] });
    for (const toolCall of message.tool_calls ?? []) {
      const tool_calls = [{ index, id: toolCall.id ?? `fv${index}`, type: "function", function: { name: toolCall.function.name, arguments: JSON.stringify(toolCall.function.arguments) } }];
      index += 1;
      frame({ model: parsed.model, choices: [{ index: 0, delta: { tool_calls } }] });
    }
    if (parsed.done) {
      const usage = { prompt_tokens: parsed.prompt_eval_count, completion_tokens: parsed.eval_count };
      frame({ model: parsed.model, choices: [{ index: 0, delta: {}, finish_reason: index > 0 ? "tool_calls" : "stop" }], usage });
    }
  }
  return `${frames.join("")}data: [DONE]\n\n`;
}

function headersFromCapture(capture: string): Record<string, string> {
  const entries = capture
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.includes(":"))
    .map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()] as const);
  return Object.fromEntries(entries);
}

describe("LoopbackTransport over the committed fixtures", () => {
  it("replays the Kilo capture: served, reasoning counted, one read_file call, usage", async () => {
    const { transport, calls } = transportFor(() => sseResponse([KILO], { ...headersFromCapture(KILO_HEADERS), ...ROUTED }));
    const events = await collect(transport);
    expect(events[0]).toEqual({ type: "served", provider: "kilo", model: "kilo-auto/free", attempt: 2 });
    const reasoning = events.flatMap((event) => (event.type === "reasoning" ? [event.chars] : []));
    expect(reasoning.reduce((sum, chars) => sum + chars, 0)).toBe("The user wants me to read package.json using the read_file tool.".length);
    expect(finishOf(events)).toMatchObject({
      reason: "tool_calls",
      text: "",
      toolCalls: [{ id: "call-987bbe9d-9967-4c44-939a-9c48a47e2af2", name: "read_file", args: '{"path": "package.json"}' }],
      usage: { prompt: 79, completion: 36 },
    });
    expect(events.filter((event) => event.type === "finish" || event.type === "error")).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:1/v1/chat/completions");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(REQUEST);
  });

  it("gives the same answer for the Kilo capture cut at every byte", async () => {
    const expected = await collect(transportFor(() => sseResponse([KILO])).transport);
    const bytes = Array.from(KILO, (_byte, index) => KILO.subarray(index, index + 1));
    expect(await collect(transportFor(() => sseResponse(bytes)).transport)).toEqual(expected);
  });

  it("replays the Ollama native capture (through the §2.4 mapping): text, two calls in order, usage", async () => {
    const sse = encoder.encode(ollamaAsSse(OLLAMA));
    const events = await collect(transportFor(() => sseResponse([sse], { ...ROUTED, "x-freevibe-provider": "ollama" })).transport);
    const finish = finishOf(events);
    expect(finish.text).toBe('I have two tools, read_file and list_files. I will start by calling both of them. Let\'s call list_files with path "." and read_file with path "package.json".');
    expect(textOf(events)).toBe(finish.text);
    expect(finish).toMatchObject({
      reason: "tool_calls",
      usage: { prompt: 333, completion: 89 },
      toolCalls: [
        { id: "call_tz12lzw9", name: "list_files", args: '{"path":"."}' },
        { id: "call_bjc1xzmd", name: "read_file", args: '{"path":"package.json"}' },
      ],
    });
  });

  it("keeps text and arguments intact when the bytes are cut inside UTF-8 sequences", async () => {
    const frames = [
      { choices: [{ index: 0, delta: { content: "Añado «ñandú» 🚀 " } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c", function: { name: "write_file", arguments: '{"path":"señal.txt",' } }] } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"你好 🚀"}' } }] }, finish_reason: "tool_calls" }] },
    ];
    const bytes = encoder.encode(`${frames.map((frame) => `data: ${JSON.stringify(frame)}\r\n\r\n`).join("")}data: [DONE]\r\n\r\n`);
    const whole = await collect(transportFor(() => sseResponse([bytes])).transport);
    expect(finishOf(whole)).toMatchObject({ text: "Añado «ñandú» 🚀 ", toolCalls: [{ args: '{"path":"señal.txt","content":"你好 🚀"}' }] });
    for (let cut = 1; cut < bytes.length; cut += 1) {
      const events = await collect(transportFor(() => sseResponse([bytes.subarray(0, cut), bytes.subarray(cut)])).transport);
      expect(finishOf(events)).toEqual(finishOf(whole));
    }
  });

  it("accepts a stream with a finish_reason but no [DONE] and no final newline", async () => {
    const body = encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "fin" }, finish_reason: "stop" }] })}`);
    expect(finishOf(await collect(transportFor(() => sseResponse([body])).transport))).toMatchObject({ reason: "stop", text: "fin" });
  });

  it("finishes at [DONE] even when no finish_reason came", async () => {
    const body = encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "x" } }] })}\n\ndata: [DONE]\n\n`);
    expect(finishOf(await collect(transportFor(() => sseResponse([body])).transport))).toMatchObject({ reason: "unknown", text: "x" });
  });

  it("re-wrapped JSON (the gateway's completionToSse) streams like any other answer", async () => {
    const sse = completionToSse({
      id: "x",
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "<think>ok</think>Hecho", tool_calls: [{ id: "z", type: "function", function: { name: "grep", arguments: '{"pattern":"a"}' } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 4, completion_tokens: 1 },
    });
    const events = await collect(transportFor(() => sseResponse([encoder.encode(sse)])).transport);
    expect(finishOf(events)).toMatchObject({ reason: "tool_calls", text: "Hecho", toolCalls: [{ id: "z", name: "grep", args: '{"pattern":"a"}' }], usage: { prompt: 4, completion: 1 } });
  });

  it("reads a plain JSON completion (the stream:false path)", async () => {
    const json = { choices: [{ index: 0, message: { role: "assistant", content: "Hola" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } };
    const { transport } = transportFor(() => new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json", ...ROUTED } }));
    const events = await collect(transport, { ...REQUEST, stream: false });
    expect(events.map((event) => event.type)).toEqual(["served", "text", "finish"]);
    expect(finishOf(events)).toMatchObject({ reason: "stop", text: "Hola", usage: { prompt: 3, completion: 1 } });
  });

  it("a JSON 200 that is not a completion is a broken answer", async () => {
    const { transport } = transportFor(() => new Response("{oops", { status: 200, headers: { "content-type": "application/json", ...ROUTED } }));
    expect((await collect(transport)).at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "" } });
  });
});

describe("LoopbackTransport stream failures", () => {
  const frame = (value: unknown): Uint8Array => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);

  it("an error event after the first byte is a broken stream that keeps the partial text", async () => {
    const chunks = [frame({ choices: [{ index: 0, delta: { content: "Empiezo" } }] }), frame({ error: { message: "provider died" } }), frame({ choices: [{ index: 0, delta: { content: "never" } }] })];
    const events = await collect(transportFor(() => sseResponse(chunks)).transport);
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "Empiezo" } });
    expect(events.filter((event) => event.type === "finish" || event.type === "error")).toHaveLength(1);
  });

  it("an SSE event of type error is a broken stream too, even when a finish and [DONE] follow it", async () => {
    const after = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    const chunks = [encoder.encode(`data: {"choices":[{"delta":{"content":"a"}}]}\n\nevent: error\ndata: {"message":"x"}\n\n${after}`)];
    expect((await collect(transportFor(() => sseResponse(chunks)).transport)).at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "a" } });
  });

  const writeCall = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "write_file", arguments: '{"path":"a.txt","content":"x"}' } }] } }] };
  const openRouterError = { error: { code: "server_error", message: "Provider disconnected unexpectedly" }, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] };

  for (const [label, tail] of [
    ["then [DONE]", [encoder.encode("data: [DONE]\n\n")]],
    ["then a clean end of stream", []],
  ] as const) {
    it(`OpenRouter's mid-stream error frame after a complete-looking tool call is a broken stream (${label})`, async () => {
      const chunks = [frame({ choices: [{ index: 0, delta: { content: "Empiezo" } }] }), frame(writeCall), frame(openRouterError), ...tail];
      const events = await collect(transportFor(() => sseResponse(chunks)).transport);
      expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "Empiezo" } });
      expect(events.some((event) => event.type === "finish")).toBe(false);
    });
  }

  it("a garbled frame inside tool arguments is a broken stream, never a call with content missing", async () => {
    const args = (text: string, finish: string | null = null): Uint8Array =>
      frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: text } }] }, finish_reason: finish }] });
    const chunks = [
      frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "w", function: { name: "write_file", arguments: "" } }] } }] }),
      args('{"path":"a.txt","content":"line1\\n'),
      encoder.encode('data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"line2\\n\n\n'),
      args('line3"}', "tool_calls"),
      encoder.encode("data: [DONE]\n\n"),
    ];
    const events = await collect(transportFor(() => sseResponse(chunks)).transport);
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "" } });
    expect(events.some((event) => event.type === "finish")).toBe(false);
  });

  it("a JSON completion that carries an in-band error is a broken answer", async () => {
    const json = { error: { message: "Provider disconnected" }, choices: [{ index: 0, message: { role: "assistant", content: "Hola" }, finish_reason: "error" }] };
    const { transport } = transportFor(() => new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json", ...ROUTED } }));
    const events = await collect(transport, { ...REQUEST, stream: false });
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "" } });
  });

  it("a body error after the finish_reason keeps the complete answer", async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error("socket hang up"));
        else controller.enqueue(frame({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } }));
        sent = true;
      },
    });
    const { transport } = transportFor(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream", ...ROUTED } }));
    expect(finishOf(await collect(transport))).toMatchObject({ reason: "stop", text: "done", usage: { prompt: 2, completion: 1 } });
  });

  it("a runaway line longer than the cap is a broken stream", async () => {
    const piece = encoder.encode("x".repeat(1024 * 1024));
    const chunks = [frame({ choices: [{ index: 0, delta: { content: "ok" } }] }), encoder.encode("data: "), ...Array.from({ length: 40 }, () => piece)];
    let next = 0;
    // The line never ends and the body never closes: only the cap can end this answer.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[next];
        next += 1;
        if (chunk) controller.enqueue(chunk);
        else return new Promise<void>(() => undefined);
        return undefined;
      },
    });
    const { transport } = transportFor(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream", ...ROUTED } }));
    const events = await collect(transport);
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "ok" } });
  });

  it("a clean end of stream with no finish_reason and no [DONE] is a broken stream", async () => {
    const chunks = [frame({ choices: [{ index: 0, delta: { content: "half" } }] }), frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c", function: { name: "grep", arguments: "{" } }] } }] })];
    expect((await collect(transportFor(() => sseResponse(chunks)).transport)).at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "half" } });
  });

  it("a body that errors mid-read is a broken stream", async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error("socket hang up"));
        else controller.enqueue(frame({ choices: [{ index: 0, delta: { content: "parcial" } }] }));
        sent = true;
      },
    });
    const { transport } = transportFor(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream", ...ROUTED } }));
    expect((await collect(transport)).at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "parcial" } });
  });

  it("omits served when the gateway sent no routing headers", async () => {
    const events = await collect(transportFor(() => sseResponse([frame({ choices: [{ delta: { content: "x" }, finish_reason: "stop" }] })], {})).transport);
    expect(events.map((event) => event.type)).toEqual(["text", "finish"]);
  });
});
