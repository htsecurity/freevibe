/**
 * Review D-R3-3: which addresses web_fetch treats as local or private, at three layers: the classifier
 * (hex and dotted spellings, as a DNS answer prints them), a URL literal at prepare (the URL parser
 * rewrites integer, octal and hex hosts first), and a DNS answer at execute (nothing is fetched).
 * Ranges whose embedded IPv4 sits where the operator chooses (NAT64 local-use) or that no public site
 * uses (IPv4-mapped, IPv4-translated, IPv4-compatible) are refused whole; the well-known NAT64 prefix
 * and 6to4 carry their IPv4 at a fixed place and are refused when it is private.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createWebFetchTool, isPrivateHost, type HostLookup, type WebHostPolicy } from "../src/agent/tools/web.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor = await createHostExecutor({ root: mkdtempSync(join(tmpdir(), "fv-web-ranges-")), providerEnvNames: [], secretValues: [] });
const context: HostToolContext = { root: executor.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 20_000, redactor, executor };
const ORIGIN = { provider: "test", model: "test" } as const;
const ANY_HOST: WebHostPolicy = { permits: () => true };

function recordingFetch(): { readonly fetchImpl: typeof fetch; readonly calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    return new Response("page", { status: 200, headers: { "content-type": "text/plain" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const answering = (address: string): HostLookup => async () => [{ address, family: address.includes(":") ? 6 : 4 }];

/** Each row: the range, then spellings inside it (hex and, where it applies, a dotted tail). */
const PRIVATE: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["NAT64 local-use 64:ff9b:1::/48, whatever it embeds", ["64:ff9b:1::a00:5", "64:ff9b:1::808:808", "64:ff9b:1::8.8.8.8", "64:ff9b:1:ffff:ffff::1"]],
  ["the rest of 64:ff9b::/32 outside the well-known /96", ["64:ff9b:0:0:1::808:808", "64:ff9b:2::1"]],
  ["IPv4-mapped ::ffff:0:0/96, public IPv4 included", ["::ffff:8.8.8.8", "::ffff:808:808", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.5", "0:0:0:0:0:ffff:a9fe:a9fe"]],
  ["IPv4-translated ::ffff:0:0:0/96", ["::ffff:0:7f00:1", "::ffff:0:a00:5", "::ffff:0:808:808", "::ffff:0:10.0.0.1", "::ffff:0:8.8.8.8"]],
  ["IPv4-compatible ::/96", ["::808:808", "::8.8.8.8", "::127.0.0.1", "::a00:1"]],
  ["NAT64 64:ff9b::/96 embedding a private IPv4", ["64:ff9b::a9fe:a9fe", "64:ff9b::169.254.169.254", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "64:ff9b::c0a8:101", "64:ff9b::6440:1"]],
  ["6to4 2002::/16 embedding a private IPv4", ["2002:a00:1::1", "2002:7f00:1::", "2002:a9fe:a9fe::1", "2002:c0a8:101::", "2002:6440:1::1"]],
  ["Teredo 2001::/32", ["2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:0:ffff::"]],
  ["unspecified and loopback", ["::", "0:0:0:0:0:0:0:0", "::1", "0:0:0:0:0:0:0:1"]],
  ["unique local fc00::/7", ["fc00::1", "fd12:3456:789a::1", "fdff:ffff::1"]],
  ["link-local fe80::/10", ["fe80::1", "fe80::1%en0", "febf:ffff::1"]],
  ["IPv4 0.0.0.0/8", ["0.0.0.0", "0.1.2.3", "0.255.255.255"]],
  ["IPv4 100.64.0.0/10", ["100.64.0.1", "100.127.255.255"]],
  ["IPv4 169.254.0.0/16", ["169.254.0.1", "169.254.169.254"]],
  ["IPv4 127.0.0.0/8", ["127.0.0.1", "127.255.255.254"]],
];

const PUBLIC: readonly string[] = [
  "64:ff9b::808:808", "64:ff9b::8.8.8.8", "2002:808:808::1", "2606:4700:4700::1111", "2001:4860:4860::8888",
  "8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "169.255.0.1", "126.255.255.255", "128.0.0.1",
];

describe("the private-address classifier (review D-R3-3)", () => {
  for (const [range, spellings] of PRIVATE) {
    it(`${range} is private`, () => {
      for (const host of spellings) {
        expect(isPrivateHost(host), host).toBe(true);
        if (host.includes(":")) expect(isPrivateHost(`[${host}]`), `[${host}]`).toBe(true);
      }
    });
  }

  it("public controls stay public, so the table does not over-block", () => {
    for (const host of PUBLIC) expect(isPrivateHost(host), host).toBe(false);
  });
});

describe("web_fetch refuses those ranges as URL literals, before any request", () => {
  const URLS: readonly string[] = [
    "http://2130706433/", "http://0x7f000001/", "http://017700000001/", "http://0177.0.0.1/", "http://0x7f.1/", "http://127.1/",
    "http://2852039166/", "http://0xa9fea9fe/", "http://0/", "http://0.0.0.0:4141/", "http://100.64.0.1/", "http://1681915905/",
    "http://[::ffff:127.0.0.1]/", "http://[::ffff:8.8.8.8]/", "http://[::ffff:0:10.0.0.1]/", "http://[64:ff9b:1::a00:5]/",
    "http://[64:ff9b::169.254.169.254]/", "http://[2002:a00:1::1]/", "http://[2001::1]/", "http://[::]/", "http://[::1]/",
    "http://[fc00::1]/", "http://[fe80::1]/",
  ];

  it("every spelling is refused at prepare and at execute; nothing is fetched", async () => {
    const { fetchImpl, calls } = recordingFetch();
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl, lookup: answering("93.184.216.34") });
    for (const url of URLS) {
      const prepared = await tool.prepare({ url }, context, ORIGIN);
      expect(prepared.refusal, url).toMatch(/local or private/);
      const result = await tool.execute({ url }, context);
      expect(result.ok, url).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("public integer and hex spellings still go ahead (8.8.8.8 as 134744072 and 0x8080808)", async () => {
    const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl: recordingFetch().fetchImpl, lookup: answering("93.184.216.34") });
    for (const url of ["http://134744072/", "http://0x8080808/", "http://[64:ff9b::808:808]/"]) {
      expect((await tool.prepare({ url }, context, ORIGIN)).refusal, url).toBeUndefined();
    }
  });
});

describe("web_fetch refuses a DNS answer in those ranges; nothing is fetched", () => {
  for (const address of ["::ffff:127.0.0.1", "::ffff:8.8.8.8", "::ffff:0:10.0.0.1", "64:ff9b:1::a00:5", "64:ff9b::a9fe:a9fe", "2002:a00:1::1", "2001::1", "fe80::1%en0", "0.0.0.0", "100.64.0.1"]) {
    it(address, async () => {
      const { fetchImpl, calls } = recordingFetch();
      const tool = createWebFetchTool({ hosts: ANY_HOST, fetchImpl, lookup: answering(address) });
      const result = await tool.execute({ url: "https://looks-public.example/" }, context);
      expect(result.ok).toBe(false);
      expect(result.content).toMatch(/local or private/);
      expect(calls).toEqual([]);
    });
  }
});
