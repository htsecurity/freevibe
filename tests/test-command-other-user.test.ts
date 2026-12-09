/**
 * SC-24: `freevibe test` (and the web's Probar, which uses the same check) never sends a stored key to a
 * local provider whose loopback listener belongs to another user of this computer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkProvider } from "../src/commands/test.js";
import { updateConfigWith } from "../src/lib/config.js";
import type { OwnerCheck } from "../src/lib/loopback-owner.js";
import { loadRuntime } from "../src/lib/runtime.js";
import { fakeFetch, jsonResponse, useTempHome } from "./helpers/catalog-files.js";

const PORT = 11998;
const KEY_ENV = "MY_LLM_API_KEY";
const SECRET = "fvtest-secret-LOCAL-0123456789abcdef";

let home: { cleanup: () => Promise<void> };
beforeEach(async () => {
  home = await useTempHome();
  vi.stubEnv(KEY_ENV, SECRET);
  await updateConfigWith((config) => ({
    ...config,
    localModel: "m1",
    customProviders: [{ id: "my-llm", name: "My LLM", protocol: "openai", baseUrl: `http://localhost:${PORT}/v1`, tier: "local", keyEnv: KEY_ENV, models: [{ id: "m1", label: "m1", tags: ["coder", "tools"] }] }],
  }));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await home.cleanup();
});

async function check(answer: "other" | "me"): Promise<{ readonly verdict: string; readonly detail?: string; readonly calls: number }> {
  const owner: OwnerCheck = (host, port) => Promise.resolve(host === "127.0.0.1" && port === PORT ? answer : "none");
  const runtime = await loadRuntime({ owner });
  const provider = runtime.catalog.providers.find((item) => item.id === "my-llm");
  if (!provider) throw new Error("custom provider missing from the catalog");
  const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ id: "m1" }] }));
  const result = await checkProvider(provider, runtime, { fetchImpl });
  return { verdict: result.verdict, ...(result.detail !== undefined ? { detail: result.detail } : {}), calls: fetchImpl.calls.length };
}

describe("SC-24: freevibe test and a local provider on another user's listener", () => {
  it("does not probe it, so the stored key is never sent, and says why", async () => {
    const result = await check("other");
    expect(result.calls).toBe(0);
    expect(result.verdict).not.toBe("ok");
    expect(result.detail ?? "").toMatch(/another user|otro usuario/iu);
    expect(result.detail ?? "").not.toContain(SECRET);
  });

  it("still probes it when this user owns the listener", async () => {
    const result = await check("me");
    expect(result.calls).toBe(1);
  });
});
