import { describe, expect, it } from "vitest";
import { deriveAgentRoutes } from "../src/agent/gateway/agent-routes.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

const catalog = testCatalog({ alpha: "https://example.com/v1", beta: "https://other.example.com/v1" });
catalog.providers[1]?.models[0]?.tags.push("tools");
const config = testConfig({ localModel: "qwen3.5:latest" });

describe("embedded agent routes", () => {
  it("orders tool models before local and unverified models", () => {
    const routes = deriveAgentRoutes({ catalog, config, keys: {} }, { capabilities: ["tools"] });
    expect(routes["freevibe/agent"]?.map(({ provider }) => provider)).toEqual(["beta", "local", "alpha", "gamma"]);
    expect(routes["freevibe/agent-local"]).toEqual([{ provider: "local", model: "@local" }]);
    expect(routes["freevibe/agent-private"]).toEqual(routes["freevibe/agent-local"]);
  });

  it("keeps explicitly local routes empty for Ollama cloud models", () => {
    const configWithCloud = { ...config, localModel: "some-model:cloud" };
    const routes = deriveAgentRoutes({ catalog, config: configWithCloud, keys: {} }, { capabilities: ["tools"] });
    expect(routes["freevibe/agent-local"]).toEqual([]);
    expect(routes["freevibe/agent"]?.some(({ provider }) => provider === "local")).toBe(false);
  });
});
