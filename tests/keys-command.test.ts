import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Provider } from "../src/catalog/schema.js";
import { keyRows } from "../src/commands/keys.js";
import { readStoredKeys, setStoredKey } from "../src/lib/keys.js";
import {
  signupNeeds,
  accessFromValues,
  keyPatternMatches,
  onboardProvider,
  removeProviderValues,
  saveProviderValues,
  type Prompter,
} from "../src/providers/onboard.js";
import { testConfig } from "./helpers/fixtures.js";
import { fakeFetch, headerValue, jsonResponse, richCatalog, useTempHome } from "./helpers/catalog-files.js";

const catalog = richCatalog();
const alpha = catalog.providers.find((p) => p.id === "alpha") as Provider;
const cf = catalog.providers.find((p) => p.id === "cf") as Provider;
const config = testConfig();

let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ cleanup } = await useTempHome());
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
});

/** Answers questions from queues; records what was asked. */
function fakePrompter(answers: { secrets?: string[]; asks?: string[]; confirms?: boolean[] }): Prompter & { opened: string[] } {
  const secrets = [...(answers.secrets ?? [])];
  const asks = [...(answers.asks ?? [])];
  const confirms = [...(answers.confirms ?? [])];
  const opened: string[] = [];
  return {
    opened,
    ask: async () => asks.shift() ?? "",
    askSecret: async () => secrets.shift() ?? "",
    confirm: async () => confirms.shift() ?? false,
    openUrl: (url) => {
      opened.push(url);
      return true;
    },
  };
}

describe("keyRows", () => {
  it("masks keys, shows the source and marks missing ones", () => {
    const rows = keyRows(catalog, {
      ALPHA_API_KEY: { value: "sk-alpha-0123456789", source: "file" },
      BETA_API_KEY: { value: "sk-beta-0123456789", source: "env" },
      CF_ACCOUNT_ID: { value: "acct-123", source: "file" },
    });
    expect(rows.find((row) => row.envName === "ALPHA_API_KEY")).toEqual({ provider: "ALPHA", envName: "ALPHA_API_KEY", masked: "sk-a…6789", source: "file", optional: false });
    expect(rows.find((row) => row.envName === "BETA_API_KEY")?.source).toBe("env");
    expect(rows.find((row) => row.envName === "GAMMA_API_KEY")).toMatchObject({ masked: undefined, source: undefined });
    // Non-secret settings like an account id are shown as is.
    expect(rows.find((row) => row.envName === "CF_ACCOUNT_ID")?.masked).toBe("acct-123");
    expect(JSON.stringify(rows)).not.toContain("sk-alpha-0123456789");
  });
});

describe("key-optional providers", () => {
  it("marks an optional key in the list and leaves keyless providers out", () => {
    const optional = { ...alpha, id: "kilo", name: "KILO", keyEnv: "KILO_API_KEY", keyOptional: true };
    const keyless = { ...alpha, id: "ovh", name: "OVH", keyEnv: undefined, keyOptional: true };
    const rows = keyRows({ ...catalog, providers: [optional, keyless] }, {});
    expect(rows).toEqual([{ provider: "KILO", envName: "KILO_API_KEY", masked: undefined, source: undefined, optional: true }]);
  });

  it("describes card and phone needs honestly, including unknown", () => {
    expect(signupNeeds({ requiresCard: "no", requiresPhone: "no" })).toContain("No card or phone");
    expect(signupNeeds({ requiresCard: "yes", requiresPhone: "no" })).toContain("Needs a credit card");
    const unknown = signupNeeds({ requiresCard: "no", requiresPhone: "unknown" });
    expect(unknown).toContain("Not confirmed");
    expect(unknown).toContain("phone");
  });
});

describe("keyPatternMatches", () => {
  it("accepts anything without a pattern or with an invalid one", () => {
    expect(keyPatternMatches({ keyPattern: undefined }, "whatever")).toBe(true);
    expect(keyPatternMatches({ keyPattern: "([" }, "whatever")).toBe(true);
  });
  it("checks the pattern", () => {
    expect(keyPatternMatches({ keyPattern: "^gsk_[A-Za-z0-9]{8,}$" }, "gsk_abcdefgh12")).toBe(true);
    expect(keyPatternMatches({ keyPattern: "^gsk_[A-Za-z0-9]{8,}$" }, "AIzaSomething")).toBe(false);
  });
});

