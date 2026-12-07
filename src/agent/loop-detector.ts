import {
  callSignature, commandText, compilerDiagnostic, continuedCalls, DIAGNOSTIC_NOTE, firstErrorLine, isContinuation, resultFingerprint, testFailureDetail,
} from "./guards.js";
import { coerceToolName } from "./tools/coerce.js";
import type { FileDiff, HistoryEntry, ToolCall, ToolResult } from "./types.js";

export type LoopKind = "exact-repeat" | "oscillation" | "error-thrash" | "compiler-error" | "cycling" | "no-progress" | "text-repeat";

export interface LoopDetection {
  readonly kind: LoopKind;
  readonly summary: string;
  readonly suggestion: string;
  readonly occurrences: number;
}

/** One finished call of a step. `repeated`: the repeat guard handled it (see recordStep). */
export interface StepCall {
  readonly call: ToolCall;
  readonly result: ToolResult;
  readonly repeated?: boolean;
}

interface RecordedCall {
  /** Call signature + result fingerprint: the same call with the same result. */
  readonly key: string;
  readonly name: string;
  readonly ok: boolean;
  readonly error?: ErrorKey;
}

interface ErrorKey {
  readonly key: string;
  /** The first error line (the diagnostic when there is one), for notes. */
  readonly line: string;
  readonly diagnostic: boolean;
}

/** One rewrite of a file and the error the next failing command gave. */
interface Attempt {
  readonly label: string;
  readonly error?: ErrorKey;
}

type Novelty = "progress" | "novel" | "stale";

const MAX_CALL_HISTORY = 32;
const NO_PROGRESS_STEP_THRESHOLD = 8;
const SAME_ERROR_LIMIT = 3;
const RECENT_CALLS = 8;
const CYCLE_REWRITES = 3;
const LABEL_MAX = 80;
const TEXT_MIN = 40;
const TEXT_MAX = 240;
const TEXT_HISTORY = 8;
const TEXT_REPEATS = 3;
const NOT_OK = /^(?:not run|the tool failed|unknown tool|invalid arguments|the user declined|the command did not run)/i;

const toolName = (call: ToolCall): string => coerceToolName(call.name) ?? call.name;

function normalizeError(line: string): string {
  return line.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 140);
}

/**
 * A failed call's error: the first compiler/test diagnostic, else its first line that is not noise. A
 * failing test is keyed on why it failed too (as written, digits kept), so the same test failing with a
 * new assertion after an edit is a new error, not the same one.
 */
function errorOf(call: ToolCall, result: ToolResult): ErrorKey | undefined {
  if (result.ok) return undefined;
  const diagnostic = compilerDiagnostic(result.content);
  const detail = diagnostic === undefined ? undefined : testFailureDetail(result.content);
  if (diagnostic !== undefined && detail !== undefined) {
    const line = `${diagnostic} — ${detail.split("\n", 1)[0] ?? ""}`;
    return { key: `diag:${diagnostic}\u0000${detail}`, line, diagnostic: true };
  }
  if (diagnostic !== undefined) return { key: `diag:${diagnostic}`, line: diagnostic, diagnostic: true };
  const line = firstErrorLine(result.content);
  return { key: `${toolName(call)}:${normalizeError(line)}`, line, diagnostic: false };
}

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > LABEL_MAX ? `${flat.slice(0, LABEL_MAX - 1)}…` : flat;
};

/** How a rewrite is listed in the cycling note. */
function attemptLabel(call: ToolCall, diff: FileDiff): string {
  try {
    const args = JSON.parse(call.args) as unknown;
    if (typeof args === "object" && args !== null && "new_string" in args && "old_string" in args) {
      return `replaced "${oneLine(String(args.old_string))}" with "${oneLine(String(args.new_string))}"`;
    }
  } catch {
    // unparsable arguments: describe the diff instead
  }
  return `rewrote it (+${diff.added} −${diff.removed})`;
}

/** A tool result rebuilt from a saved history entry (no diff: the session file does not keep it). */
function replayed(call: ToolCall, content: string): ToolResult {
  const ok = toolName(call) === "run_command" ? /^exit 0\b/.test(content) : !NOT_OK.test(content);
  return { content, ok, summary: { en: "", es: "" } };
}

/**
 * Interactive & sandbox real-time loop detector, kept across continuation turns ("sigue").
 *
 * Progress is a new file diff, a command with a new (command, exit code, output), or a command's first
 * success after failures. Reading something new is neutral. It catches exact repeats, alternating cycles
 * (A->B->A->B), the same error or compiler diagnostic over and over, the same file rewritten while the
 * build keeps failing with an error it already had (cycling), steps that bring nothing new, and repeated
 * assistant text.
 */
