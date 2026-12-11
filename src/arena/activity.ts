/**
 * What a lane is doing, read from its agent events: thinking while a request is out, writing a file,
 * running a command, reading, waiting for a rate limit. Paths and commands come from the model, so they
 * are stripped of terminal controls, redacted and shortened before any UI sees them.
 */
import { redactWith } from "../agent/fs/secret-set.js";
import type { AgentEvent, ToolCall } from "../agent/types.js";
import { safeLabel, stripTerminal } from "../lib/sanitize.js";
import type { LaneActivity } from "./types.js";

const LABEL_CHARS = 160;

/** A model- or provider-written string, made safe to show and store. */
export function cleanText(text: string, secrets: readonly string[], max = LABEL_CHARS): string {
  return safeLabel(redactWith(stripTerminal(text), secrets), max);
}

function argument(call: ToolCall, name: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(call.args);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value: unknown = (parsed as Record<string, unknown>)[name];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

const WRITE_TOOLS = new Set(["write_file", "edit_file"]);
const READ_TOOLS = new Set(["read_file", "list_files", "grep", "project_map"]);
const WEB_TOOLS = new Set(["web_search", "web_fetch"]);

function toolActivity(call: ToolCall, name: string, secrets: readonly string[]): LaneActivity {
  if (WRITE_TOOLS.has(name)) return { kind: "writing", path: cleanText(argument(call, "path") ?? "", secrets) };
  if (name === "run_command") return { kind: "running", command: cleanText(argument(call, "command") ?? "", secrets) };
  if (READ_TOOLS.has(name)) return { kind: "reading", path: cleanText(argument(call, "path") ?? argument(call, "pattern") ?? ".", secrets) };
  if (WEB_TOOLS.has(name)) return { kind: "browsing" };
  return { kind: "tool", name: cleanText(name, secrets, 40) };
}

/** The activity after `event`, or undefined when the event does not change it. */
export function activityAfter(event: AgentEvent, secrets: readonly string[]): LaneActivity | undefined {
  switch (event.type) {
    case "step-start":
    case "attempt":
      return { kind: "thinking" };
    case "tool-start":
      return toolActivity(event.call, event.name, secrets);
    case "countdown":
      return { kind: "waiting", seconds: event.secondsLeft };
    default:
      return undefined;
  }
}
