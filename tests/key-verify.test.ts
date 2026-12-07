import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Provider } from "../src/catalog/schema.js";
import { readStoredKeys } from "../src/lib/keys.js";
import { onboardProvider, plausibleKey, type Prompter } from "../src/providers/onboard.js";
import { verifyProviderKey } from "../src/providers/key-check.js";
import { OPENROUTER_KEY_URL } from "../src/usage/openrouter-key.js";
import { testConfig } from "./helpers/fixtures.js";
import { fakeFetch, headerValue, jsonResponse, useTempHome } from "./helpers/catalog-files.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());
const openrouter = bundled.providers.find((p) => p.id === "openrouter") as Provider;
const groq = bundled.providers.find((p) => p.id === "groq") as Provider;
const gemini = bundled.providers.find((p) => p.id === "gemini") as Provider;
const config = testConfig();
const FAKE_OR_KEY = `sk-or-v1-${"0".repeat(64)}`;

/** OpenRouter as it really answers: a public model list, and 401 from /key for a made-up key. */
const openrouterFetch = (goodKey?: string) => fakeFetch((url, init) => {
  if (url === OPENROUTER_KEY_URL) {
    return headerValue(init, "authorization") === `Bearer ${goodKey}`
      ? jsonResponse({ data: { label: "x", limit: 20, limit_remaining: 12.5, usage: 7.5, is_free_tier: false } })
      : jsonResponse({ error: { message: "User not found." } }, 401);
  }
  return jsonResponse({ data: [{ id: "deepseek/deepseek-v4.1-flash" }] });
});

function prompter(secrets: string[], confirms: boolean[] = []): Prompter {
  const queue = [...secrets];
  const answers = [...confirms];
  return { ask: async () => "", askSecret: async () => queue.shift() ?? "", confirm: async () => answers.shift() ?? false, openUrl: () => false };
}

let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ cleanup } = await useTempHome());
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
});

describe("verifyProviderKey", () => {
  it("reports a fake OpenRouter key as rejected, although the public model list answers 200", async () => {
    const fetchImpl = openrouterFetch();
    const check = await verifyProviderKey(openrouter, { baseUrl: openrouter.baseUrl, apiKey: FAKE_OR_KEY }, { fetchImpl });
    expect(check.verdict).toBe("rejected");
    expect(fetchImpl.calls.map((call) => call.url)).toEqual([OPENROUTER_KEY_URL]);
  });

  it("accepts a real OpenRouter key and returns its credit", async () => {
    const check = await verifyProviderKey(openrouter, { baseUrl: openrouter.baseUrl, apiKey: "sk-or-v1-good" }, { fetchImpl: openrouterFetch("sk-or-v1-good") });
    expect(check).toMatchObject({ verdict: "ok", proven: true, credit: { limitUsd: 20, remainingUsd: 12.5, usageUsd: 7.5, isFreeTier: false } });
  });

  it("keeps the model-list probe for providers whose list needs a key", async () => {
    const fetchImpl = fakeFetch((_url, init) => (headerValue(init, "authorization") === "Bearer gsk_good" ? jsonResponse({ data: [] }) : jsonResponse({ error: "no" }, 401)));
    expect(await verifyProviderKey(groq, { baseUrl: groq.baseUrl, apiKey: "gsk_good" }, { fetchImpl })).toMatchObject({ verdict: "ok", proven: true });
    expect(await verifyProviderKey(groq, { baseUrl: groq.baseUrl, apiKey: "gsk_bad" }, { fetchImpl })).toMatchObject({ verdict: "rejected" });
  });

  it("does not claim a key works when the model list answers without any key", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    expect(await verifyProviderKey(groq, { baseUrl: groq.baseUrl, apiKey: "gsk_anything" }, { fetchImpl })).toMatchObject({ verdict: "ok", proven: false });
  });

  it("reads Google's 400 'pass a valid API key' as a rejected key", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ error: { code: 400, message: "Please pass a valid API key", status: "INVALID_ARGUMENT" } }, 400));
    expect(await verifyProviderKey(gemini, { baseUrl: gemini.baseUrl, apiKey: "AIza-fake" }, { fetchImpl })).toMatchObject({ verdict: "rejected" });
  });
});

describe("onboardProvider with OpenRouter", () => {
  it("does not save a fake OpenRouter key", async () => {
    const fetchImpl = openrouterFetch();
    expect(await onboardProvider(openrouter, { config, prompter: prompter([FAKE_OR_KEY], [false]), fetchImpl })).toBe("skipped");
    expect(await readStoredKeys()).toEqual({});
  });
});

describe("plausibleKey", () => {
  it("refuses typed commands and text with spaces", () => {
    expect(plausibleKey("/modo auto")).toBe(false);
    expect(plausibleKey("hola que tal")).toBe(false);
    expect(plausibleKey("short")).toBe(false);
    expect(plausibleKey(FAKE_OR_KEY)).toBe(true);
  });
});
