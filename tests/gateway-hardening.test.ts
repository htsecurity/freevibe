/**
 * Gateway hardening (web spec S1 part c):
 * - SC-6 / T-SEC-6: CORS headers for `allowedOrigins` only on `/v1` routes, decided after routing;
 *   never on `/`, fonts, `/health` or `/api`, and OPTIONS answers only there.
 * - GatewayOptions.usageSource replaces the module-wide setUsageSource (§0.2-3, R8), so two gateways
 *   in one process record their own source.
 * - F10: requestTimeout 120 s (it bounds receiving the request only), headersTimeout 30 s, and at most
 *   256 connections.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGateway, type GatewayOptions, type RunningGateway } from "../src/gateway/server.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

const TOKEN = "fv-local-test-token-0123456789";
const ALLOWED = "http://localhost:5173";

let alpha: MockUpstream;
let gateways: RunningGateway[] = [];
let dir: string;

async function boot(overrides: Partial<GatewayOptions> = {}): Promise<RunningGateway> {
  const gateway = await startGateway({
    catalog: testCatalog({ alpha: alpha.url, beta: alpha.url, gamma: alpha.url }),
    config: testConfig({ port: 0, allowedOrigins: [ALLOWED] }),
    keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY"),
    version: "test",
    log: () => undefined,
    dashboardHtml: "<html></html>",
    ...overrides,
  });
  gateways = [...gateways, gateway];
  return gateway;
}

beforeEach(async () => {
  alpha = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from alpha")));
  dir = await mkdtemp(join(tmpdir(), "fv-gw-hardening-"));
});

afterEach(async () => {
  await Promise.all(gateways.map((gateway) => gateway.close()));
  gateways = [];
  await alpha.close();
  await rm(dir, { recursive: true, force: true });
});

describe("CORS only on /v1 (SC-6, T-SEC-6)", () => {
  it("an allowed origin gets no CORS header on GET /, /health, /api/status or a font", async () => {
    const gateway = await boot();
    const base = `http://127.0.0.1:${gateway.port}`;
    for (const path of ["/", "/index.html", "/health", "/api/status", "/assets/fonts/nope.woff2"]) {
      const response = await fetch(`${base}${path}`, { headers: { origin: ALLOWED, authorization: `Bearer ${TOKEN}` } });
      await response.arrayBuffer();
      expect(response.headers.get("access-control-allow-origin"), path).toBeNull();
    }
  });

  it("answers OPTIONS only on /v1 routes", async () => {
    const gateway = await boot();
    const base = `http://127.0.0.1:${gateway.port}`;
    for (const path of ["/", "/health", "/api/status", "/v1x"]) {
      const response = await fetch(`${base}${path}`, { method: "OPTIONS", headers: { origin: ALLOWED } });
      expect(response.status, path).toBe(403);
      expect(response.headers.get("access-control-allow-origin"), path).toBeNull();
    }
    const preflight = await fetch(`${base}/v1/chat/completions`, { method: "OPTIONS", headers: { origin: ALLOWED } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ALLOWED);
  });

  it("keeps CORS on /v1 answers for the allowed origin", async () => {
    const gateway = await boot();
    const response = await fetch(`http://127.0.0.1:${gateway.port}/v1/models`, { headers: { origin: ALLOWED, authorization: `Bearer ${TOKEN}` } });
    await response.arrayBuffer();
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ALLOWED);
    const chat = await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`, {
      method: "POST",
      headers: { origin: ALLOWED, authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "freevibe/coder", messages: [{ role: "user", content: "hi" }] }),
    });
    await chat.arrayBuffer();
    expect(chat.headers.get("access-control-allow-origin")).toBe(ALLOWED);
  });
});

describe("usage source per gateway (§0.2-3)", () => {
  async function sources(): Promise<string[]> {
    const files = await readdir(join(dir, "usage"));
    const lines = (await Promise.all(files.map((file) => readFile(join(dir, "usage", file), "utf8")))).join("").trim().split("\n");
    return lines.map((line) => (JSON.parse(line) as { src: string }).src).sort();
  }

  it("two gateways in one process record their own source", async () => {
    const app = await boot({ usagePath: join(dir, "usage.json"), usageSource: "app" });
    const daemon = await boot({ usagePath: join(dir, "usage.json") });
    for (const gateway of [app, daemon]) {
      const response = await fetch(`${gateway.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "freevibe/coder", messages: [{ role: "user", content: "hi" }] }),
      });
      await response.arrayBuffer();
      await gateway.usage.flush();
    }
    expect(await sources()).toEqual(["app", "daemon"]);
  });

  it("no module-wide usage source remains (R8)", async () => {
    const usage = await import("../src/gateway/usage.js");
    expect("setUsageSource" in usage).toBe(false);
    const text = await readFile(new URL("../src/gateway/usage.ts", import.meta.url), "utf8");
    expect(text).not.toMatch(/^let usageSource/mu);
  });
});

describe("server limits (F10)", () => {
  it("bounds receiving a request to 120 s, headers to 30 s and connections to 256", async () => {
    const gateway = await boot();
    expect(gateway.server.requestTimeout).toBe(120_000);
    expect(gateway.server.headersTimeout).toBe(30_000);
    expect(gateway.server.maxConnections).toBe(256);
  });
});
