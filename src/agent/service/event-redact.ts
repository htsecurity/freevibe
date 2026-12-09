import { stripTerminal } from "../../lib/sanitize.js";
import { commandRedaction, redactSplit } from "../tools/redact-split.js";
import type { Redactor } from "../types.js";
import { revealDetail } from "./detail-reveal.js";
import type { AgentEventWire, ServiceEvent } from "./service-event.js";

/**
 * Redaction before the wire (web spec §1.2 event-pipeline.ts, §3.3 SC-13): no string reaches a client
 * without it. Every string (object keys included) becomes `stripTerminal(redact(stripTerminal(s)))`:
 * the first strip joins a secret an escape sequence was hiding in, the redactor replaces secrets, the
 * last strip removes anything the replacement could have joined. Command output (live run_command
 * lines, run_command results, `!` output) uses `redactCommandOutput`, which adds the project's own .env*
 * values. A tool call's `args` is JSON text: it is parsed, its strings redacted, and written back, so a
 * secret hidden behind JSON escapes (`\u001b` inside it, `\u0067hp_…`) is decoded before the redactor
 * sees it; args that do not parse (or nest too deeply) have their escapes decoded and are redacted as one
 * plain string. Pure; returns new objects.
 */

export type TextRedactor = Pick<Redactor, "redact">;
export type EventRedactor = Pick<Redactor, "redact" | "redactCommandOutput" | "commandOutputSnapshot">;

/** Deepest nesting redactValue walks; events are shallow JSON, so deeper input is a bug. */
const MAX_DEPTH = 64;

/** One string for the wire: terminal sequences stripped around the global redaction. */
export function redactText(text: string, redactor: TextRedactor): string {
  return stripTerminal(redactor.redact(stripTerminal(text)));
}

/**
 * Command output for the wire: the same, with the project's .env* values too, and a key split by an
 * invisible character caught (SEC-02). Streamed model text (redactText) keeps the plain rule: its hold-back
 * sends prefixes of the whole step's redaction, which taking characters out could break.
 */
export function redactOutput(text: string, redactor: Pick<Redactor, "redactCommandOutput" | "commandOutputSnapshot">): string {
  return stripTerminal(redactSplit(stripTerminal(text), commandRedaction(redactor)));
}

function walk(value: unknown, clean: (text: string) => string, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new Error("redactValue: value nested too deeply");
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((item) => walk(item, clean, depth + 1));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), walk(item, clean, depth + 1)]));
  }
  return value;
}

/** Every string inside a JSON-like value (keys included) through redactText. Numbers, booleans and null stay. */
export function redactValue<T>(value: T, redactor: TextRedactor): T {
  // walk() keeps the shape: it maps strings to strings and copies arrays and objects key by key.
  return walk(value, (text) => redactText(text, redactor), 0) as T;
}

const JSON_ESCAPE = /\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** JSON string escapes decoded in place, so text that is not valid JSON cannot hide a secret behind them. */
function decodeJsonEscapes(text: string): string {
  return text.replace(JSON_ESCAPE, (_match, code: string) => {
    if (code.startsWith("u")) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    return SIMPLE_ESCAPES[code] ?? code;
  });
}

/** A tool call's JSON args, redacted value by value (see the module comment). */
export function redactArgs(args: string, redactor: TextRedactor): string {
  try {
    return JSON.stringify(redactValue(JSON.parse(args) as unknown, redactor));
  } catch {
    // Not JSON, or nested past MAX_DEPTH: model-controlled input never throws here. It is redacted whole,
    // with its escapes decoded first, so it fails closed: the client gets plain text, not JSON to decode.
    return redactText(decodeJsonEscapes(args), redactor);
  }
}

/** A run_command result: its output is command output. */
function isCommandEnd(event: Extract<AgentEventWire, { readonly type: "tool-end" }>): boolean {
  return event.name === "run_command" || event.result.command !== undefined;
}

/** A core event for the wire. */
export function redactAgentEvent(event: AgentEventWire, redactor: EventRedactor): AgentEventWire {
  const clean = redactValue(event, redactor);
  if (event.type === "tool-start" && clean.type === "tool-start") return { ...clean, call: { ...clean.call, args: redactArgs(event.call.args, redactor) } };
  if (event.type === "tool-output" && clean.type === "tool-output") return { ...clean, line: redactOutput(event.line, redactor) };
  if (event.type === "tool-end" && clean.type === "tool-end" && isCommandEnd(event)) {
    const { fullOutput } = event.result;
    return {
      ...clean,
      result: { ...clean.result, content: redactOutput(event.result.content, redactor), ...(fullOutput !== undefined ? { fullOutput: redactOutput(fullOutput, redactor) } : {}) },
    };
  }
  return clean;
}

/** A service event for the wire. */
export function redactEvent(event: ServiceEvent, redactor: EventRedactor): ServiceEvent {
  if (event.type === "agent") return { type: "agent", event: redactAgentEvent(event.event, redactor) };
  // A card's shown paths and addresses keep their bidi characters, spelled ⟨U+…⟩ (S9a-R1-04, detail-reveal.ts).
  if (event.type === "prompt-open" && event.prompt.detail !== undefined) {
    return redactValue({ ...event, prompt: { ...event.prompt, detail: revealDetail(event.prompt.detail, redactor) } }, redactor);
  }
  const clean = redactValue(event, redactor);
  if (event.type === "shell-output" && clean.type === "shell-output") return { ...clean, output: redactOutput(event.output, redactor) };
  return clean;
}