export class TurnLoopDetector {
  readonly #calls: RecordedCall[] = [];
  readonly #texts: string[] = [];
  readonly #seenCalls = new Set<string>();
  readonly #seenDiffs = new Set<string>();
  readonly #seenCommands = new Set<string>();
  readonly #failingCommands = new Set<string>();
  readonly #attempts = new Map<string, readonly Attempt[]>();
  #cycle: LoopDetection | undefined;
  #stepsSinceProgress = 0;
  #triggered = 0;

  /**
   * The detector for a new turn: `current` kept when the prompt continues the task, else one seeded
   * from the continued task's saved calls (a reopened session), else a fresh one.
   */
  static forTurn(prompt: string, history: readonly HistoryEntry[], current?: TurnLoopDetector): TurnLoopDetector {
    if (!isContinuation(prompt)) return new TurnLoopDetector();
    if (current !== undefined) {
      current.#triggered = 0;
      return current;
    }
    const seeded = new TurnLoopDetector();
    for (const { call, content } of continuedCalls(history, prompt)) seeded.#observe(call, replayed(call, content));
    seeded.#cycle = undefined;
    return seeded;
  }

  /** Triggers this turn. */
  get triggerCount(): number {
    return this.#triggered;
  }

  /**
   * A step whose calls the repeat guard handled (`repeated`) is recorded but never triggers: the guard
   * owns identical repeats, and a run nobody answers must not end 'stuck' on one.
   */
  recordStep(calls: readonly StepCall[], assistantText: string): LoopDetection | undefined {
    const novelty = calls.map(({ call, result }) => this.#observe(call, result));
    if (calls.some((observed) => observed.repeated === true)) return undefined;
    if (novelty.includes("progress")) this.#stepsSinceProgress = 0;
    else if (novelty.length > 0 && novelty.every((n) => n === "stale")) this.#stepsSinceProgress += 1;
    const found = this.#textRepeat(assistantText) ?? this.#exactRepeat() ?? this.#oscillation() ?? this.#takeCycle() ?? this.#sameError() ?? this.#noProgress();
    if (found !== undefined) this.#triggered += 1;
    return found;
  }

  /** Records one call; says whether it was progress, new information, or nothing new. */
  #observe(call: ToolCall, result: ToolResult): Novelty {
    const fingerprint = resultFingerprint(result.content);
    const key = `${callSignature(call)}\u0000${fingerprint}`;
    const novel = !this.#seenCalls.has(key);
    this.#seenCalls.add(key);
    const error = errorOf(call, result);
    let progress = result.diff !== undefined && this.#rewrote(call, result.diff);
    if (toolName(call) === "run_command") progress = this.#ran(commandText(call), fingerprint, result.ok, error) || progress;
    this.#calls.push({ key, name: toolName(call), ok: result.ok, ...(error ? { error } : {}) });
    if (this.#calls.length > MAX_CALL_HISTORY) this.#calls.shift();
    if (progress) return "progress";
    return novel ? "novel" : "stale";
  }

  /** A file diff: a new attempt on that file; progress when this exact change was never made before. */
  #rewrote(call: ToolCall, diff: FileDiff): boolean {
    this.#attempts.set(diff.path, [...(this.#attempts.get(diff.path) ?? []), { label: attemptLabel(call, diff) }]);
    const key = resultFingerprint(`${diff.path}\u0000${JSON.stringify(diff.lines)}`);
    if (this.#seenDiffs.has(key)) return false;
    this.#seenDiffs.add(key);
    return true;
  }

  /** A command: progress for a new (command, exit code, output) or its first success after failures. */
  #ran(command: string, fingerprint: string, ok: boolean, error: ErrorKey | undefined): boolean {
    const triple = `${command}\u0000${fingerprint}`;
    const fresh = !this.#seenCommands.has(triple);
    this.#seenCommands.add(triple);
    if (ok) {
      const recovered = this.#failingCommands.delete(command);
      if (recovered) this.#attempts.clear();
      return fresh || recovered;
    }
    this.#failingCommands.add(command);
    if (error !== undefined) this.#resolveAttempts(error);
    return fresh;
  }

  /** The failing command's error closes every open attempt; a file going in circles becomes a cycle. */
  #resolveAttempts(error: ErrorKey): void {
    for (const [path, attempts] of [...this.#attempts]) {
      if (attempts.every((attempt) => attempt.error !== undefined)) continue;
      const resolved = attempts.map((attempt) => (attempt.error === undefined ? { ...attempt, error } : attempt));
      this.#attempts.set(path, resolved);
      const again = resolved.filter((attempt) => attempt.error?.key === error.key).length;
      if (resolved.length < CYCLE_REWRITES || again < 2) continue;
      this.#cycle = cyclingNote(path, resolved);
      this.#attempts.delete(path);
    }
  }

