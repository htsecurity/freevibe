/**
 * Units of the agent loop (S11): provider-neutral history (§6.5, §2.7 step 3), the §6.4 guard checks,
 * and the tool registry (§4.1 schemas, compact profile, §6.1 size budget).
 */
import { describe, expect, it } from "vitest";
import { createDenyContext } from "../src/agent/fs/deny.js";
import {
  argsAreObjects,
  callSignature,
  classifyFinish,
  hasCodeFence,
  hasToolMarkup,
  privacyWorse,
} from "../src/agent/guards.js";
import { CALL_ID_PATTERN, answerCalls, buildChatRequest, canonicalCalls, newCallId, toWireMessages, unansweredCalls } from "../src/agent/history.js";
import { promptChars, TOOL_SCHEMAS_MAX_CHARS } from "../src/agent/prompt.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { createFileLedger } from "../src/agent/tools/file-ledger.js";
import { compactDef, createToolRegistry } from "../src/agent/tools/index.js";
import type { HistoryEntry, ToolCall } from "../src/agent/types.js";
import { createTempProject } from "./helpers/temp-project.js";

const ORIGIN = { provider: "alpha", model: "m" };

describe("history: ids (§2.7 step 3)", () => {
  it("makes fv + 7 base-36 ids that never repeat a taken one", () => {
    const taken = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      const id = newCallId(taken);
      expect(id).toMatch(CALL_ID_PATTERN);
      expect(taken.has(id)).toBe(false);
      taken.add(id);
    }
    expect(CALL_ID_PATTERN.test("fv1234567")).toBe(true);
    expect(CALL_ID_PATTERN.test("call_1")).toBe(false);
  });

  it("canonicalises received calls: missing, reused and long ids all become unique canonical ids", () => {
    const history: HistoryEntry[] = [{ role: "assistant", text: "", toolCalls: [{ id: "fvaaaaaaa", name: "grep", args: "{}" }], origin: ORIGIN }];
    const calls: ToolCall[] = [
      { id: "", name: "read_file", args: '{"path":"a"}' },
      { id: "same", name: "read_file", args: '{"path":"b"}' },
      { id: "same", name: "list_files", args: "{}" },
    ];
    const out = canonicalCalls(calls, history);
    expect(out.map((call) => call.id).every((id) => CALL_ID_PATTERN.test(id))).toBe(true);
    expect(new Set([...out.map((call) => call.id), "fvaaaaaaa"]).size).toBe(4);
    expect(out.map((call) => [call.name, call.args])).toEqual(calls.map((call) => [call.name, call.args]));
    expect(calls[0]?.id).toBe("");
  });
});

describe("history: serialization (§6.5)", () => {
  it("serializes every role, tags assistants with their origin and echoes vendor fields", () => {
    const history: HistoryEntry[] = [
      { role: "user", text: "hi" },
      { role: "assistant", text: "", toolCalls: [{ id: "fv0000001", name: "read_file", args: '{"path":"a"}' }], origin: ORIGIN, vendor: { reasoning_details: [1] } },
      { role: "tool", callId: "fv0000001", name: "read_file", content: "1: x" },
      { role: "assistant", text: "done", toolCalls: [], origin: { provider: "beta", model: "n" } },
    ];
    expect(toWireMessages(history)).toEqual([
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "fv0000001", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }],
        freevibe_origin: "alpha",
        reasoning_details: [1],
      },
      { role: "tool", tool_call_id: "fv0000001", content: "1: x" },
      { role: "assistant", content: "done", freevibe_origin: "beta" },
    ]);
  });

  it("builds a streaming request with the system message first and no sampling fields", () => {
    const request = buildChatRequest({ model: "freevibe/agent", system: "S", history: [{ role: "user", text: "u" }], tools: [] });
    expect(request).toEqual({ model: "freevibe/agent", stream: true, messages: [{ role: "system", content: "S" }, { role: "user", content: "u" }] });
  });

  it("answers every unanswered call right after its assistant message", () => {
    const history: HistoryEntry[] = [
      { role: "assistant", text: "", toolCalls: [{ id: "fv0000001", name: "a", args: "{}" }, { id: "fv0000002", name: "b", args: "{}" }], origin: ORIGIN },
      { role: "tool", callId: "fv0000001", name: "a", content: "ok" },
    ];
    expect(unansweredCalls(history)).toEqual([{ id: "fv0000002", name: "b" }]);
    const answered = answerCalls(history, "interrupted by the user");
    expect(unansweredCalls(answered)).toEqual([]);
    expect(answered[2]).toEqual({ role: "tool", callId: "fv0000002", name: "b", content: "interrupted by the user" });
    expect(history).toHaveLength(2);
  });
});

