import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { chatJson, keysFor, replyJson, sseChunk, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

/** /v1/responses must not pass off a failed, cut or empty answer as a finished one. */

const TOKEN = "fv-local-test-token-0123456789";
/** Long enough that the two writes of a split line reach the gateway apart, under firstDataTimeoutMs. */
const SPLIT_GAP_MS = 40;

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

function responses(body: Record<string, unknown>): Promise<Response> {
  return fetch(`${gateway.baseUrl}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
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

/** Sends an SSE text in two writes, the second after a pause. */
function splitSse(first: string, second: string): Parameters<MockUpstream["setHandler"]>[0] {
  return (_req, res) => {
    sseHeaders(res);
    res.write(first);
    setTimeout(() => res.end(second), SPLIT_GAP_MS);
  };
}

const LENGTH_CUT = { id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "", reasoning_content: "thinking" }, finish_reason: "length" }] };

beforeEach(async () => {
  alpha = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from alpha")));
  beta = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from beta")));
});

afterEach(async () => {
  await gateway?.close();
  await Promise.all([alpha.close(), beta.close()]);
});

describe("POST /v1/responses fails closed", () => {
  const BETA_SSE = (_req: unknown, res: Parameters<typeof sseHeaders>[0]): void => {
    sseHeaders(res);
    res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
  };

  it("counts a stream cut off with no finish_reason and no [DONE] as failed", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.end(sseChunk("half an ans"));
    });
    await boot();
    const text = await (await responses({ stream: true })).text();
    expect(eventTypes(text).at(-1)).toBe("response.failed");
    expect(eventTypes(text)).not.toContain("response.completed");
    expect(logs.some((line) => line.includes("alpha/alpha-coder ok"))).toBe(false);
    expect(logs.some((line) => line.includes("alpha/alpha-coder network after the answer started"))).toBe(true);
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]);
    expect(beta.requests).toHaveLength(0);
  });

  it("falls back when the stream starts with an SSE error event that has no error key", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.end('event: error\ndata: {"type":"overloaded_error","message":"overloaded"}\n\n');
    });
    beta.setHandler(BETA_SSE);
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(eventTypes(await response.text()).at(-1)).toBe("response.completed");
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]));
  });

  it("ends with response.failed on an SSE error event with no error key after the first byte", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(sseChunk("par"));
      res.end('event: error\ndata: {"type":"overloaded_error","message":"overloaded"}\n\n');
    });
    await boot();
    const text = await (await responses({ stream: true })).text();
    expect(eventTypes(text).at(-1)).toBe("response.failed");
    expect(text).toContain("overloaded");
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]);
    expect(beta.requests).toHaveLength(0);
  });

  it("falls back when a stream holds nothing but [DONE]", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.end("data: [DONE]\n\n");
    });
    beta.setHandler(BETA_SSE);
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(await response.text()).toContain('"delta":"from beta"');
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]));
  });

  it("falls back when a non-stream answer has no choices", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 200, { id: "x", object: "chat.completion", choices: [] }));
    await boot();
    const response = await responses({});
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    const json = (await response.json()) as { output: Array<{ content: Array<{ text: string }> }> };
    expect(json.output[0]?.content[0]?.text).toBe("from beta");
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]));
  });

  it("falls back when a JSON answer to a stream request is empty", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 200, { id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "stop" }] }));
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(await response.text()).toContain('"delta":"from beta"');
  });

  it("falls back when a JSON answer to a stream request reports an error next to choices", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 200, { choices: [{ index: 0, message: { role: "assistant", content: "partial" }, finish_reason: "error" }], error: { message: "boom" } }));
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    const text = await response.text();
    expect(text).toContain('"delta":"from beta"');
    expect(text).not.toContain("partial");
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]));
  });

  it("redacts keys from a mid-stream error the client sees", async () => {
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.write(sseChunk("par"));
      res.end('data: {"error":{"code":500,"message":"invalid key sk-alpha_api_key-secret-value"}}\n\n');
    });
    await boot();
    const text = await (await responses({ stream: true })).text();
    expect(eventTypes(text).at(-1)).toBe("response.failed");
    expect(text).not.toContain("sk-alpha_api_key-secret-value");
    expect(text).toContain("invalid key [redacted]");
  });

  it("leaves the chat-completions path as it was for a stream of only [DONE] and an empty JSON answer", async () => {
    alpha.setHandler((req, res) => {
      if (req.body.stream !== true) {
        replyJson(res, 200, { id: "x", object: "chat.completion", choices: [] });
        return;
      }
      sseHeaders(res);
      res.end("data: [DONE]\n\n");
    });
    await boot();
    const chat = (stream: boolean): Promise<Response> =>
      fetch(`${gateway.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ model: "coder", messages: [{ role: "user", content: "hi" }], stream }),
      });
    const streamed = await chat(true);
    expect(streamed.headers.get("x-freevibe-provider")).toBe("alpha");
    expect(await streamed.text()).toBe("data: [DONE]\n\n");
    const json = await chat(false);
    expect(json.headers.get("x-freevibe-provider")).toBe("alpha");
    expect(await json.json()).toMatchObject({ choices: [] });
    expect(beta.requests).toHaveLength(0);
  });


  it("ends a stream that opens with a role chunk and then holds no answer with response.failed", async () => {
    const role = `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })}\n\n`;
    const stop = `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`;
    alpha.setHandler((_req, res) => {
      sseHeaders(res);
      res.end(`${role}${stop}data: [DONE]\n\n`);
    });
    await boot();
    const text = await (await responses({ stream: true })).text();
    expect(eventTypes(text).at(-1)).toBe("response.failed");
    expect(eventTypes(text)).not.toContain("response.completed");
    expect(logs.some((line) => line.includes("alpha/alpha-coder ok"))).toBe(false);
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]);
    // Only a rate limit benches a model after the first byte: the retry may go to alpha again.
    await (await responses({ stream: true })).text();
    expect(alpha.requests).toHaveLength(2);
    expect(beta.requests).toHaveLength(0);
  });

  it("answers a JSON answer cut at the length limit with no visible text as incomplete, without a cooldown", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 200, LENGTH_CUT));
    await boot();
    const plain = await responses({ max_output_tokens: 16 });
    expect(plain.status).toBe(200);
    expect(plain.headers.get("x-freevibe-provider")).toBe("alpha");
    expect(await plain.json()).toMatchObject({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
    const streamed = await responses({ stream: true, max_output_tokens: 16 });
    expect(streamed.headers.get("x-freevibe-provider")).toBe("alpha");
    const text = await streamed.text();
    expect(eventTypes(text).at(-1)).toBe("response.completed");
    expect(text).toContain('"status":"incomplete"');
    expect(beta.requests).toHaveLength(0);
    expect(gateway.usage.today()).toEqual([expect.objectContaining({ provider: "alpha", ok: 2, failed: 0 })]);
  });

  it("reads the whole first data line before judging it, even when it arrives in two pieces", async () => {
    alpha.setHandler(splitSse("data: [DO", "NE]\n\n"));
    beta.setHandler(BETA_SSE);
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(await response.text()).toContain('"delta":"from beta"');
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, failed: 1 })]));
  });

  it("classifies a split first error frame by its whole data: a 429 is a rate limit", async () => {
    alpha.setHandler(splitSse('event: error\ndata: {"message":"slow', ' down","code":429}\n\n'));
    beta.setHandler(BETA_SSE);
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    await response.text();
    expect(gateway.usage.today()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "alpha", ok: 0, rateLimited: 1, failed: 0 })]));
  });

  it("falls back on a split in-band error line instead of sending it after the headers", async () => {
    alpha.setHandler(splitSse('data: {"error":{"code":500,', '"message":"boom"}}\n\n'));
    beta.setHandler(BETA_SSE);
    await boot();
    const response = await responses({ stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(await response.text()).toContain('"delta":"from beta"');
  });
});
