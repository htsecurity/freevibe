import { describe, expect, it } from "vitest";
import { transcriptFromHistory } from "../src/agent/service/transcript.js";
import type { HistoryEntry } from "../src/agent/types.js";

const SECRET = "sk-transcript-secret-123";
const redactor = { redact: (text: string) => text.replaceAll(SECRET, "[redacted]") };
const origin = { provider: "groq", model: "m" };

/** Web spec §1.2 transcript.ts: what a resumed session shows, as items (the TUI's resume replay). */
describe("transcriptFromHistory", () => {
  it("lists user messages, answers with text and loop notices in order; tool traffic and empty answers are not shown", () => {
    const entries: HistoryEntry[] = [
      { role: "user", text: "arregla los tests" },
      { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read_file", args: "{}" }], origin },
      { role: "tool", callId: "c1", name: "read_file", content: "file body" },
      { role: "note", kind: "loop", loopKind: "repeat", summary: "same call", text: "guidance for the model" },
      { role: "assistant", text: "**Hecho**", toolCalls: [], origin },
    ];
    expect(transcriptFromHistory(entries, redactor)).toEqual([
      { id: "h0", kind: "user", text: "arregla los tests" },
      { id: "h3", kind: "notice", notice: { kind: "loop-detected", loopKind: "repeat", summary: "same call" } },
      { id: "h4", kind: "assistant", text: "**Hecho**", origin },
    ]);
  });

  it("reads a legacy loop note stored as a user message as a notice", () => {
    const legacy = transcriptFromHistory([{ role: "user", text: "[Loop Detector: repeat] same call\nguidance" }], redactor);
    expect(legacy.map((item) => item.kind)).toEqual(["notice"]);
  });

  it("redacts and strips every string, the stored handoff included, and ends with it", () => {
    const items = transcriptFromHistory([
      { role: "user", text: `mi clave \x1b[31m${SECRET}\x1b[0m` },
      { role: "assistant", text: `ok ${SECRET.slice(0, 5)}\x1b]0;t\x07${SECRET.slice(5)}`, toolCalls: [], origin: { provider: "p\x1b[1m", model: SECRET } },
    ], redactor, { objective: `usa ${SECRET}`, files: ["a\x1b[2K.ts"], failing: { command: `curl -H ${SECRET}`, error: "x" }, ended: "done" });
    expect(items).toEqual([
      { id: "h0", kind: "user", text: "mi clave [redacted]" },
      { id: "h1", kind: "assistant", text: "ok [redacted]", origin: { provider: "p", model: "[redacted]" } },
      { id: "handoff", kind: "handoff", handoff: { objective: "usa [redacted]", files: ["a.ts"], failing: { command: "curl -H [redacted]", error: "x" }, ended: "done" } },
    ]);
  });
});
