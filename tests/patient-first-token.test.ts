/**
 * v0.5.2: the arena judge's request asks the gateway to wait patiently for its first token while the
 * provider sends keep-alive comments (router.ts, deliverStream). The loopback transport carries the flag as
 * the internal `freevibe_patient` field, and the patient cap plus the upstream headers limit must stay under
 * the ~300 s in which Node's fetch stops waiting for the gateway's own headers.
 */
import { describe, expect, it } from "vitest";
import { LoopbackTransport, type FetchLike } from "../src/agent/client/loopback.js";
import type { ChatRequest } from "../src/agent/types.js";
import { PATIENT_FIRST_DATA_MAX_MS, STREAM_FIRST_DATA_TIMEOUT_MS } from "../src/gateway/router.js";
import { PATIENT_FIELD, STREAM_HEADERS_TIMEOUT_MS } from "../src/gateway/upstream.js";
import { chatJson } from "./helpers/fixtures.js";

/** The longest a patient request may wait for the gateway's headers before Node's fetch gives up (measured ~300 s). */
const CLIENT_HEADERS_BUDGET_MS = 270_000;

async function sentBody(request: ChatRequest): Promise<Record<string, unknown>> {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl: FetchLike = (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(new Response(JSON.stringify(chatJson("ok")), { status: 200, headers: { "content-type": "application/json", "x-freevibe-provider": "openrouter", "x-freevibe-model": "m" } }));
  };
  const transport = new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "tok", fetchImpl, isLocalProvider: () => false });
  for await (const event of transport.send(request, new AbortController().signal)) void event;
  const [body] = bodies;
  if (body === undefined) throw new Error("nothing sent");
  return body;
}

describe("the loopback transport", () => {
  it("sends patientFirstToken as freevibe_patient", async () => {
    const body = await sentBody({ model: "m", messages: [{ role: "user", content: "hola" }], stream: false, patientFirstToken: true });
    expect(body).toMatchObject({ [PATIENT_FIELD]: true });
    expect(body).not.toHaveProperty("patientFirstToken");
  });

  it("sends no patience field on an ordinary request", async () => {
    const body = await sentBody({ model: "m", messages: [{ role: "user", content: "hola" }], stream: false });
    expect(body).not.toHaveProperty(PATIENT_FIELD);
    expect(body).not.toHaveProperty("patientFirstToken");
  });
});

describe("the patient first-token wait", () => {
  it("is longer than the ordinary first-data limit and, with the upstream headers limit, stays under the client's fetch headers timeout", () => {
    expect(PATIENT_FIRST_DATA_MAX_MS).toBeGreaterThan(STREAM_FIRST_DATA_TIMEOUT_MS);
    expect(STREAM_HEADERS_TIMEOUT_MS + PATIENT_FIRST_DATA_MAX_MS).toBeLessThanOrEqual(CLIENT_HEADERS_BUDGET_MS);
  });
});
