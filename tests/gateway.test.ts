import { request } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import {
  chatJson,
  keysFor,
  replyJson,
  sseChunk,
  startMockUpstream,
  testCatalog,
  testConfig,
  type MockUpstream,
} from "./helpers/fixtures.js";

const TOKEN = "fv-local-test-token-0123456789";

let alpha: MockUpstream;
let beta: MockUpstream;
let gamma: MockUpstream;
let gateway: RunningGateway;
let logs: string[];

async function boot(overrides: Parameters<typeof testConfig>[0] = {}, keys = keysFor("ALPHA_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY")): Promise<void> {
  logs = [];
  gateway = await startGateway({
    catalog: testCatalog({ alpha: alpha.url, beta: beta.url, gamma: gamma.url }),
    config: testConfig({ port: 0, ...overrides }),
    keys,
    version: "test",
    log: (line) => logs.push(line),
    headersTimeoutMs: 400,
    firstDataTimeoutMs: 300,
    dashboardHtml: '<html><head><!--fv:meta--><script type="module" src="/app/static/{{V}}/boot.js"></script></head></html>',
  });
}

function chat(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${gateway.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], ...body }),
  });
}

function rawGet(path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: gateway.port, path, method: "GET", headers }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeEach(async () => {
  alpha = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from alpha")));
  beta = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from beta")));
  gamma = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from gamma")));
});

afterEach(async () => {
  await gateway?.close();
  await Promise.all([alpha.close(), beta.close(), gamma.close()]);
});

