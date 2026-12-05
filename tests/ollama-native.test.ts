import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_NUM_CTX,
  LARGE_NUM_CTX,
  MIN_NUM_CTX,
  adaptNativeResponse,
  callOllamaNative,
  defaultNumCtx,
  nativeChatUrl,
  resolveNumCtx,
  toNativeRequest,
} from "../src/agent/gateway/ollama-native.js";

/** Spec §2.4: the native /api/chat adapter, request and response mapping (R1/R2). */

const NDJSON = readFileSync(new URL("./fixtures/ollama-native-stream.ndjson", import.meta.url), "utf8");
const GIB = 1024 ** 3;

function streamOf(text: string, size = 37): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(at, at + size));
      at += size;
    },
  });
}

interface Frame {
  readonly data: string;
}

function frames(sse: string): Frame[] {
  return sse
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => ({ data: block.slice(5).trim() }));
}

function chunks(sse: string): Record<string, unknown>[] {
  return frames(sse)
    .filter((frame) => frame.data !== "[DONE]")
    .map((frame) => JSON.parse(frame.data) as Record<string, unknown>);
}

describe("request mapping", () => {
  const body = {
    model: "qwen3.5:latest",
    stream: true,
    temperature: 0.2,
    max_tokens: 512,
    parallel_tool_calls: false,
    tools: [{ type: "function", function: { name: "read_file", description: "read", parameters: { type: "object" } } }],
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "text", text: "hola " }, { type: "text", text: "mundo" }] },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "fv0000001", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } },
          { id: "fv0000002", type: "function", function: { name: "list_files", arguments: "not json" } },
          { id: "fv0000003", type: "function", function: { name: "grep", arguments: "[1,2]" } },
        ],
      },
      { role: "tool", tool_call_id: "fv0000001", content: "contenido" },
      { role: "tool", tool_call_id: "fv0000002", content: "a.txt" },
    ],
  };

  it("maps every OpenAI field to its native field", () => {
    const native = toNativeRequest(body, { numCtx: 16_384 }, 16 * GIB);
    expect(native).toEqual({
      model: "qwen3.5:latest",
      stream: true,
      tools: body.tools,
      options: { temperature: 0.2, num_predict: 512, num_ctx: 16_384 },
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hola mundo" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "fv0000001", function: { name: "read_file", arguments: { path: "a.txt" } } },
            { id: "fv0000002", function: { name: "list_files", arguments: {} } },
            { id: "fv0000003", function: { name: "grep", arguments: {} } },
          ],
        },
        { role: "tool", content: "contenido", tool_call_id: "fv0000001", tool_name: "read_file" },
        { role: "tool", content: "a.txt", tool_call_id: "fv0000002", tool_name: "list_files" },
      ],
    });
  });

  it("sends think only when /api/show lists the thinking capability", () => {
    const without = toNativeRequest(body, { thinking: true, show: { capabilities: ["completion", "tools"] } }, 16 * GIB);
    expect(without).not.toHaveProperty("think");
    const off = toNativeRequest(body, { show: { capabilities: ["thinking", "tools"] } }, 16 * GIB);
    expect(off.think).toBe(false);
    const on = toNativeRequest(body, { thinking: true, show: { capabilities: ["thinking"] } }, 16 * GIB);
    expect(on.think).toBe(true);
  });

  it("omits temperature and max_tokens when the request has none", () => {
    const native = toNativeRequest({ model: "m", stream: false, messages: [{ role: "user", content: "x" }] }, {}, 8 * GIB);
    expect(native.options).toEqual({ num_ctx: DEFAULT_NUM_CTX });
    expect(native).not.toHaveProperty("tools");
  });

  it("rejects a body that is not a chat request", () => {
    expect(() => toNativeRequest({ model: "m" }, {}, 8 * GIB)).toThrow();
  });
});

