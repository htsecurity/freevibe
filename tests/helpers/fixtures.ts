import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { catalogSchema, type Catalog } from "../../src/catalog/schema.js";
import { userConfigSchema, type UserConfig } from "../../src/lib/config.js";

const text = (en: string): { en: string; es: string } => ({ en, es: en });

export interface MockRequest {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

export type MockHandler = (req: MockRequest, res: ServerResponse) => void | Promise<void>;

export interface MockUpstream {
  url: string;
  requests: MockRequest[];
  setHandler: (handler: MockHandler) => void;
  close: () => Promise<void>;
}

/** A fake OpenAI-compatible provider that records every request it gets. */
export async function startMockUpstream(handler: MockHandler): Promise<MockUpstream> {
  let current = handler;
  const requests: MockRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const record = { path: req.url ?? "/", headers: req.headers, body };
      requests.push(record);
      void Promise.resolve(current(record, res)).catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    setHandler: (next) => {
      current = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export function chatJson(content: string, model = "mock"): Record<string, unknown> {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 0,
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
  };
}

export function replyJson(res: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(payload));
}

export function sseChunk(content: string): string {
  return `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content } }] })}\n\n`;
}

/** Catalog with three cloud providers (alpha, beta, gamma) and a local one, all pointing at mocks. */
export function testCatalog(urls: { alpha: string; beta: string; gamma?: string; local?: string }): Catalog {
  const provider = (id: string, baseUrl: string, rank: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    name: id.toUpperCase(),
    kind: "cloud",
    baseUrl,
    keyEnv: `${id.toUpperCase()}_API_KEY`,
    urls: { signup: "https://example.com/signup", keys: "https://example.com/keys", docs: "https://example.com/docs" },
    models: [{ id: `${id}-coder`, tags: ["coder"] }],
    summary: text(`${id} free tier`),
    limits: text("10 RPM"),
    requiresCard: "no",
    requiresPhone: "no",
    privacy: { trainsOnFreeTier: "unknown", note: text("unknown") },
    rank,
    sources: ["https://example.com/limits"],
    verifiedAt: "2026-12-03",
    confidence: "high",
    ...extra,
  });
  return catalogSchema.parse({
    version: 1,
    verifiedAt: "2026-12-03",
    providers: [
      provider("alpha", urls.alpha, 1),
      provider("beta", urls.beta, 2, { dropParams: ["parallel_tool_calls"] }),
      provider("gamma", urls.gamma ?? "http://127.0.0.1:9/v1", 3, { rateLimitScope: "provider" }),
      {
        ...provider("local", urls.local ?? "http://127.0.0.1:9/v1", 9),
        kind: "local",
        keyEnv: undefined,
        models: [],
      },
      provider("cf", "https://api.example.com/accounts/{CF_ACCOUNT_ID}/ai/v1", 5, {
        extraEnv: [{ name: "CF_ACCOUNT_ID", label: text("Account id"), secret: false }],
      }),
    ],
    routes: [
      {
        alias: "freevibe/coder",
        description: text("Best free coder"),
        candidates: [
          { provider: "alpha", model: "alpha-coder" },
          { provider: "beta", model: "beta-coder" },
          { provider: "gamma", model: "gamma-coder" },
          { provider: "local", model: "@local" },
        ],
      },
      {
        alias: "freevibe/local",
        description: text("Local only"),
        candidates: [{ provider: "local", model: "@local" }],
      },
    ],
    tools: [],
    services: [],
    localModels: [],
  });
}

/** Validated config; `port` may be 0 (random free port) for tests, which the schema forbids. */
export function testConfig(overrides: Partial<UserConfig> = {}): UserConfig {
  const { port, ...rest } = overrides;
  const base = userConfigSchema.parse({ token: "fv-local-test-token-0123456789", ...rest });
  return port === undefined ? base : { ...base, port };
}

export function keysFor(...names: string[]): Record<string, { value: string; source: "file" }> {
  return Object.fromEntries(names.map((name) => [name, { value: `sk-${name.toLowerCase()}-secret-value`, source: "file" as const }]));
}
