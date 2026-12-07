import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createWebFetchTool, type HostLookup, type WebHostPolicy } from "../src/agent/tools/web.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor = await createHostExecutor({ root: mkdtempSync(join(tmpdir(), "fv-web-")), providerEnvNames: [], secretValues: [] });
const context: HostToolContext = {
  root: executor.root,
  signal: new AbortController().signal,
  mode: "ask",
  outBudgetChars: 20_000,
  redactor,
  executor,
};

/** These tests are about addresses, not hosts: every host is approved (web-fetch-hosts.test.ts covers approval). */
const ANY_HOST: WebHostPolicy = { permits: () => true };

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "content-type": "text/html", ...headers } });
}

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

/** A fetch that answers from a URL → response table and records what was requested. */
function scripted(table: Record<string, () => Response>): { readonly fetchImpl: typeof fetch; readonly calls: string[]; readonly redirectModes: (string | undefined)[] } {
  const calls: string[] = [];
  const redirectModes: (string | undefined)[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    redirectModes.push(init?.redirect);
    const answer = table[url];
    return answer ? answer() : html("not found", 404);
  }) as typeof fetch;
  return { fetchImpl, calls, redirectModes };
}

describe("web_fetch only reaches public addresses (SSRF)", () => {
  it("refuses a redirect from a public page to a loopback address", async () => {
    const { fetchImpl, calls, redirectModes } = scripted({
      "https://example.com/start": () => redirect("http://127.0.0.1:4141/api/keys"),
    });
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl, lookup: publicLookup });
    const result = await tool.execute({ url: "https://example.com/start" }, context);
    expect(result.ok).toBe(false);
    expect(result.content).toMatch(/private|local/i);
    expect(calls).toEqual(["https://example.com/start"]);
    // The platform must never follow a redirect on its own.
    expect(redirectModes).toEqual(["manual"]);
  });

  it("refuses IPv4-mapped IPv6 and other private literals before any request", async () => {
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl: scripted({}).fetchImpl, lookup: publicLookup });
    for (const url of [
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[::ffff:a9fe:a9fe]/latest/meta-data/",
      "http://[64:ff9b::7f00:1]/",
      "http://0.0.0.0:4141/",
      "http://2130706433/",
      "http://[fe90::1]/",
      "http://198.18.0.1/",
    ]) {
      const prepared = await tool.prepare({ url }, context, { provider: "test", model: "test" });
      expect(prepared.refusal, url).toBeDefined();
    }
  });

  it("still allows public IP literals, including IPv6 (a mapped one is refused even when public: tests/web-fetch-private-ranges.test.ts)", async () => {
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl: scripted({}).fetchImpl, lookup: publicLookup });
    for (const url of ["https://[2606:4700:4700::1111]/", "https://1.1.1.1/", "https://example.com/"]) {
      const prepared = await tool.prepare({ url }, context, { provider: "test", model: "test" });
      expect(prepared.refusal, url).toBeUndefined();
    }
  });

  it("refuses a public-looking host name that resolves to a private address", async () => {
    const { fetchImpl, calls } = scripted({ "https://internal.example.com/": () => html("secret") });
    const lookup: HostLookup = async () => [{ address: "10.0.0.5", family: 4 }];
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl, lookup });
    const result = await tool.execute({ url: "https://internal.example.com/" }, context);
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("follows public redirects and returns the page text", async () => {
    const { fetchImpl, calls } = scripted({
      "https://example.com/old": () => redirect("/new", 301),
      "https://example.com/new": () => html("<main><h1>Docs</h1><p>Hello</p></main>"),
    });
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl, lookup: publicLookup });
    const result = await tool.execute({ url: "https://example.com/old" }, context);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("Hello");
    expect(calls).toEqual(["https://example.com/old", "https://example.com/new"]);
  });

  it("stops after too many redirects", async () => {
    const table: Record<string, () => Response> = {};
    for (let i = 0; i < 10; i += 1) table[`https://example.com/${i}`] = () => redirect(`https://example.com/${i + 1}`);
    const { fetchImpl, calls } = scripted(table);
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl, lookup: publicLookup });
    const result = await tool.execute({ url: "https://example.com/0" }, context);
    expect(result.ok).toBe(false);
    expect(calls.length).toBeLessThanOrEqual(6);
  });
});