describe("num_ctx", () => {
  it("defaults to 16,384, or 32,768 with at least 32 GiB of memory", () => {
    expect(defaultNumCtx(16 * GIB)).toBe(DEFAULT_NUM_CTX);
    expect(defaultNumCtx(32 * GIB)).toBe(LARGE_NUM_CTX);
  });

  it("is never below 4,096 or above the model's context_length", () => {
    expect(resolveNumCtx({ numCtx: 1000 }, 8 * GIB)).toBe(MIN_NUM_CTX);
    expect(resolveNumCtx({ numCtx: 65_536, show: { capabilities: [], contextLength: 40_960 } }, 8 * GIB)).toBe(40_960);
    expect(resolveNumCtx({ show: { capabilities: [], contextLength: 8192 } }, 64 * GIB)).toBe(8192);
    expect(resolveNumCtx({ numCtx: 20_000.7 }, 8 * GIB)).toBe(20_000);
  });
});

describe("native URL", () => {
  it("is the base URL minus /v1, plus /api/chat", () => {
    expect(nativeChatUrl("http://127.0.0.1:11434/v1")).toBe("http://127.0.0.1:11434/api/chat");
    expect(nativeChatUrl("http://127.0.0.1:11434/v1/")).toBe("http://127.0.0.1:11434/api/chat");
    expect(nativeChatUrl("http://box:11434")).toBe("http://box:11434/api/chat");
  });
});

describe("streaming response (the committed R2 capture)", () => {
  async function adapt(text: string): Promise<{ response: Response; sse: string }> {
    const native = new Response(streamOf(text), { status: 200, headers: { "content-type": "application/x-ndjson" } });
    const response = await adaptNativeResponse(native, true);
    return { response, sse: await response.text() };
  }

  it("becomes SSE: content, tool calls with running indexes, tool_calls finish, usage, [DONE]", async () => {
    const { response, sse } = await adapt(NDJSON);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const list = chunks(sse);
    const text = list.map((chunk) => ((chunk.choices as { delta: { content?: string } }[])[0]?.delta.content ?? "")).join("");
    expect(text.startsWith("I have two tools, read_file and list_files.")).toBe(true);
    const calls = list.flatMap((chunk) => (chunk.choices as { delta: { tool_calls?: unknown[] } }[])[0]?.delta.tool_calls ?? []);
    expect(calls).toEqual([
      { index: 0, id: "call_tz12lzw9", type: "function", function: { name: "list_files", arguments: "{\"path\":\".\"}" } },
      { index: 1, id: "call_bjc1xzmd", type: "function", function: { name: "read_file", arguments: "{\"path\":\"package.json\"}" } },
    ]);
    const last = list.at(-1) as { choices: { finish_reason: string }[]; usage: unknown; model: string };
    // R2: Ollama says done_reason "stop" even when it called tools.
    expect(last.choices[0]?.finish_reason).toBe("tool_calls");
    expect(last.usage).toEqual({ prompt_tokens: 333, completion_tokens: 89, total_tokens: 422 });
    expect(list.every((chunk) => chunk.model === "qwen3.5:latest")).toBe(true);
    expect(frames(sse).at(-1)?.data).toBe("[DONE]");
  });

  it("maps thinking to reasoning, done_reason length to length, and gives missing ids fvN", async () => {
    const lines = [
      { model: "m", message: { role: "assistant", content: "", thinking: "pienso" }, done: false },
      { model: "m", message: { role: "assistant", content: "hola" }, done: false },
      { model: "m", message: { role: "assistant", content: "" }, done: true, done_reason: "length", prompt_eval_count: 5, eval_count: 7 },
    ];
    const { sse } = await adapt(lines.map((line) => JSON.stringify(line)).join("\n"));
    const list = chunks(sse);
    expect((list[0]?.choices as { delta: unknown }[])[0]?.delta).toEqual({ reasoning: "pienso" });
    expect((list.at(-1)?.choices as { finish_reason: string }[])[0]?.finish_reason).toBe("length");

    const withCall = [
      { model: "m", message: { role: "assistant", content: "", tool_calls: [{ function: { name: "grep", arguments: { pattern: "x" } } }] }, done: false },
      { model: "m", message: { role: "assistant", content: "" }, done: true, done_reason: "length" },
    ];
    const second = chunks((await adapt(withCall.map((line) => JSON.stringify(line)).join("\n"))).sse);
    const call = ((second[0]?.choices as { delta: { tool_calls: { id: string }[] } }[])[0]?.delta.tool_calls ?? [])[0];
    expect(call?.id).toMatch(/^fv\d+$/);
    expect((second.at(-1)?.choices as { finish_reason: string }[])[0]?.finish_reason).toBe("tool_calls");
    expect(second.at(-1)).not.toHaveProperty("usage");
  });

  it("ends with plain stop when no tool was called", async () => {
    const lines = [
      { model: "m", message: { role: "assistant", content: "ok" }, done: false },
      { model: "m", message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 1, eval_count: 2 },
    ];
    const list = chunks((await adapt(lines.map((line) => JSON.stringify(line)).join("\n") + "\n")).sse);
    expect((list.at(-1)?.choices as { finish_reason: string }[])[0]?.finish_reason).toBe("stop");
  });

  it("a stream cut before the done line gets no finish and no [DONE]", async () => {
    const cut = NDJSON.split("\n").slice(0, 25).join("\n");
    const { sse } = await adapt(cut);
    expect(sse).not.toContain("[DONE]");
    expect(chunks(sse).some((chunk) => (chunk.choices as { finish_reason: unknown }[])[0]?.finish_reason)).toBe(false);
  });

  it("an error line becomes an SSE error frame; a line that is not JSON ends the stream with one", async () => {
    const errored = await adapt(`${JSON.stringify({ error: "model ran out of memory" })}\n`);
    expect(chunks(errored.sse)).toEqual([{ error: { message: "model ran out of memory" } }]);
    const garbage = await adapt(`${JSON.stringify({ model: "m", message: { content: "a" }, done: false })}\n{oops\n${JSON.stringify({ model: "m", message: { content: "b" }, done: false })}\n`);
    const list = chunks(garbage.sse);
    expect(list.at(-1)).toHaveProperty("error");
    expect(garbage.sse).not.toContain("\"b\"");
  });
});

