/**
 * Review D-R3-1: web_fetch tells its host policy (`onBlocked`) whenever it refuses a fetch because the
 * target is a local or private address or not http(s): the first URL, a redirect hop, a DNS answer, or
 * the pinned socket's own lookup (rebinding). -p counts that as a refused action (exit 3). A malformed
 * URL or a host that does not resolve is a plain failure, not a block.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createWebFetchTool, type HostLookup, type WebHostPolicy } from "../src/agent/tools/web.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor = await createHostExecutor({ root: mkdtempSync(join(tmpdir(), "fv-web-blocked-")), providerEnvNames: [], secretValues: [] });
const context: HostToolContext = { root: executor.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 20_000, redactor, executor };
const ORIGIN = { provider: "test", model: "test" } as const;

function counting(): { readonly policy: WebHostPolicy; readonly blocked: () => number } {
  let count = 0;
  return { policy: { permits: () => true, onBlocked: () => { count += 1; } }, blocked: () => count };
}

function scripted(table: Record<string, () => Response>): { readonly fetchImpl: typeof fetch; readonly calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const answer = table[url];
    return answer ? answer() : new Response("page", { status: 200, headers: { "content-type": "text/plain" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const redirect = (location: string): Response => new Response(null, { status: 302, headers: { location } });

describe("web_fetch reports a blocked target to its host policy", () => {
  it("at prepare: private, loopback, link-local and non-http URLs", async () => {
    for (const url of ["http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://localhost:3000/", "http://[::1]/", "file:///etc/passwd", "ftp://example.com/x"]) {
      const { policy, blocked } = counting();
      const tool = createWebFetchTool({ hosts: policy, fetchImpl: scripted({}).fetchImpl, lookup: publicLookup });
      const prepared = await tool.prepare({ url }, context, ORIGIN);
      expect(prepared.refusal, url).toBeDefined();
      expect(blocked(), url).toBe(1);
    }
  });

  it("offline too: a blocked target is reported before the offline refusal; a public one is not", async () => {
    const { policy, blocked } = counting();
    const tool = createWebFetchTool({ hosts: policy, enabled: () => false, fetchImpl: scripted({}).fetchImpl, lookup: publicLookup });
    expect((await tool.prepare({ url: "http://10.0.0.1/" }, context, ORIGIN)).refusal).toMatch(/local or private/);
    expect(blocked()).toBe(1);
    expect((await tool.prepare({ url: "https://example.com/" }, context, ORIGIN)).refusal).toMatch(/offline/);
    expect(blocked()).toBe(1);
  });

  it("on a redirect hop to a private address or a non-http scheme", async () => {
    for (const location of ["http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:4141/api/keys", "file:///etc/passwd"]) {
      const { policy, blocked } = counting();
      const { fetchImpl, calls } = scripted({ "https://example.com/go": () => redirect(location) });
      const tool = createWebFetchTool({ hosts: policy, fetchImpl, lookup: publicLookup });
      const result = await tool.execute({ url: "https://example.com/go" }, context);
      expect(result.ok, location).toBe(false);
      expect(calls, location).toEqual(["https://example.com/go"]);
      expect(blocked(), location).toBe(1);
    }
  });

  it("when the host name resolves to a private address", async () => {
    const { policy, blocked } = counting();
    const { fetchImpl, calls } = scripted({});
    const tool = createWebFetchTool({ hosts: policy, fetchImpl, lookup: async () => [{ address: "10.0.0.5", family: 4 }] });
    const result = await tool.execute({ url: "https://internal.example.com/" }, context);
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
    expect(blocked()).toBe(1);
  });

  it("when the pinned socket's own lookup answers private (DNS rebinding)", async () => {
    const { policy, blocked } = counting();
    let lookups = 0;
    const rebinding: HostLookup = async () => {
      lookups += 1;
      return [{ address: lookups === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }];
    };
    const tool = createWebFetchTool({ hosts: policy, lookup: rebinding });
    const result = await tool.execute({ url: "http://rebind.example/" }, context);
    expect(result.ok).toBe(false);
    expect(result.content).toMatch(/local or private/);
    expect(lookups).toBe(2);
    expect(blocked()).toBe(1);
  });

  it("not for a malformed URL, a host that does not resolve, or a page that loads", async () => {
    const { policy, blocked } = counting();
    const unresolved: HostLookup = async (host) => { throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }); };
    const failing = createWebFetchTool({ hosts: policy, fetchImpl: scripted({}).fetchImpl, lookup: unresolved });
    expect((await failing.prepare({ url: "not a url" }, context, ORIGIN)).refusal).toBe("Invalid URL.");
    const missing = await failing.execute({ url: "https://no-such-host.example/" }, context);
    expect(missing.ok).toBe(false);
    expect(missing.content).not.toMatch(/local or private/);
    expect(missing.content).toContain("no-such-host.example");
    const working = createWebFetchTool({ hosts: policy, fetchImpl: scripted({}).fetchImpl, lookup: publicLookup });
    expect((await working.execute({ url: "https://example.com/" }, context)).ok).toBe(true);
    expect(blocked()).toBe(0);
  });
});
