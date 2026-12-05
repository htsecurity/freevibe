import { describe, expect, it } from "vitest";
import type { Provider } from "../src/catalog/schema.js";
import { chatCheck, chatVerdict } from "../src/commands/test.js";
import { fakeFetch, jsonResponse, richCatalog } from "./helpers/catalog-files.js";

const alpha = richCatalog().providers.find((p) => p.id === "alpha") as Provider;
const KEY = "sk-chat-secret-0000001";
const access = { baseUrl: "https://api.example.com/v1", apiKey: KEY };

describe("test --chat", () => {
  it("maps chat statuses", () => {
    expect(chatVerdict(200)).toBe("ok");
    expect(chatVerdict(429)).toBe("rate_limited");
    expect(chatVerdict(401)).toBe("rejected");
    expect(chatVerdict(500)).toBe("error");
  });

  it("sends one tiny non-streaming completion to the given model", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ choices: [] }));
    const result = await chatCheck(alpha, access, "alpha-coder", { fetchImpl });
    expect(result.verdict).toBe("ok");
    const call = fetchImpl.calls[0];
    expect(call?.url).toBe("https://api.example.com/v1/chat/completions");
    expect(JSON.parse(String(call?.init.body))).toMatchObject({ model: "alpha-coder", max_tokens: 5, stream: false });
  });

  it("reports rate limits and redacts the key from errors", async () => {
    expect((await chatCheck(alpha, access, "m", { fetchImpl: fakeFetch(() => jsonResponse({ error: "slow down" }, 429)) })).verdict).toBe("rate_limited");
    const failed = await chatCheck(alpha, access, "m", { fetchImpl: fakeFetch(() => jsonResponse({ error: `bad ${KEY}` }, 500)) });
    expect(failed.verdict).toBe("error");
    expect(failed.detail).not.toContain(KEY);
  });
});
