import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { replyJson, chatJson, keysFor, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

describe("embedded agent gateway", () => {
  it("reloads keys, preserves unrelated benches and keeps its token off the dashboard", async () => {
    const alpha = await startMockUpstream((_request, res) => replyJson(res, 200, chatJson("alpha")));
    cleanup.push(alpha.close);
    const beta = await startMockUpstream((_request, res) => replyJson(res, 200, chatJson("beta")));
    cleanup.push(beta.close);
    const catalog = testCatalog({ alpha: alpha.url, beta: beta.url });
    const config = testConfig();
    let keys = keysFor("BETA_API_KEY");
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config, keys }), usagePath: false });
    cleanup.push(gateway.close);
    const send = async (): Promise<string[]> => {
      const output: string[] = [];
      for await (const event of gateway.transport.send({ model: "freevibe/agent", messages: [{ role: "user", content: "hello" }], stream: true }, new AbortController().signal)) {
        if (event.type === "text") output.push(event.text);
      }
      return output;
    };
    expect(await send()).toEqual(["beta"]);
    expect(await (await fetch(`http://127.0.0.1:${gateway.port()}/`)).text()).toBe("");
    gateway.bench({ provider: "beta", model: "beta-coder" }, 60_000, "rate_limited");
    keys = keysFor("ALPHA_API_KEY", "BETA_API_KEY");
    await gateway.restart();
    expect(await send()).toEqual(["alpha"]);
    expect(gateway.cooldowns().remaining("beta", "beta-coder")).toBeGreaterThan(0);
  });
});