  #takeCycle(): LoopDetection | undefined {
    const cycle = this.#cycle;
    this.#cycle = undefined;
    return cycle;
  }

  #textRepeat(assistantText: string): LoopDetection | undefined {
    const trimmed = assistantText.trim().slice(0, TEXT_MAX);
    if (trimmed.length < TEXT_MIN) return undefined;
    this.#texts.push(trimmed);
    if (this.#texts.length > TEXT_HISTORY) this.#texts.shift();
    const sameTextCount = this.#texts.filter((t) => t === trimmed).length;
    if (sameTextCount < TEXT_REPEATS) return undefined;
    return {
      kind: "text-repeat",
      occurrences: sameTextCount,
      summary: "Assistant is repeating the exact same response without progressing.",
      suggestion: "Break the pattern: summarize findings briefly, pick a concrete different action, or stop and ask the user.",
    };
  }

  /** The same call with the same result 3+ times in a row. */
  #exactRepeat(): LoopDetection | undefined {
    const last = this.#calls.at(-1);
    if (last === undefined) return undefined;
    let trailingSame = 0;
    for (let i = this.#calls.length - 1; i >= 0 && this.#calls[i]?.key === last.key; i -= 1) trailingSame += 1;
    if (trailingSame < 3) return undefined;
    return {
      kind: "exact-repeat",
      occurrences: trailingSame,
      summary: `Repeated identical call "${last.name}" ${trailingSame} times in a row.`,
      suggestion: "Stop calling the same tool with identical arguments. Inspect the previous result or switch approach.",
    };
  }

  /** A -> B -> A -> B (period 2) or A -> B -> C -> A -> B -> C (period 3), with the same results. */
  #oscillation(): LoopDetection | undefined {
    const keys = this.#calls.map((c) => c.key);
    const n = keys.length;
    if (n >= 4 && keys[n - 4] !== keys[n - 3] && keys[n - 4] === keys[n - 2] && keys[n - 3] === keys[n - 1]) {
      return {
        kind: "oscillation",
        occurrences: 2,
        summary: `Detected alternating tool loop (${this.#calls[n - 2]?.name} <-> ${this.#calls[n - 1]?.name}).`,
        suggestion: "You are oscillating between two calls without converging. Step back, check root cause, or consult the advisor.",
      };
    }
    if (n >= 6 && keys.slice(n - 6, n - 3).join("|") === keys.slice(n - 3).join("|")) {
      return {
        kind: "oscillation",
        occurrences: 2,
        summary: "Detected repeating 3-step tool cycle.",
        suggestion: "Break out of the 3-step cycle by changing strategy or consulting the advisor.",
      };
    }
    return undefined;
  }

  /** The same error (or compiler diagnostic) 3+ times among the recent calls. */
  #sameError(): LoopDetection | undefined {
    const error = this.#calls.at(-1)?.error;
    if (error === undefined) return undefined;
    const last = this.#calls.at(-1);
    const sameErr = this.#calls.slice(-RECENT_CALLS).filter((c) => c.error?.key === error.key).length;
    if (sameErr < SAME_ERROR_LIMIT) return undefined;
    if (error.diagnostic) {
      return {
        kind: "compiler-error",
        occurrences: sameErr,
        summary: `The same compiler diagnostic ${sameErr} times: ${error.line}`,
        suggestion: DIAGNOSTIC_NOTE,
      };
    }
    return {
      kind: "error-thrash",
      occurrences: sameErr,
      summary: `Same error repeated ${sameErr} times on "${last?.name ?? "tool"}".`,
      suggestion: "Stop retrying the failing action. Diagnose why it fails or propose an alternative.",
    };
  }

  /** Many steps in a row that brought nothing new (no new diff, command result or information). */
  #noProgress(): LoopDetection | undefined {
    if (this.#stepsSinceProgress < NO_PROGRESS_STEP_THRESHOLD) return undefined;
    this.#stepsSinceProgress = 0; // fires once per streak, not on every following step
    return {
      kind: "no-progress",
      occurrences: NO_PROGRESS_STEP_THRESHOLD,
      summary: `${NO_PROGRESS_STEP_THRESHOLD} consecutive tool steps that brought no new file change, command result or information.`,
      suggestion: "Synthesize what you already know and either apply edits, consult the advisor, or give your final answer.",
    };
  }
}

/** The cycling note: the approaches already tried on the file, and the error each one ended with. */
function cyclingNote(path: string, attempts: readonly Attempt[]): LoopDetection {
  const tried = attempts.map((attempt, i) => `${i + 1}. ${attempt.label} → ${attempt.error?.line ?? "?"}`).join("\n");
  return {
    kind: "cycling",
    occurrences: attempts.length,
    summary: `"${path}" rewritten ${attempts.length} times while the same command keeps failing with an error it already gave.`,
    suggestion: `Approaches already tried on ${path}:\n${tried}\nThese go in circles. Do not rewrite this file the same way again: read the failing piece's docs or source, or pick a different approach.`,
  };
}
