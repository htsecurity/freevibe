/**
 * One "ready" for every page (S8-R1-12): the sidebar, Proveedores, Bienvenida and Sistema all count the
 * providers the router can use now. A local provider whose route hops are all unusable (no local model
 * chosen, so Ollama is not set up) is not ready, even though `/api/status` lists it as available.
 */
import { describe, expect, it } from "vitest";
import { providerRows, readyCount, type GatewayStatus, type ProviderStatus } from "../web/status-model.js";

const provider = (id: string, kind: "cloud" | "local", available = true, benched: ProviderStatus["benched"] = []): ProviderStatus => ({
  id, name: id, kind, available, summary: {}, signupUrl: "https://example.com", benched,
});

function status(providers: readonly ProviderStatus[], localReady: boolean | undefined): GatewayStatus {
  return {
    version: "0.3.0",
    baseUrl: "http://127.0.0.1:4141/v1",
    catalogVerifiedAt: "2026-12-04",
    providers,
    routes: [{
      alias: "freevibe/agent",
      description: {},
      candidates: [
        { provider: "kilo", model: "m", ready: true, remainingMs: 0 },
        ...(localReady !== undefined ? [{ provider: "ollama", model: localReady ? "qwen3-coder" : "@local", ready: localReady, remainingMs: 0 }] : []),
      ],
    }],
    usageToday: [],
    models: [],
  };
}

describe("readyCount", () => {
  const providers = [provider("kilo", "cloud"), provider("ollama", "local"), provider("groq", "cloud", false)];

  it("does not count a local provider none of whose hops is usable (no local model chosen)", () => {
    expect(readyCount(status(providers, false))).toEqual({ ready: 1, total: 3 });
  });

  it("counts it once a local model makes a hop usable", () => {
    expect(readyCount(status(providers, true))).toEqual({ ready: 2, total: 3 });
  });

  it("counts a local provider in no route (a custom local API) by its availability", () => {
    expect(readyCount(status(providers, undefined))).toEqual({ ready: 2, total: 3 });
  });

  it("the row of such a local provider says it needs a setting, not ready, so the list agrees with the count", () => {
    const rows = providerRows(status(providers, false), 0);
    expect(rows.find((row) => row.id === "ollama")?.state).toBe("setting");
    expect(providerRows(status(providers, true), 0).find((row) => row.id === "ollama")?.state).toBe("ready");
    expect(rows.filter((row) => row.state === "ready")).toHaveLength(readyCount(status(providers, false)).ready);
  });

  it("does not count a resting provider", () => {
    const resting = [provider("kilo", "cloud", true, [{ scope: "provider", remainingMs: 30_000 }])];
    expect(readyCount(status(resting, undefined))).toEqual({ ready: 0, total: 1 });
  });
});
