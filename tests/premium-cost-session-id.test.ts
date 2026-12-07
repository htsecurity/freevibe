/**
 * Premium cost fix, item 1 (agent side): every request of a session carries one stable session id, the
 * loopback transport sends it as the internal `freevibe_session` field, and the gateway turns it into
 * OpenRouter's `session_id` (sticky routing) and drops it for every other provider.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LoopbackTransport, type FetchLike } from "../src/agent/client/loopback.js";
import { stickySessionId } from "../src/agent/sticky-session.js";
import type { ChatRequest } from "../src/agent/types.js";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

describe("the loopback transport", () => {
  it("sends sessionId as freevibe_session", async () => {
    const bodies: unknown[] = [];
    const fetchImpl: FetchLike = (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response(JSON.stringify(chatJson("ok")), { status: 200, headers: { "content-type": "application/json", "x-freevibe-provider": "openrouter", "x-freevibe-model": "m" } }));
    };
    const transport = new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "tok", fetchImpl, isLocalProvider: () => false });
    const request: ChatRequest = { model: "m", messages: [{ role: "user", content: "hola" }], stream: false, sessionId: "abc" };
    for await (const event of transport.send(request, new AbortController().signal)) void event;
    expect(bodies[0]).toMatchObject({ freevibe_session: "abc" });
    expect(bodies[0]).not.toHaveProperty("sessionId");
  });
});

describe("the loop", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("puts one session id on every request of the session, the given one when given", async () => {
    const transport = scriptedTransport([toolAnswer("openrouter", [{ name: "read_file", args: { path: "a.txt" } }]), textAnswer("openrouter", "done"), textAnswer("openrouter", "again")]);
    const session = await hostSession(project.root, transport, recordingHost(), { sessionId: "given-id" });
    await session.runTurn("read a", new AbortController().signal);
    await session.runTurn("more", new AbortController().signal);
    expect(transport.requests().map((request) => request.sessionId)).toEqual(["given-id", "given-id", "given-id"]);
  });

  it("without one it makes a random id, different per session", async () => {
    const ids: (string | undefined)[] = [];
    for (let n = 0; n < 2; n += 1) {
      const transport = scriptedTransport([textAnswer("openrouter", "ok")]);
      const session = await hostSession(project.root, transport, recordingHost());
      await session.runTurn("hi", new AbortController().signal);
      ids.push(transport.requests()[0]?.sessionId);
    }
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/u);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("stickySessionId", () => {
  it("is stable per key (the session writer, kept across reopen and resume), random and opaque", () => {
    const writer = { id: "20261207-0930-deadbeef" };
    const first = stickySessionId(writer);
    expect(stickySessionId(writer)).toBe(first);
    expect(stickySessionId({ id: writer.id })).not.toBe(first);
    expect(first).not.toContain("20261207");
    expect(stickySessionId(undefined)).toBeUndefined();
  });
});

describe("through the gateway", () => {
  let upstream: MockUpstream | undefined;
  let gateway: RunningGateway | undefined;
  afterEach(async () => {
    await gateway?.close();
    await upstream?.close();
  });

  async function sendVia(providerId: string, model: string): Promise<unknown> {
    upstream = await startMockUpstream((_request, res) => replyJson(res, 200, chatJson("ok")));
    const base = testCatalog({ alpha: upstream.url, beta: upstream.url });
    const alpha = base.providers.find((p) => p.id === "alpha");
    if (!alpha) throw new Error("missing alpha");
    const catalog = { ...base, providers: [...base.providers, { ...alpha, id: providerId, keyEnv: "OPENROUTER_API_KEY" }] };
    gateway = await startGateway({ catalog, config: testConfig({ port: 0 }), keys: keysFor("OPENROUTER_API_KEY"), version: "test", log: () => undefined });
    const response = await fetch(`${gateway.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer fv-local-test-token-0123456789", "content-type": "application/json" },
      body: JSON.stringify({ model: `${providerId}/${model}`, messages: [{ role: "user", content: "hi" }], freevibe_session: "sess-1" }),
    });
    expect(response.status).toBe(200);
    return upstream.requests[0]?.body;
  }

  it("OpenRouter receives session_id and, for anthropic/*, top-level cache_control", async () => {
    const body = await sendVia("openrouter", "anthropic/claude-sonnet-4.6");
    expect(body).toMatchObject({ session_id: "sess-1", cache_control: { type: "ephemeral" } });
    expect(body).not.toHaveProperty("freevibe_session");
  });

  it("another provider receives neither", async () => {
    const body = await sendVia("groq", "anthropic/claude-sonnet-4.6");
    expect(body).not.toHaveProperty("session_id");
    expect(body).not.toHaveProperty("cache_control");
    expect(body).not.toHaveProperty("freevibe_session");
  });
});
