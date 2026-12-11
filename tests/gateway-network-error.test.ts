/**
 * A network failure's message names what the socket said, not only "fetch failed": Node's fetch puts
 * the reason ("other side closed") and its code on `cause`. The cause here is injected, so the test does
 * not depend on the operating system's own error strings.
 */
import { describe, expect, it } from "vitest";
import type { Provider } from "../src/catalog/schema.js";
import { sendChat, UpstreamError } from "../src/gateway/upstream.js";
import { testCatalog } from "./helpers/fixtures.js";

const alpha = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }).providers.find((item) => item.id === "alpha") as Provider;
const target = { provider: alpha, model: "alpha-coder", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k" };
const body = { model: "alpha-coder", messages: [{ role: "user", content: "hi" }] };

async function failureFor(error: Error): Promise<UpstreamError> {
  const sent = sendChat(target, body, { clientSignal: new AbortController().signal, fetchImpl: () => Promise.reject(error) });
  return sent.then(() => { throw new Error("answered"); }, (thrown: unknown) => thrown as UpstreamError);
}

describe("a network failure's message", () => {
  it("adds the cause's own words and code", async () => {
    const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
    const failure = await failureFor(new TypeError("fetch failed", { cause }));
    expect(failure).toBeInstanceOf(UpstreamError);
    expect(failure).toMatchObject({ kind: "network", message: "fetch failed: other side closed (UND_ERR_SOCKET)", unreachable: false });
  });

  it("keeps the code alone when the cause says nothing more, and the message alone with no cause", async () => {
    expect((await failureFor(new TypeError("fetch failed", { cause: Object.assign(new Error(""), { code: "ECONNRESET" }) }))).message).toBe("fetch failed (ECONNRESET)");
    expect((await failureFor(new TypeError("fetch failed"))).message).toBe("fetch failed");
  });
});