describe("saving and removing provider values", () => {
  it("saves the key and extra settings, and builds the base URL from them", async () => {
    const values = { CF_API_KEY: "cf-key-0123456789", CF_ACCOUNT_ID: "acc 1" };
    expect(await saveProviderValues(cf, values)).toEqual(["CF_API_KEY", "CF_ACCOUNT_ID"]);
    expect(await readStoredKeys()).toEqual(values);
    expect(accessFromValues(cf, values, config)?.baseUrl).toBe("https://api.example.com/accounts/acc%201/ai/v1");
    expect(accessFromValues(cf, { CF_API_KEY: "x" }, config)).toBeUndefined();
    const withList: Provider = { ...cf, modelsUrl: "https://api.example.com/accounts/{CF_ACCOUNT_ID}/models/search" };
    expect(accessFromValues(withList, values, config)?.modelsUrl).toBe("https://api.example.com/accounts/acc%201/models/search");
  });

  it("removes only that provider's variables and reports env ones", async () => {
    await setStoredKey("CF_API_KEY", "cf-key-0123456789");
    await setStoredKey("CF_ACCOUNT_ID", "acc");
    await setStoredKey("ALPHA_API_KEY", "sk-alpha-0123456789");
    const result = await removeProviderValues(cf, { CF_API_KEY: "from-env-value" });
    expect(result).toEqual({ removed: ["CF_API_KEY", "CF_ACCOUNT_ID"], fromEnv: ["CF_API_KEY"] });
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: "sk-alpha-0123456789" });
  });

  it("removing a provider with nothing saved changes nothing", async () => {
    await setStoredKey("ALPHA_API_KEY", "sk-alpha-0123456789");
    expect(await removeProviderValues(cf, {})).toEqual({ removed: [], fromEnv: [] });
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: "sk-alpha-0123456789" });
  });
});

describe("onboardProvider", () => {
  const KEY = "sk-alpha-good-key-0001";
  /** A provider whose model list needs a key, so the probe proves the key. */
  const keyedList = (body: unknown) => fakeFetch((_url, init) => (headerValue(init, "authorization") ? jsonResponse(body) : jsonResponse({ error: "missing key" }, 401)));

  it("saves a key the provider accepts and opens the keys page", async () => {
    const prompter = fakePrompter({ secrets: [KEY] });
    const fetchImpl = keyedList({ data: [{ id: "alpha-coder" }] });
    expect(await onboardProvider(alpha, { config, prompter, fetchImpl })).toBe("saved");
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: KEY });
    expect(prompter.opened).toEqual([alpha.urls.keys]);
    expect(headerValue(fetchImpl.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${KEY}`);
  });

  it("offers a retry when the key is rejected, then saves the good one", async () => {
    const prompter = fakePrompter({ secrets: ["sk-bad-key-000000", KEY], confirms: [true] });
    const fetchImpl = fakeFetch((_url, init) => (headerValue(init, "authorization") === `Bearer ${KEY}` ? jsonResponse({ data: [] }) : jsonResponse({ error: "bad" }, 401)));
    expect(await onboardProvider(alpha, { config, prompter, fetchImpl })).toBe("saved");
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: KEY });
  });

  it("skips without saving when a rejected key is not retried", async () => {
    const prompter = fakePrompter({ secrets: ["sk-bad-key-000000"], confirms: [false] });
    const fetchImpl = fakeFetch(() => jsonResponse({ error: "forbidden" }, 403));
    expect(await onboardProvider(alpha, { config, prompter, fetchImpl })).toBe("skipped");
    expect(await readStoredKeys()).toEqual({});
  });

  it("saves anyway with a warning when the provider cannot be reached", async () => {
    const prompter = fakePrompter({ secrets: [KEY] });
    const fetchImpl = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    expect(await onboardProvider(alpha, { config, prompter, fetchImpl })).toBe("saved-unverified");
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: KEY });
  });

  it("saves without claiming the key works when the model list needs no key", async () => {
    const prompter = fakePrompter({ secrets: [KEY] });
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    expect(await onboardProvider(alpha, { config, prompter, fetchImpl })).toBe("saved-unverified");
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: KEY });
  });

  it("skips when the user presses Enter instead of pasting a key", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    expect(await onboardProvider(alpha, { config, prompter: fakePrompter({ secrets: [""] }), fetchImpl })).toBe("skipped");
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it("re-asks once when the key does not match the pattern", async () => {
    const patterned: Provider = { ...alpha, keyPattern: "^sk-alpha-" };
    const prompter = fakePrompter({ secrets: ["oops-wrong-thing", KEY] });
    const fetchImpl = keyedList({ data: [] });
    expect(await onboardProvider(patterned, { config, prompter, fetchImpl })).toBe("saved");
    expect(await readStoredKeys()).toEqual({ ALPHA_API_KEY: KEY });
  });

  it("asks extra settings and probes the filled-in base URL", async () => {
    const prompter = fakePrompter({ secrets: ["cf-key-0123456789"], asks: ["acct42"] });
    const fetchImpl = keyedList({ data: [] });
    expect(await onboardProvider(cf, { config, prompter, fetchImpl })).toBe("saved");
    expect(fetchImpl.calls[0]?.url).toBe("https://api.example.com/accounts/acct42/ai/v1/models");
    expect(await readStoredKeys()).toEqual({ CF_API_KEY: "cf-key-0123456789", CF_ACCOUNT_ID: "acct42" });
  });
});