describe("chat routing", () => {
  it("sends the request to the first provider with the real model and key", async () => {
    await boot();
    const response = await chat({ model: "freevibe/coder", temperature: 0.2, tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }] });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-freevibe-provider")).toBe("alpha");
    const json = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    expect(json.choices[0]?.message.content).toBe("from alpha");
    const sent = alpha.requests[0];
    expect(sent?.path).toBe("/v1/chat/completions");
    expect(sent?.headers.authorization).toBe("Bearer sk-alpha_api_key-secret-value");
    expect(sent?.body).toMatchObject({ model: "alpha-coder", temperature: 0.2 });
    expect(sent?.body.tools).toEqual([{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }]);
  });

  it("falls back on 429 and benches the limited model using Retry-After", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 429, { error: { message: "rate limited" } }, { "retry-after": "120" }));
    await boot();
    const first = await chat({ model: "freevibe/coder" });
    expect(first.headers.get("x-freevibe-provider")).toBe("beta");
    expect(first.headers.get("x-freevibe-attempt")).toBe("2");

    const second = await chat({ model: "freevibe/coder" });
    expect(second.headers.get("x-freevibe-provider")).toBe("beta");
    expect(alpha.requests).toHaveLength(1);
    const benched = gateway.cooldowns.active();
    expect(benched).toEqual([expect.objectContaining({ key: "m:alpha/alpha-coder", reason: "rate_limited" })]);
  });

  it("falls back on 5xx, auth errors and timeouts", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 503, { error: { message: "overloaded" } }));
    beta.setHandler(() => {
      /* never answers: hits the headers timeout */
    });
    await boot();
    const response = await chat({ model: "freevibe/coder" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-freevibe-provider")).toBe("gamma");
    const reasons = gateway.cooldowns.active().map((entry) => entry.reason).sort();
    expect(reasons).toEqual(["timeout", "upstream"]);
  });

  it("benches the whole provider when its rate limit is shared across models", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 401, { error: { message: "bad key" } }));
    beta.setHandler((_req, res) => replyJson(res, 500, {}));
    gamma.setHandler((_req, res) => replyJson(res, 429, { error: { message: "free-models-per-day" } }));
    await boot();
    const response = await chat({ model: "freevibe/coder" });
    expect(response.status).toBe(502);
    const keys = gateway.cooldowns.active().map((entry) => entry.key).sort();
    expect(keys).toEqual(["m:beta/beta-coder", "p:alpha", "p:gamma"]);
  });

  it("benches only the model when its connection drops mid-request, so the provider's next model is still tried", async () => {
    alpha.setHandler((req, res) => {
      if (req.body.model === "slow-model") res.socket?.destroy();
      else replyJson(res, 200, chatJson("from alpha's other model"));
    });
    await boot({ routes: { "freevibe/coder": [{ provider: "alpha", model: "slow-model" }, { provider: "alpha", model: "alpha-coder" }] } });
    const response = await chat({ model: "freevibe/coder" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-freevibe-model")).toBe("alpha-coder");
    expect(gateway.cooldowns.active()).toEqual([expect.objectContaining({ key: "m:alpha/slow-model", reason: "network" })]);
  });

  it("benches the whole provider when it cannot be reached at all", async () => {
    const closed = await startMockUpstream(() => undefined);
    await closed.close();
    const unreachable = testCatalog({ alpha: closed.url, beta: beta.url, gamma: gamma.url });
    logs = [];
    gateway = await startGateway({ catalog: unreachable, config: testConfig({ port: 0 }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY"), version: "test", log: (line) => logs.push(line), headersTimeoutMs: 400 });
    const response = await chat({ model: "freevibe/coder" });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(gateway.cooldowns.active()).toEqual([expect.objectContaining({ key: "p:alpha", reason: "network" })]);
  });

  it("answers 429 with Retry-After when every provider is rate limited", async () => {
    for (const mock of [alpha, beta, gamma]) {
      mock.setHandler((_req, res) => replyJson(res, 429, { error: { message: "slow down" } }, { "retry-after": "30" }));
    }
    await boot();
    const response = await chat({ model: "freevibe/coder" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    const json = (await response.json()) as { error: { code: string; attempts: unknown[] } };
    expect(json.error.code).toBe("all_providers_rate_limited");
    expect(json.error.attempts).toHaveLength(3);

    const again = await chat({ model: "freevibe/coder" });
    expect(again.status).toBe(429);
    expect(alpha.requests).toHaveLength(1);
  });

  it("passes a 400 through when every provider rejects the request itself", async () => {
    for (const mock of [alpha, beta, gamma]) {
      mock.setHandler((_req, res) => replyJson(res, 400, { error: { message: "messages: invalid role" } }));
    }
    await boot();
    const response = await chat({ model: "freevibe/coder" });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("invalid role");
    expect(gateway.cooldowns.active()).toEqual([]);
  });

  it("treats a 200 that only contains an error as a failure", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 200, { error: { code: 429, message: "Provider returned error" } }));
    await boot();
    const response = await chat({ model: "freevibe/coder" });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
  });

  it("removes request fields a provider rejects", async () => {
    await boot({}, keysFor("BETA_API_KEY"));
    await chat({ model: "freevibe/coder", parallel_tool_calls: true, top_p: 0.9 });
    expect(beta.requests[0]?.body).not.toHaveProperty("parallel_tool_calls");
    expect(beta.requests[0]?.body).toHaveProperty("top_p", 0.9);
  });

  it("never leaks provider keys in error messages", async () => {
    alpha.setHandler((req, res) => replyJson(res, 401, { error: { message: `invalid key ${String(req.headers.authorization)}` } }));
    await boot({}, keysFor("ALPHA_API_KEY"));
    const response = await chat({ model: "freevibe/coder" });
    const text = await response.text();
    expect(text).not.toContain("sk-alpha_api_key-secret-value");
    expect(text).toContain("[redacted]");
  });

  it("records usage per provider and model", async () => {
    await boot();
    await chat({ model: "freevibe/coder" });
    expect(gateway.usage.today()).toEqual([
      expect.objectContaining({ provider: "alpha", model: "alpha-coder", requests: 1, ok: 1, promptTokens: 7, completionTokens: 3 }),
    ]);
  });
});

describe("streaming", () => {
  it("streams server-sent events through unchanged", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": keep-alive\n\n");
      res.write(sseChunk("Hel"));
      res.write(sseChunk("lo"));
      res.end("data: [DONE]\n\n");
    });
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text).toContain('"content":"Hel"');
    expect(text).toContain('"content":"lo"');
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
  });

  it("falls back when the stream starts with an error event", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": OPENROUTER PROCESSING\n\n");
      res.end(`data: ${JSON.stringify({ error: { code: 429, message: "upstream rate limit" } })}\n\n`);
    });
    beta.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(await response.text()).toContain("from beta");
  });

  it("re-wraps a JSON answer as SSE when the provider ignores stream: true", async () => {
    alpha.setHandler((_req, res) =>
      replyJson(res, 200, {
        ...chatJson(""),
        choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "ls", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
      }),
    );
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    const first = JSON.parse(text.split("\n")[0]?.slice(6) ?? "{}") as { choices: Array<{ delta: { tool_calls: Array<{ index: number; id: string }> }; finish_reason: string }> };
    expect(first.choices[0]?.delta.tool_calls[0]).toMatchObject({ index: 0, id: "call_1" });
    expect(first.choices[0]?.finish_reason).toBe("tool_calls");
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
  });

  it("falls back when a stream only sends keep-alive comments (a queued request)", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": PROCESSING\n\n");
      const keepAlive = setInterval(() => res.write(": PROCESSING\n\n"), 50);
      res.on("close", () => clearInterval(keepAlive));
    });
    beta.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(await response.text()).toContain("from beta");
    expect(gateway.cooldowns.active()).toEqual([expect.objectContaining({ key: "m:alpha/alpha-coder", reason: "timeout" })]);
  });

  it("a patient request waits through keep-alive comments past the first-data limit, and the field never reaches the provider", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": PROCESSING\n\n");
      const keepAlive = setInterval(() => res.write(": PROCESSING\n\n"), 50);
      const answer = setTimeout(() => {
        clearInterval(keepAlive);
        res.end(`${sseChunk("from alpha")}data: [DONE]\n\n`);
      }, 1_000);
      res.on("close", () => {
        clearInterval(keepAlive);
        clearTimeout(answer);
      });
    });
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true, freevibe_patient: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("alpha");
    expect(await response.text()).toContain("from alpha");
    expect(alpha.requests[0]?.body).not.toHaveProperty("freevibe_patient");
    expect(beta.requests).toHaveLength(0);
  });

  it("a patient request still moves on after the first-data limit when the provider sends nothing at all", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
    });
    beta.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true, freevibe_patient: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
    expect(gateway.cooldowns.active()).toEqual([expect.objectContaining({ key: "m:alpha/alpha-coder", reason: "timeout" })]);
  });

  it("falls back when a stream ends without any data", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(": nothing\n\n");
    });
    beta.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${sseChunk("from beta")}data: [DONE]\n\n`);
    });
    await boot();
    const response = await chat({ model: "freevibe/coder", stream: true });
    expect(response.headers.get("x-freevibe-provider")).toBe("beta");
  });
});

describe("security", () => {
  it("rejects requests without the local token", async () => {
    await boot();
    const response = await fetch(`${gateway.baseUrl}/models`);
    expect(response.status).toBe(401);
  });

  it("accepts the token as x-api-key too", async () => {
    await boot();
    const response = await fetch(`${gateway.baseUrl}/models`, { headers: { "x-api-key": TOKEN } });
    expect(response.status).toBe(200);
  });

  it("rejects a foreign Host header (DNS rebinding)", async () => {
    await boot();
    const response = await rawGet("/health", { host: `evil.example:${gateway.port}` });
    expect(response.status).toBe(421);
  });

  it("rejects browser requests from other websites", async () => {
    await boot();
    const response = await chat({ model: "freevibe/coder" }, { origin: "https://evil.example" });
    expect(response.status).toBe(403);
    expect(alpha.requests).toHaveLength(0);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("allows an origin the user listed, with CORS for that origin only", async () => {
    await boot({ allowedOrigins: ["http://localhost:5173"] });
    const preflight = await fetch(`${gateway.baseUrl}/chat/completions`, { method: "OPTIONS", headers: { origin: "http://localhost:5173" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });

  it("serves the shell with the token when no app plane is mounted, under the SC-7 CSP", async () => {
    await boot();
    const response = await fetch(`http://127.0.0.1:${gateway.port}/`);
    const html = await response.text();
    expect(html).toContain(`<meta name="fv-gateway-token" content="${TOKEN}">`);
    expect(html).not.toContain("{{");
    expect(html).toMatch(/src="\/app\/static\/[A-Za-z0-9_-]{22}\/boot\.js"/);
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("require-trusted-types-for 'script'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("validates the request body", async () => {
    await boot();
    const response = await fetch(`${gateway.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "freevibe/coder" }),
    });
    expect(response.status).toBe(400);
  });
});

describe("models and status", () => {
  it("lists aliases and direct models of ready providers", async () => {
    await boot({}, keysFor("BETA_API_KEY"));
    const response = await fetch(`${gateway.baseUrl}/models`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const json = (await response.json()) as { data: Array<{ id: string }> };
    const ids = json.data.map((item) => item.id);
    expect(ids).toContain("freevibe/coder");
    expect(ids).toContain("beta/beta-coder");
    expect(ids).not.toContain("alpha/alpha-coder");
  });

  it("reports provider readiness and benches without exposing keys", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 429, {}, { "retry-after": "60" }));
    await boot();
    await chat({ model: "freevibe/coder" });
    const response = await fetch(`http://127.0.0.1:${gateway.port}/api/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const text = await response.text();
    expect(text).not.toContain("secret-value");
    const status = JSON.parse(text) as { providers: Array<{ id: string; available: boolean; benched: unknown[] }> };
    const alphaStatus = status.providers.find((provider) => provider.id === "alpha");
    expect(alphaStatus?.available).toBe(true);
    expect(alphaStatus?.benched).toHaveLength(1);
  });
});
