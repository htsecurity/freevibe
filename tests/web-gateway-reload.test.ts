/**
 * S8 RunningGateway.reload (web spec §1.7 step 3, R11): a key or provider saved from the web reaches `/v1`
 * without a process restart, and a request already in flight finishes on the context it started with.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ServerResponse } from "node:http";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

const TOKEN = "fv-local-test-token-0123456789";

async function models(gateway: RunningGateway): Promise<string[]> {
  const response = await fetch(`${gateway.url}/v1/models`, { headers: { authorization: `Bearer ${TOKEN}` } });
  const body = (await response.json()) as { data: { id: string }[] };
  return body.data.map((item) => item.id);
}

describe("RunningGateway.reload", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function rig(): Promise<{ gateway: RunningGateway; first: MockUpstream; second: MockUpstream }> {
    const first = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from first")));
    const second = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from second")));
    const catalog = testCatalog({ alpha: first.url, beta: first.url });
    const gateway = await startGateway({ catalog, config: testConfig({ port: 0 }), keys: keysFor("ALPHA_API_KEY"), version: "test", log: () => undefined });
    cleanups.push(async () => {
      await gateway.close();
      await first.close();
      await second.close();
    });
    return { gateway, first, second };
  }

  it("lists a provider whose key was saved after the start, without a restart", async () => {
    const { gateway, first } = await rig();
    expect(await models(gateway)).not.toContain("beta/beta-coder");
    gateway.reload({ catalog: testCatalog({ alpha: first.url, beta: first.url }), config: testConfig({ port: 0 }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") });
    expect(await models(gateway)).toContain("beta/beta-coder");
  });

  it("keeps the port and the token of the running gateway", async () => {
    const { gateway, first } = await rig();
    gateway.reload({ catalog: testCatalog({ alpha: first.url, beta: first.url }), config: testConfig({ port: 9, token: "fv-local-other-token-0000000000" }), keys: keysFor("ALPHA_API_KEY") });
    const response = await fetch(`${gateway.url}/v1/models`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
  });

  it("finishes a request in flight on the context it started with", async () => {
    const { gateway, first, second } = await rig();
    let release: (() => void) | undefined;
    first.setHandler((_req, res: ServerResponse) => {
      release = () => replyJson(res, 200, chatJson("from first"));
    });
    const pending = fetch(`${gateway.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "alpha/alpha-coder", messages: [{ role: "user", content: "hola" }] }),
    });
    await expect.poll(() => release !== undefined).toBe(true);
    gateway.reload({ catalog: testCatalog({ alpha: second.url, beta: second.url }), config: testConfig({ port: 0 }), keys: keysFor("ALPHA_API_KEY") });
    release?.();
    const body = (await (await pending).json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]?.message.content).toBe("from first");
    const next = await fetch(`${gateway.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "alpha/alpha-coder", messages: [{ role: "user", content: "otra" }] }),
    });
    const nextBody = (await next.json()) as { choices: { message: { content: string } }[] };
    expect(nextBody.choices[0]?.message.content).toBe("from second");
  });
});
