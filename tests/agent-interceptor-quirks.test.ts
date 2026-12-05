import { describe, expect, it } from "vitest";
import { applyOutgoingQuirks, stripForProvider } from "../src/agent/gateway/quirks.js";

/** Spec §2.2 job 2 and §6.5: vendor fields echo only to the provider that produced them. */

const history = {
  model: "alpha-coder",
  stream: true,
  messages: [
    { role: "user", content: "hola" },
    {
      role: "assistant",
      content: null,
      freevibe_origin: "gemini",
      reasoning: "r",
      reasoning_content: "rc",
      reasoning_details: [{ type: "reasoning.text", text: "x" }],
      extra_content: { google: { thought_signature: "sig-msg" } },
      tool_calls: [{ id: "fv0000001", type: "function", function: { name: "read_file", arguments: "{}" }, extra_content: { google: { thought_signature: "sig" } } }],
    },
    { role: "tool", tool_call_id: "fv0000001", content: "x" },
    { role: "assistant", content: "fin", freevibe_origin: "kilo", reasoning_details: [{ type: "reasoning.text", text: "k" }] },
  ],
};

describe("outgoing quirks", () => {
  it("always removes freevibe_origin and strips vendor fields sent to another provider", () => {
    const out = stripForProvider(history, "kilo");
    const [user, gemini, tool, kilo] = out.messages as Record<string, unknown>[];
    expect(user).toEqual({ role: "user", content: "hola" });
    expect(gemini).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "fv0000001", type: "function", function: { name: "read_file", arguments: "{}" } }],
    });
    expect(tool).toEqual({ role: "tool", tool_call_id: "fv0000001", content: "x" });
    // Same origin: reasoning_details echo back, the origin tag never does.
    expect(kilo).toEqual({ role: "assistant", content: "fin", reasoning_details: [{ type: "reasoning.text", text: "k" }] });
  });

  it("echoes vendor fields only to the provider that produced them", () => {
    const out = stripForProvider(history, "gemini");
    const gemini = (out.messages as Record<string, unknown>[])[1];
    expect(gemini).not.toHaveProperty("freevibe_origin");
    expect(gemini).toMatchObject({
      reasoning_details: [{ type: "reasoning.text", text: "x" }],
      extra_content: { google: { thought_signature: "sig-msg" } },
      tool_calls: [{ extra_content: { google: { thought_signature: "sig" } } }],
    });
    expect(gemini).toMatchObject({ reasoning: "r", reasoning_content: "rc" });
    const kilo = (out.messages as Record<string, unknown>[])[3];
    expect(kilo).toEqual({ role: "assistant", content: "fin" });
  });

  it("does not mutate the input and keeps other fields", () => {
    const copy = JSON.parse(JSON.stringify(history)) as typeof history;
    const out = stripForProvider(history, "beta");
    expect(history).toEqual(copy);
    expect(out).toMatchObject({ model: "alpha-coder", stream: true });
  });

  it("works on the JSON string body sendChat produces, and leaves other bodies alone", () => {
    const body = applyOutgoingQuirks(JSON.stringify(history), "kilo");
    expect(body).not.toContain("freevibe_origin");
    expect(body).not.toContain("thought_signature");
    expect(applyOutgoingQuirks("not json", "kilo")).toBe("not json");
    expect(applyOutgoingQuirks(JSON.stringify({ model: "m" }), "kilo")).toBe(JSON.stringify({ model: "m" }));
  });
});
