import { describe, expect, it } from "vitest";
import { LoopbackTransport } from "../src/agent/client/loopback.js";
import type { ChatEvent, ChatRequest } from "../src/agent/types.js";

/** The routing headers reach the screen, so `served` carries them as one short, control-free line each. */

const REQUEST: ChatRequest = { model: "freevibe/agent", messages: [{ role: "user", content: "hola" }], stream: true };
const STOP = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;

async function servedFor(headers: Record<string, string>): Promise<ChatEvent | undefined> {
  const transport = new LoopbackTransport({
    baseUrl: "http://127.0.0.1:1/v1",
    token: "t",
    isLocalProvider: () => false,
    fetchImpl: () => Promise.resolve(new Response(STOP, { status: 200, headers: { "content-type": "text/event-stream", ...headers } })),
  });
  for await (const event of transport.send(REQUEST, new AbortController().signal)) {
    if (event.type === "served") return event;
  }
  return undefined;
}

describe("served from the routing headers", () => {
  it("strips control characters and cuts provider and model to 120 characters", async () => {
    const served = await servedFor({ "x-freevibe-provider": "kilo\u001b]52;c;AAAA\u0007x", "x-freevibe-model": `\u001b[31m${"m".repeat(200)}` });
    expect(served).toEqual({ type: "served", provider: "kilo ]52;c;AAAA x", model: `[31m${"m".repeat(116)}` });
  });
});