describe("guards (§6.4)", () => {
  it("spots tool-call markup in text, only for known tools in the JSON form", () => {
    expect(hasToolMarkup("<tool_call>{}</tool_call>")).toBe(true);
    expect(hasToolMarkup("text <|tool_call|> x")).toBe(true);
    expect(hasToolMarkup('{"name": "read_file", "arguments": {"path": "a"}}')).toBe(true);
    expect(hasToolMarkup('{"name":"bash","arguments":"ls"}')).toBe(true);
    expect(hasToolMarkup('{"name":"bob","arguments":{}}')).toBe(false);
    expect(hasToolMarkup("Use read_file to look.")).toBe(false);
  });

  it("spots code fences", () => {
    expect(hasCodeFence("x\n```js\ny\n```")).toBe(true);
    expect(hasCodeFence("`inline`")).toBe(false);
  });

  it("signs a call by tool name and sorted-key JSON", () => {
    const a = callSignature({ id: "1", name: "read_file", args: '{"path":"a","offset":1}' });
    const b = callSignature({ id: "2", name: "read", args: '{ "offset": 1, "path": "a" }' });
    expect(a).toBe(b);
    expect(callSignature({ id: "3", name: "read_file", args: '{"path":"b"}' })).not.toBe(a);
  });

  it("A15.6: arguments must all parse as JSON objects", () => {
    expect(argsAreObjects([{ id: "1", name: "x", args: '{"a":1}' }, { id: "2", name: "y", args: "" }])).toBe(true);
    expect(argsAreObjects([{ id: "1", name: "x", args: '{"a":1' }])).toBe(false);
    expect(argsAreObjects([{ id: "1", name: "x", args: "[1]" }])).toBe(false);
  });

  it("privacy gets worse from no/local to anything that leaves or may train", () => {
    expect(privacyWorse("no", "yes")).toBe(true);
    expect(privacyWorse("local", "unknown")).toBe(true);
    expect(privacyWorse("no", "local")).toBe(false);
    expect(privacyWorse("yes", "no")).toBe(false);
    expect(privacyWorse("unknown", "yes")).toBe(false);
  });

  it("classifies the finish", () => {
    const finish = (reason: "stop" | "tool_calls" | "length" | "unknown", text: string, calls: ToolCall[]) =>
      classifyFinish({ type: "finish", reason, text, toolCalls: calls }, true);
    const call: ToolCall = { id: "1", name: "read_file", args: "{}" };
    expect(finish("stop", "", [])).toBe("empty");
    expect(finish("tool_calls", "words", [])).toBe("empty");
    expect(finish("length", "", [])).toBe("empty");
    expect(finish("length", "x", [call])).toBe("length-cut");
    expect(finish("unknown", "", [{ ...call, args: "{" }])).toBe("unknown-malformed");
    expect(finish("unknown", "", [call])).toBe("calls");
    expect(finish("stop", "<tool_call>", [])).toBe("markup-leak");
    expect(finish("stop", "hello", [])).toBe("text");
    expect(classifyFinish({ type: "finish", reason: "stop", text: "<tool_call>", toolCalls: [] }, false)).toBe("text");
  });
});

describe("tool registry (§4.1)", () => {
  it("offers the six tools in order, grep dropped and descriptions cut in the compact profile", async () => {
    const project = await createTempProject();
    try {
      const registry = createToolRegistry({
        deny: await createDenyContext(project.root),
        ledger: createFileLedger(),
        grants: createGrantStore(),
        shell: { kind: "bash", label: "/bin/bash" },
      });
      expect(registry.defs(false).map((def) => def.function.name)).toEqual(["read_file", "write_file", "edit_file", "list_files", "grep", "run_command", "project_map"]);
      const compact = registry.defs(true);
      expect(compact.map((def) => def.function.name)).toEqual(["read_file", "write_file", "edit_file", "list_files", "run_command", "project_map"]);
      for (const def of compact) expect(def.function.description).toMatch(/^[^.]*\.$/);
      expect(registry.find("bash")?.name).toBe("run_command");
      expect(registry.find("functions.read_file")?.name).toBe("read_file");
      expect(registry.find("teleport")).toBeUndefined();
      expect(registry.find("grep", true)).toBeUndefined();
    } finally {
      await project.cleanup();
    }
  });

  it("keeps the real schemas within TOOL_SCHEMAS_MAX_CHARS (§6.1) for the shell labels in use", async () => {
    const project = await createTempProject();
    try {
      for (const label of ["/bin/bash", "/bin/bash (copia aislada)", "PowerShell 7", "x".repeat(27)]) {
        const registry = createToolRegistry({
          deny: await createDenyContext(project.root),
          ledger: createFileLedger(),
          grants: createGrantStore(),
          shell: { kind: "bash", label },
        });
        expect(promptChars("", registry.defs(false))).toBeLessThanOrEqual(TOOL_SCHEMAS_MAX_CHARS);
      }
    } finally {
      await project.cleanup();
    }
  });

  it("cuts a description to its first sentence", () => {
    const def = compactDef({ type: "function", function: { name: "x", description: "First one. Second one.", parameters: {} } });
    expect(def.function.description).toBe("First one.");
  });
});
