/**
 * D23 (web spec §0.4, SC-17): a custom provider typed `local` must point at a loopback address
 * (127.0.0.1, ::1, localhost), and any other URL must be https. The shared zod schema refuses a new
 * entry that breaks the rule (the TUI /apis flow and `freevibe connect` parse with it); the runtime
 * never lets a `local` entry with a remote URL into the catalog, even from an old config.json; and a
 * `localhost` URL is connected through 127.0.0.1 only.
 */
import { describe, expect, it } from "vitest";
import { customBaseUrlProblem, customProviderSchema, userConfigSchema, type UserConfig } from "../src/lib/config.js";
import { loopbackHost } from "../src/lib/loopback.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import type { Catalog } from "../src/catalog/schema.js";

const entry = (baseUrl: string, tier: "free" | "paid" | "local") => ({
  id: "mine", name: "Mine", protocol: "openai", baseUrl, tier, models: [{ id: "m1" }],
});

describe("loopbackHost", () => {
  it("reads only exact loopback host names, never user info or look-alikes", () => {
    expect(loopbackHost("http://127.0.0.1:1234/v1")).toBe("127.0.0.1");
    expect(loopbackHost("http://localhost:1234/v1")).toBe("127.0.0.1");
    expect(loopbackHost("http://[::1]:1234/v1")).toBe("::1");
    expect(loopbackHost("https://LOCALHOST/v1")).toBe("127.0.0.1");
    for (const url of ["http://127.0.0.1.evil.com/v1", "http://localhost.evil.com/v1", "http://user@127.0.0.1/v1", "http://evil.com@127.0.0.1/v1", "http://127.0.0.2/v1", "http://192.168.1.5/v1", "ftp://127.0.0.1/", "not a url"]) {
      expect(loopbackHost(url), url).toBeUndefined();
    }
  });
});

describe("D23 in the shared schema", () => {
  it("accepts a local provider on loopback and https anywhere", () => {
    expect(customProviderSchema.safeParse(entry("http://127.0.0.1:1234/v1", "local")).success).toBe(true);
    expect(customProviderSchema.safeParse(entry("http://localhost:1234/v1", "local")).success).toBe(true);
    expect(customProviderSchema.safeParse(entry("http://[::1]:1234/v1", "local")).success).toBe(true);
    expect(customProviderSchema.safeParse(entry("https://api.example.com/v1", "paid")).success).toBe(true);
    expect(customProviderSchema.safeParse(entry("http://127.0.0.1:8000/v1", "free")).success).toBe(true);
  });

  it("refuses tier local with a remote URL, and plain http to a remote host", () => {
    expect(customProviderSchema.safeParse(entry("https://api.example.com/v1", "local")).success).toBe(false);
    expect(customProviderSchema.safeParse(entry("http://192.168.1.20:11434/v1", "local")).success).toBe(false);
    expect(customProviderSchema.safeParse(entry("http://localhost.evil.com/v1", "local")).success).toBe(false);
    expect(customProviderSchema.safeParse(entry("http://api.example.com/v1", "paid")).success).toBe(false);
    expect(customBaseUrlProblem("https://api.example.com/v1", "local")).toBe("local-needs-loopback");
    expect(customBaseUrlProblem("http://api.example.com/v1", "free")).toBe("needs-https");
    expect(customBaseUrlProblem("http://127.0.0.1:1/v1", "local")).toBeUndefined();
  });
});

describe("D23 in the runtime", () => {
  const catalog = { providers: [] } as unknown as Catalog;
  const config = (customProviders: unknown[]): UserConfig => userConfigSchema.parse({ token: "t".repeat(24), customProviders });

  it("an old config.json with a remote local provider still loads, but the provider never reaches the catalog", () => {
    const loaded = config([entry("https://api.example.com/v1", "local"), { ...entry("http://127.0.0.1:9000/v1", "local"), id: "ok" }]);
    const ids = mergeCustomProviders(catalog, loaded).providers.map((provider) => provider.id);
    expect(ids).toEqual(["ok"]);
  });

  it("keeps an existing plain-http remote paid or free entry working (documented tolerance, S1-R1-08)", () => {
    const loaded = config([{ ...entry("http://192.168.1.20:8000/v1", "paid"), id: "lan" }, { ...entry("http://api.example.com/v1", "free"), id: "old" }]);
    expect(mergeCustomProviders(catalog, loaded).providers.map((provider) => provider.id)).toEqual(["lan", "old"]);
  });

  it("connects a localhost provider through 127.0.0.1", () => {
    const merged = mergeCustomProviders(catalog, config([entry("http://localhost:1234/v1", "local")]));
    expect(merged.providers[0]?.baseUrl).toBe("http://127.0.0.1:1234/v1");
    expect(merged.providers[0]?.kind).toBe("local");
  });
});
