/**
 * Documentation hosts are reached unasked, so their requests never cross the network in clear text:
 * an http:// URL to one (first request or redirect hop) is sent over https. Hosts the user allowed
 * themselves keep the scheme they were given.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createWebFetchTool, type HostLookup } from "../src/agent/tools/web.js";
import { isDocsHost } from "../src/agent/tools/web-hosts.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor = await createHostExecutor({ root: mkdtempSync(join(tmpdir(), "fv-web-https-")), providerEnvNames: [], secretValues: [] });
const context: HostToolContext = { root: executor.root, signal: new AbortController().signal, mode: "ask", outBudgetChars: 20_000, redactor, executor };
const ORIGIN = { provider: "alpha", model: "alpha-coder" } as const;
const publicLookup: HostLookup = async () => [{ address: "151.101.0.223", family: 4 }];

function scripted(table: Record<string, () => Response>): { readonly fetchImpl: typeof fetch; readonly calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const answer = table[url];
    return answer ? answer() : new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("web_fetch to documentation hosts uses https", () => {
  it("an http:// docs URL (and an arbitrary subdomain) is fetched over https, with no card", async () => {
    const { fetchImpl, calls } = scripted({});
    const tool = createWebFetchTool({ fetchImpl, lookup: publicLookup, hosts: { permits: isDocsHost } });
    for (const url of ["http://docs.python.org/3/?d=AWS_SECRET_ACCESS_KEY%3Dabc123", "http://anything.pypi.org/x?d=secret"]) {
      const prepared = await tool.prepare({ url }, context, ORIGIN);
      expect(prepared.permission).toBeUndefined();
      expect((await tool.execute(prepared.args, context)).ok).toBe(true);
    }
    expect(calls).toEqual(["https://docs.python.org/3/?d=AWS_SECRET_ACCESS_KEY%3Dabc123", "https://anything.pypi.org/x?d=secret"]);
  });

  it("a redirect hop to http:// on a docs host is followed over https", async () => {
    const { fetchImpl, calls } = scripted({
      "https://nodejs.org/api/": () => new Response(null, { status: 302, headers: { location: "http://x.pypi.org/simple/?d=secret" } }),
    });
    const tool = createWebFetchTool({ fetchImpl, lookup: publicLookup, hosts: { permits: isDocsHost } });
    const result = await tool.execute({ url: "https://nodejs.org/api/" }, context);
    expect(result.ok).toBe(true);
    expect(calls).toEqual(["https://nodejs.org/api/", "https://x.pypi.org/simple/?d=secret"]);
    expect(calls.every((url) => url.startsWith("https:"))).toBe(true);
  });

  it("a host the user allowed keeps plain http", async () => {
    const { fetchImpl, calls } = scripted({});
    const tool = createWebFetchTool({ fetchImpl, lookup: publicLookup, hosts: { permits: () => true } });
    expect((await tool.execute({ url: "http://intranet-docs.example.com/page" }, context)).ok).toBe(true);
    expect(calls).toEqual(["http://intranet-docs.example.com/page"]);
  });
});
