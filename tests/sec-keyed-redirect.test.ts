/**
 * T-SEC-REDIRECT (web spec SC-25, F12): a request that carries a provider key never follows a redirect.
 * Two local servers: A answers 302 or 307 to B on another port; B must receive no request at all, so
 * neither `x-api-key` nor `Authorization` reaches it. Real `fetch`, no fetchImpl, as `serve` uses.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catalogSchema, type Provider } from "../src/catalog/schema.js";
import { sendChat } from "../src/gateway/upstream.js";
import { fetchModelList } from "../src/providers/probe.js";
import { testCatalog } from "./helpers/fixtures.js";

const KEY = "sk-test-redirect-0000000000000000";

interface Listener {
  readonly url: string;
  readonly seen: IncomingMessage["headers"][];
  readonly close: () => Promise<void>;
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Listener> {
  const seen: IncomingMessage["headers"][] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req.headers);
    req.resume();
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

let b: Listener;
let a: Listener;
let status = 302;

beforeEach(async () => {
  b = await listen((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); });
  a = await listen((req, res) => { res.writeHead(status, { location: `${b.url}${req.url ?? "/"}` }); res.end(); });
});

afterEach(async () => {
  await a.close();
  await b.close();
});

function provider(protocol: "openai" | "anthropic"): Provider {
  const base = testCatalog({ alpha: `${a.url}/v1`, beta: `${a.url}/v1` }).providers.find((item) => item.id === "alpha") as Provider;
  return catalogSchema.shape.providers.element.parse({ ...base, protocol });
}

describe.each([302, 307])("a keyed request answered %i", (code) => {
  beforeEach(() => { status = code; });

  it.each(["openai", "anthropic"] as const)("upstream chat (%s) never reaches the redirect target", async (protocol) => {
    const target = { provider: provider(protocol), model: "alpha-coder", baseUrl: `${a.url}/v1`, apiKey: KEY };
    const body = { messages: [{ role: "user", content: "hi" }] };
    await expect(sendChat(target, body, { clientSignal: new AbortController().signal, fetchImpl: (url, init) => fetch(url, init), headersTimeoutMs: 3_000 })).rejects.toThrow();
    expect(a.seen).toHaveLength(1);
    expect(b.seen).toHaveLength(0);
  });

  it("the model-list probe never reaches the redirect target", async () => {
    const result = await fetchModelList(provider("openai"), { baseUrl: `${a.url}/v1`, apiKey: KEY });
    expect(result.ok).toBe(false);
    expect(result.error ?? "").not.toContain(KEY);
    expect(a.seen).toHaveLength(1);
    expect(b.seen).toHaveLength(0);
  });
});