describe("non-streaming response", () => {
  it("becomes one chat.completion", async () => {
    const native = {
      model: "qwen3.5:latest",
      message: { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "read_file", arguments: { path: "a" } } }] },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 10,
      eval_count: 4,
    };
    const response = await adaptNativeResponse(new Response(JSON.stringify(native), { status: 200, headers: { "content-type": "application/json" } }), false);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({
      object: "chat.completion",
      model: "qwen3.5:latest",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a\"}" } }] },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    });
  });
});

describe("errors", () => {
  it("a non-2xx {error} keeps its status and becomes {error:{message}}", async () => {
    const native = new Response(JSON.stringify({ error: "model \"nope\" not found, try pulling it first" }), { status: 404 });
    const response = await adaptNativeResponse(native, true);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: { message: "model \"nope\" not found, try pulling it first" } });
  });

  it("a refused connection rejects unchanged, so the router sees a network error", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });
    const fetchImpl = (): Promise<Response> => Promise.reject(refused);
    const body = JSON.stringify({ model: "m", stream: true, messages: [{ role: "user", content: "x" }] });
    await expect(callOllamaNative("http://127.0.0.1:11434/v1", { method: "POST", body }, { fetchImpl, settings: {}, totalMemory: GIB })).rejects.toBe(refused);
  });

  it("posts the native body to /api/chat with the caller's signal", async () => {
    const seen: { url: string; body: unknown; signal: AbortSignal | null | undefined }[] = [];
    const fetchImpl = (url: string, init: RequestInit): Promise<Response> => {
      seen.push({ url, body: JSON.parse(String(init.body)), signal: init.signal });
      return Promise.resolve(new Response(NDJSON, { status: 200 }));
    };
    const signal = new AbortController().signal;
    const body = JSON.stringify({ model: "qwen3.5:latest", stream: true, messages: [{ role: "user", content: "x" }] });
    const response = await callOllamaNative("http://127.0.0.1:11434/v1", { method: "POST", body, signal }, { fetchImpl, settings: {}, totalMemory: GIB });
    expect(seen[0]?.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(seen[0]?.signal).toBe(signal);
    expect(seen[0]?.body).toMatchObject({ model: "qwen3.5:latest", stream: true, options: { num_ctx: DEFAULT_NUM_CTX } });
    expect(await response.text()).toContain("[DONE]");
  });
});
