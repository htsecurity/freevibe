/**
 * The loop over the real S8 LoopbackTransport (no socket: a fetch stand-in), fed the committed Kilo
 * capture (A9): the streamed read_file call runs, its id is canonicalised, the vendor reasoning
 * details go back to the same provider, and the second answer ends the turn.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LoopbackTransport, type FetchLike } from "../src/agent/client/loopback.js";
import { CALL_ID_PATTERN } from "../src/agent/history.js";
import type { ChatRequest, WireMessage } from "../src/agent/types.js";
import { hostSession, recordingHost, type MockTransport } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const KILO = readFileSync(new URL("./fixtures/kilo-stream.sse", import.meta.url));

let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "package.json": '{ "name": "demo", "version": "1.0.0" }\n' });
});

afterEach(async () => {
  await project.cleanup();
});

function kiloThenText(): { readonly fetchImpl: FetchLike; readonly bodies: () => readonly ChatRequest[] } {
  let bodies: readonly ChatRequest[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const body: unknown = JSON.parse(String(init?.body));
    bodies = [...bodies, body as ChatRequest];
    const headers = { "x-freevibe-provider": "kilo", "x-freevibe-model": "kilo-auto/free", "x-freevibe-attempt": "1" };
    if (bodies.length === 1) return new Response(KILO, { status: 200, headers: { ...headers, "content-type": "text/event-stream" } });
    const completion = { choices: [{ index: 0, message: { role: "assistant", content: "The package is demo 1.0.0." }, finish_reason: "stop" }] };
    return new Response(JSON.stringify(completion), { status: 200, headers: { ...headers, "content-type": "application/json" } });
  };
  return { fetchImpl, bodies: () => bodies };
}

describe("loop over LoopbackTransport with the Kilo capture", () => {
  it("runs the captured read_file call and finishes on the next answer", async () => {
    const fake = kiloThenText();
    const loopback = new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "t", fetchImpl: fake.fetchImpl, isLocalProvider: () => false });
    const transport: MockTransport = {
      send: (request, signal) => loopback.send(request, signal),
      requests: () => fake.bodies(),
      sends: () => fake.bodies().length,
      attempts: () => 0,
      feed: { subscribe: () => () => undefined },
    };
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("Read package.json", new AbortController().signal);
    expect(summary).toMatchObject({ stoppedBy: "done", requests: 2, byProvider: { kilo: 2 } });
    const tool = session.history().find((entry) => entry.role === "tool");
    expect(tool?.role === "tool" ? tool.content : "").toContain('"name": "demo"');
    const second = fake.bodies()[1]?.messages ?? [];
    const assistant = second.find((message): message is Extract<WireMessage, { role: "assistant" }> => message.role === "assistant");
    expect(assistant?.freevibe_origin).toBe("kilo");
    expect(assistant?.tool_calls?.[0]?.id).toMatch(CALL_ID_PATTERN);
    expect(assistant?.reasoning_details).toBeDefined();
    expect(JSON.stringify(second)).not.toContain('"reasoning":');
  });
});
