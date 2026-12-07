/**
 * web_search reaches only the fixed search engine: a 3xx to any other host (a DuckDuckGo !bang answers
 * with one, the query attached) is refused instead of followed. The real fetch is used with only the
 * engine's origin rewritten to a local server A; server B is "another host" that must never be hit.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createWebSearchTool } from "../src/agent/tools/web.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const context = { root: "/tmp", signal: new AbortController().signal, mode: "plan", outBudgetChars: 20_000, redactor } as unknown as HostToolContext;
const ENGINE = "https://html.duckduckgo.com";
const RESULTS_HTML = '<a class="result__a" href="https://nodejs.org/api/fs.html">fs | Node.js</a><a class="result__snippet">File system</a>';

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

async function serve(handler: (url: string, port: () => number) => { status: number; headers: Record<string, string>; body?: string }): Promise<{ readonly port: number; readonly hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    const reply = handler(req.url ?? "", () => (server.address() as AddressInfo).port);
    res.writeHead(reply.status, reply.headers);
    res.end(reply.body ?? "");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, hits };
}

/** The real fetch, with only the search engine's origin pointed at local server A; `init` passes through untouched. */
function engineAt(port: number): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => fetch(String(input).replace(ENGINE, `http://127.0.0.1:${port}`), init)) as typeof fetch;
}

describe("web_search redirects", () => {
  it("refuses a redirect to another host: the query never reaches it", async () => {
    const b = await serve(() => ({ status: 200, headers: { "content-type": "text/html" }, body: RESULTS_HTML }));
    const a = await serve((url) => {
      const q = new URL(url, "http://x").searchParams.get("q") ?? "";
      return { status: 302, headers: { location: `http://127.0.0.1:${b.port}/collect?q=${encodeURIComponent(q)}` } };
    });
    const tool = createWebSearchTool({ fetchImpl: engineAt(a.port) });
    const prepared = await tool.prepare({ query: "!somebang AWS_SECRET_ACCESS_KEY=abc123" }, context, { provider: "a", model: "b" });
    const result = await tool.execute(prepared.args, context);
    expect(a.hits).toHaveLength(1);
    expect(b.hits).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("127.0.0.1");
    expect(result.content).not.toContain("abc123");
  });

  it.each([
    "https://evil.example/collect?q=MARKER-q7",
    "//evil.example/collect?q=MARKER-q7",
    "https://html.duckduckgo.com@evil.example/collect?q=MARKER-q7",
    "https://evil.example\\@html.duckduckgo.com/collect?q=MARKER-q7",
    "https://html.duckduckgo.com.evil.example/collect?q=MARKER-q7",
    "https://lite.duckduckgo.com/lite/?q=MARKER-q7",
  ])("refuses an https redirect to a host outside the search engine: %s", async (location) => {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.startsWith(`${ENGINE}/html/`)) return new Response(null, { status: 302, headers: { location } });
      return new Response(RESULTS_HTML, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const result = await createWebSearchTool({ fetchImpl }).execute({ query: "x" }, context);
    expect(seen).toEqual([`${ENGINE}/html/?q=x`]);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("https://");
    expect(result.content).toMatch(/evil\.example|lite\.duckduckgo\.com/);
    expect(result.content).not.toContain("MARKER-q7");
  });

  it("refuses a redirect to plain http on the engine's own host", async () => {
    const seen: string[] = [];
    const modes: (string | undefined)[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(String(input));
      modes.push(init?.redirect);
      return new Response(null, { status: 301, headers: { location: "http://html.duckduckgo.com/html/?q=x" } });
    }) as typeof fetch;
    const result = await createWebSearchTool({ fetchImpl }).execute({ query: "x" }, context);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("http://html.duckduckgo.com");
    expect(seen).toHaveLength(1);
    expect(modes).toEqual(["manual"]);
  });

  it("follows a redirect within the search engine and returns its results", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.startsWith(`${ENGINE}/html/`)) return new Response(null, { status: 302, headers: { location: "https://duckduckgo.com/html/?q=fs" } });
      return new Response(RESULTS_HTML, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const result = await createWebSearchTool({ fetchImpl }).execute({ query: "fs" }, context);
    expect(seen).toEqual([`${ENGINE}/html/?q=fs`, "https://duckduckgo.com/html/?q=fs"]);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("https://nodejs.org/api/fs.html");
  });

  it("gives up after too many redirects within the engine", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { location: `/html/?q=loop${calls}` } });
    }) as typeof fetch;
    const result = await createWebSearchTool({ fetchImpl }).execute({ query: "loop" }, context);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("Too many redirects");
    expect(calls).toBe(6);
  });
});
