import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { chatJson, keysFor, replyJson, sseChunk, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

const TOKEN = "fv-local-test-token-0123456789";

let alpha: MockUpstream;
let beta: MockUpstream;
let gateway: RunningGateway;
let logs: string[];

async function boot(): Promise<void> {
  logs = [];
  gateway = await startGateway({
    catalog: testCatalog({ alpha: alpha.url, beta: beta.url }),
    config: testConfig({ port: 0 }),
    keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY"),
    version: "test",
    log: (line) => logs.push(line),
    headersTimeoutMs: 400,
    firstDataTimeoutMs: 300,
  });
}

function responses(body: Record<string, unknown>, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }): Promise<Response> {
  return fetch(`${gateway.baseUrl}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ model: "coder", input: "hi", ...body }),
  });
}

function eventTypes(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => (JSON.parse(line.slice(6)) as { type: string }).type);
}

function sseHeaders(res: Parameters<Parameters<typeof startMockUpstream>[0]>[1]): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
}

beforeEach(async () => {
  alpha = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from alpha")));
  beta = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from beta")));
});

afterEach(async () => {
  await gateway?.close();
  await Promise.all([alpha.close(), beta.close()]);
});

describe("POST /v1/responses", () => {
  it("requires the local token", async () => {
    await boot();
    const missing = await responses({}, {});
    expect(missing.status).toBe(401);
    const wrong = await responses({}, { authorization: "Bearer freevibe-local" });
    expect(wrong.status).toBe(401);
    expect(alpha.requests).toHaveLength(0);
  });

  it("rejects browser requests from other websites", async () => {
    await boot();
    const response = await responses({}, { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" });
    expect(response.status).toBe(403);
    expect(alpha.requests).toHaveLength(0);
  });

  it("answers a non-stream request with a Response object, routed like chat", async () => {
    await boot();
    const response = await responses({ instructions: "Be brief.", tools: [{ type: "function", name: "ls", parameters: { type: "object" } }, { type: "web_search" }] });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-freevibe-provider")).toBe("alpha");
    expect(response.headers.get("x-freevibe-model")).toBe("alpha-coder");
    const json = (await response.json()) as { object: string; status: string; model: string; output: Array<{ type: string; content: Array<{ text: string }> }>; usage: { total_tokens: number } };
    expect(json).toMatchObject({ object: "response", status: "completed", model: "coder" });
    expect(json.output[0]?.content[0]?.text).toBe("from alpha");
    expect(json.usage.total_tokens).toBe(10);
    const sent = alpha.requests[0];
    expect(sent?.path).toBe("/v1/chat/completions");
    expect(sent?.body).toMatchObject({ model: "alpha-coder", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }] });
    expect(sent?.body.tools).toEqual([{ type: "function", function: { name: "ls", parameters: { type: "object" } } }]);
    expect(logs.some((line) => line.includes('dropped tool type "web_search"'))).toBe(true);
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 1, promptTokens: 7 })]);
  });

  it("streams text as Responses events", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(": keep-alive\n\n");
      res.write(sseChunk("Hel"));
      res.write(sseChunk("lo"));
      res.end("data: [DONE]\n\n");
    });
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(eventTypes(text)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(text).toContain('"text":"Hello"');
    expect(alpha.requests[0]?.body.stream).toBe(true);
  });

  it("streams a tool call with argument deltas and maps it back to the namespace", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      const call = (delta: Record<string, unknown>): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...delta }] } }] })}\n\n`;
      res.write(call({ id: "call_7", type: "function", function: { name: "multi_agent_v1__wait_agent", arguments: "" } }));
      res.write(call({ function: { arguments: '{"targets":' } }));
      res.write(call({ function: { arguments: "[]}" } }));
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
    });
    await boot();
    const response = await responses({
      stream: true,
      tools: [{ type: "namespace", name: "multi_agent_v1", description: "Agents", tools: [{ type: "function", name: "wait_agent", parameters: { type: "object" } }] }],
    });
    const text = await response.text();
    const types = eventTypes(text);
    expect(types.filter((type) => type === "response.function_call_arguments.delta")).toHaveLength(2);
    expect(types.slice(-3)).toEqual(["response.function_call_arguments.done", "response.output_item.done", "response.completed"]);
    expect(text).toContain('"item":{"type":"function_call"');
    expect(text).toContain('"name":"wait_agent","namespace":"multi_agent_v1","arguments":"{\\"targets\\":[]}"');
    expect((alpha.requests[0]?.body.tools as Array<{ function: { name: string } }>)[0]?.function.name).toBe("multi_agent_v1__wait_agent");
  });

  it("ends the answer at [DONE] even when the provider keeps the connection open", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(`${sseChunk("done")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await responses({ stream: true });
    const text = await response.text();
    expect(eventTypes(text).at(-1)).toBe("response.completed");
    expect(logs.some((line) => line.includes("ok") && line.includes("alpha/alpha-coder"))).toBe(true);
  });

  it("falls back on 429 before the first byte", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 429, { error: { message: "rate limited" } }, { "retry-after": "60" }));
    beta.setHandler((_req, res) => {
      sseHeaders(res);
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(response.headers.get("x-freevibe-attempt")).toBe("2");
    const text = await response.text();
    expect(text).toContain('"delta":"from beta"');
    expect(eventTypes(text).at(-1)).toBe("response.completed");
    expect(gateway.cooldowns.active()).toEqual([expect.objectContaining({ key: "m:alpha/alpha-coder", reason: "rate_limited" })]);
  });

  it("answers 429 with Retry-After when every provider is limited", async () => {
    for (const mock of [alpha, beta]) mock.setHandler((_req, res) => replyJson(res, 429, { error: { message: "slow" } }, { "retry-after": "30" }));
    await boot();
    const response = await responses({ stream: true });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
  });

  it("turns a JSON answer to a stream request into events", async () => {
    await boot();
    const response = await responses({ stream: true });
    const text = await response.text();
    expect(eventTypes(text).at(-1)).toBe("response.completed");
    expect(text).toContain('"text":"from alpha"');
  });

  it("ends with response.failed when the provider breaks off after the first byte", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(sseChunk("partial"));
      setTimeout(() => res.socket?.destroy(), 20);
    });
    await boot();
    const response = await responses({ stream: true });
    const text = await response.text();
    expect(eventTypes(text).at(-1)).toBe("response.failed");
    expect(text).toContain("stopped answering mid-stream");
    expect(beta.requests).toHaveLength(0);
  });

  it("rejects previous_response_id and invalid bodies with 400", async () => {
    await boot();
    const stateful = await responses({ previous_response_id: "resp_1" });
    expect(stateful.status).toBe(400);
    expect(((await stateful.json()) as { error: { code: string } }).error.code).toBe("previous_response_not_supported");
    const invalid = await fetch(`${gateway.baseUrl}/responses`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "not json" });
    expect(invalid.status).toBe(400);
    expect(alpha.requests).toHaveLength(0);
  });

  const OPENROUTER_ERROR = {
    id: "cmpl-abc123",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    provider: "openai",
    error: { code: 502, message: "Provider disconnected unexpectedly" },
    choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
  };

  it("ends with response.failed and logs a failure on OpenRouter's mid-stream error", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(sseChunk("Here is half of the ans"));
      res.end(`data: ${JSON.stringify(OPENROUTER_ERROR)}\n\ndata: [DONE]\n\n`);
    });
    await boot();
    const text = await (await responses({ stream: true })).text();
    expect(eventTypes(text).at(-1)).toBe("response.failed");
    expect(eventTypes(text)).not.toContain("response.completed");
    expect(text).toContain("Provider disconnected unexpectedly");
    expect(logs.some((line) => line.includes("alpha/alpha-coder ok"))).toBe(false);
    expect(logs.some((line) => line.includes("alpha/alpha-coder upstream 502 after the answer started") && line.includes("Provider disconnected"))).toBe(true);
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]);
    expect(gateway.cooldowns.active()).toEqual([]);
    expect(beta.requests).toHaveLength(0);
  });

  it("records a mid-stream rate limit and rests the model so the client's retry goes elsewhere", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(sseChunk("par"));
      res.end('data: {"error":{"code":429,"message":"slow down"}}\n\n');
    });
    beta.setHandler((_req, res) => {
      sseHeaders(res);
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const first = await (await responses({ stream: true })).text();
    expect(eventTypes(first).at(-1)).toBe("response.failed");
    expect(first).toContain("rate_limit_exceeded");
    expect(logs.some((line) => line.includes("alpha/alpha-coder rate_limited 429 after the answer started"))).toBe(true);
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 0, rateLimited: 1 })]);
    expect(gateway.cooldowns.active()).toEqual([expect.objectContaining({ key: "m:alpha/alpha-coder", reason: "rate_limited" })]);
    const retry = await responses({ stream: true });
    expect(retry.headers.get("x-freevibe-provider")).toBe("beta");
    expect(eventTypes(await retry.text()).at(-1)).toBe("response.completed");
  });

  it("falls back when the first chunk is an error next to choices", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.end(`data: ${JSON.stringify(OPENROUTER_ERROR)}\n\ndata: [DONE]\n\n`);
    });
    beta.setHandler((_req, res) => {
      sseHeaders(res);
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    const text = await response.text();
    expect(text).toContain('"delta":"from beta"');
    expect(eventTypes(text).at(-1)).toBe("response.completed");
  });

  it("falls back when a non-stream answer reports an error next to choices", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 200, { choices: [{ index: 0, message: { role: "assistant", content: "partial" }, finish_reason: "error" }], error: { message: "boom" } }));
    await boot();
    const response = await responses({});
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    const json = (await response.json()) as { status: string; output: Array<{ content: Array<{ text: string }> }> };
    expect(json.status).toBe("completed");
    expect(json.output[0]?.content[0]?.text).toBe("from beta");
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]));
  });

  it("keeps the text of a JSON answer with array content sent to a stream request", async () => {
    alpha.setHandler((_req, res) =>
      replyJson(res, 200, { id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: [{ type: "text", text: "array answer" }] }, finish_reason: "stop" }] }),
    );
    await boot();
    const text = await (await responses({ stream: true })).text();
    expect(text).toContain('"delta":"array answer"');
    expect(eventTypes(text).at(-1)).toBe("response.completed");
  });
});
