import type { InputImage } from "../direct/image-format.js";
import type { Localized } from "../catalog/schema.js";
import type { FailureKind } from "../gateway/retry.js";
import type { PrivacyClass } from "../usage/types.js";
import type {
  Executor,
  GateDecision,
  HostExecutor,
  LostReason,
  RequestGate,
  SandboxEvent,
  SandboxExecutor,
} from "./sandbox/types.js";

/* ───────────────────────── Wire format (OpenAI chat completions) ───────────────────────── */

export interface ToolDef {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

export interface WireToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

/** A message as sent to the gateway (§6.5 "Serialized"). */
export type WireMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly tool_calls?: readonly WireToolCall[];
      /** Provider id that produced this message; the interceptor strips it before sending upstream. */
      readonly freevibe_origin?: string;
      readonly reasoning_details?: unknown;
      readonly extra_content?: unknown;
    }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string };

export type EffortLevel = "low" | "medium" | "high" | "max";

export interface ChatRequest {
  /** Ephemeral raster inputs are never part of the persisted text history. */
  readonly images?:readonly InputImage[];
  /** A route alias (freevibe/agent…) or provider/model. */
  readonly model: string;
  readonly messages: readonly WireMessage[];
  /** Absent in chat-only mode. */
  readonly tools?: readonly ToolDef[];
  readonly stream: boolean;
  /** Optional reasoning effort hint for providers that support it. */
  readonly effort?: EffortLevel;
  /** Stable per session; the gateway sends it to OpenRouter as `session_id` (sticky routing, its cache). */
  readonly sessionId?: string;
  /**
   * Most output tokens the answer may use, sent as `max_tokens`. The agent leaves it out (a cut answer
   * breaks a tool call); a one-shot call with a spend ceiling (the arena judge) sets it so its worst
   * case is known before it is sent.
   */
  readonly maxTokens?: number;
  /**
   * A pinned one-shot call with no fallback (the arena judge): while the provider keeps sending keep-alive
   * comments, the gateway waits for the first token up to PATIENT_FIRST_DATA_MAX_MS instead of giving up
   * after STREAM_FIRST_DATA_TIMEOUT_MS to try another provider. A provider that sends nothing still fails then.
   */
  readonly patientFirstToken?: boolean;
}

/* ───────────────────────── Transport (§2.7 steps 4–6; slice S8) ───────────────────────── */

/** A complete tool call as the model sent it; `args` is the raw arguments text. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: string;
}

export type FinishReason = "stop" | "tool_calls" | "length" | "content_filter" | "unknown";

export interface TokenUsage {
  readonly prompt: number;
  readonly completion: number;
  /** Prompt tokens served from the provider's prompt cache (billed cheaper or free). */
  readonly cached?: number;
  /** Prompt tokens written to the provider's prompt cache (billed above the input price). */
  readonly cacheWrite?: number;
  /** What the provider says it charged, in USD (OpenRouter `usage.cost`). */
  readonly costUsd?: number;
}

/** One sanitized entry of the gateway's `attempts[]` on a failed request. */
export interface AttemptSummary {
  readonly provider: string;
  readonly model: string;
  readonly kind: FailureKind | "cooldown" | "no_key";
  readonly status?: number;
  /** The gateway's own words for this attempt (already redacted by the gateway), on one line. */
  readonly message?: string;
  /** A `cooldown` attempt: the failure that benched the target (auth, not_found… is a setup problem, not a quota). */
  readonly reason?: FailureKind;
}

export type TransportError =
  /** 429 all_providers_rate_limited. */
  | { readonly kind: "rate_limited"; readonly retryAfterMs?: number; readonly attempts: readonly AttemptSummary[] }
  /** 502 all_providers_failed. */
  | { readonly kind: "all_failed"; readonly attempts: readonly AttemptSummary[] }
  /** 503 no_providers. */
  | { readonly kind: "no_providers" }
  /** Any other non-2xx (e.g. a passed-through 400 context overflow). `message` is already one safe-ish line of at most 300 chars. */
  | { readonly kind: "http"; readonly status: number; readonly message: string }
  /** The stream ended or errored after the first byte without a finish. */
  | { readonly kind: "stream_broken"; readonly partialText: string }
  /** No SSE event for 90 s (cloud) / 300 s (local) after the headers. */
  | { readonly kind: "stall" }
  | { readonly kind: "aborted" }
  /** Could not reach our own embedded gateway. */
  | { readonly kind: "network"; readonly message: string };

/** Live status while a model writes a tool call (`✎ escribiendo src/app.ts… 4,1 kB`). */
export interface ToolProgressEvent {
  readonly type: "tool-progress";
  /** The call's index in the answer. */
  readonly index: number;
  readonly name: string;
  /** Characters of arguments received so far. */
  readonly chars: number;
  /** The `path` argument (or a coerce alias), decoded, once its string has closed. */
  readonly path?: string;
}

export type ChatEvent =
  /** From the response headers: which provider/model the router picked, and the attempt number. */
  | { readonly type: "served"; readonly provider: string; readonly model: string; readonly attempt?: number }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly chars: number; readonly text?: string }
  /** A tool call's arguments are still streaming: its size so far and, once complete, its `path`. */
  | ToolProgressEvent
  | {
      readonly type: "finish";
      readonly reason: FinishReason;
      readonly text: string;
      readonly toolCalls: readonly ToolCall[];
      readonly usage?: TokenUsage;
      /** Vendor fields to echo back to the same provider only (§6.5). */
      readonly vendor?: VendorFields;
    }
  | { readonly type: "error"; readonly error: TransportError };

export interface VendorFields {
  readonly reasoning_details?: unknown;
  readonly extra_content?: unknown;
}

export interface Transport {
  /**
   * Sends one request and yields its events; ends after exactly one `finish` or `error`.
   * At most one request is in flight per transport (a mutex), which lets the interceptor tie
   * upstream attempts to this request without any header.
   */
  send(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
}

/* ───────────────────────── Upstream tracking (§2.2; slice S7) ───────────────────────── */

export type UpstreamEvent =
  | { readonly type: "attempt"; readonly n: number; readonly provider: string; readonly model: string }
  | { readonly type: "upstream"; readonly provider: string; readonly model: string; readonly status: number }
  /** The model that really answered (x-kilo-resolved-model or the body's model), already passed through safeLabel. */
  | { readonly type: "served-model"; readonly provider: string; readonly model: string; readonly served: string };

/* ───────────────────────── History (§6.5; slice S11, persisted by S10) ───────────────────────── */

export interface AnswerOrigin {
  readonly provider: string;
  readonly model: string;
  readonly served?: string;
}

/** A follow-up to a running Grok turn. Display metadata only, never included
 * in messages sent to providers or copied from their response payloads. */
export interface TurnInstruction {
  readonly text:string;
  readonly during:"sent"|"received";
  readonly after:number;
}

export type HistoryEntry =
  | { readonly role: "user"; readonly text: string; readonly during?:TurnInstruction["during"]; readonly after?:number }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly toolCalls: readonly ToolCall[];
      readonly origin: AnswerOrigin;
      readonly vendor?: VendorFields;
    }
  | { readonly role: "tool"; readonly callId: string; readonly name: string; readonly content: string }
  /**
   * A note the agent adds for the model (the loop detector's guidance): sent as user content, shown
   * as a system notice, never as something the user typed.
   */
  | { readonly role: "note"; readonly kind: "loop"; readonly loopKind: string; readonly summary: string; readonly text: string };

/* ───────────────────────── Secrets (§4.6; slice S2) ───────────────────────── */

export interface Redactor {
  /** Global set: every tool output, session and history line. */
  redact(text: string): string;
  /** Global + the project's own .env* values: run_command and !cmd output only. */
  redactCommandOutput(text: string): string;
  /** Length of the longest known secret (the streaming hold-back is this minus one). */
  readonly longestSecret: number;
  /** True when a line break after this step cannot complete a literal across steps. */
  canEndLine?(text: string): boolean;
  /**
   * Re-checks the project's .env* files now, past the throttle. run_command calls it after a command ends,
   * before redacting the final output, so a .env the command itself just wrote is known (optional for fakes).
   */
  refresh?(): void;
  /**
   * The command redaction with the .env* set read once (optional for fakes): for code that redacts one text
   * in several passes (tools/redact-split.ts), since every redactCommandOutput call re-stamps the files.
   */
  commandOutputSnapshot?(): (text: string) => string;
}

/* ───────────────────────── Permissions (§5; slice S4) ───────────────────────── */

/**
 * `full` runs what its closed grammar accepts; `accept-all` (spec 2026-12-11) runs every visible command that
 * is not red, on the host only. Both are session-only (app/modes.ts SESSION_ONLY_MODES).
 */
export type PermissionMode = "ask" | "auto-edit" | "auto" | "full" | "accept-all" | "plan";

export type CommandLevel = "auto" | "other" | "amber" | "red";

export interface CommandClassification {
  readonly level: CommandLevel;
  /** Has an unquoted operator other than `&&` (pipes, redirects, `;`, substitutions…). */
  readonly compound: boolean;
  /** Plain-language reasons shown in the prompt (amber/red, protected paths). */
  readonly reasons: readonly Localized[];
  /** npm test, node file.js… (adds the "runs project code" line to option 2). */
  readonly runsProjectCode: boolean;
  /** Contains C0/C1, bidi or zero-width characters (red box, no session grant). */
  readonly invisible: boolean;
  /** Whether "Sí, y no volver a preguntar por «…» en esta sesión" may be offered. */
  readonly grantable: boolean;
  /** The command reaches the network (fetch, install, clone, push): data can leave this computer. */
  readonly network: boolean;
  /** Runs code or a command written in an argument (`node -e`, `sh -c`, `git -c`, `find -exec`): Full mode still asks. */
  readonly runsHiddenCommand: boolean;
  /** A plain project test or build command (`npm test`, `npm run build`, `pytest`, `make`, `cargo test`): Auto mode runs it. */
  readonly projectTask: boolean;
  /** Every command in it is on Full mode's list of local commands (permissions/full-allowlist.ts); absent means not. */
  readonly knownLocal?: boolean;
  /** Full mode's closed grammar (permissions/full-grammar.ts) accepts the raw command; absent means not. Full needs both. */
  readonly fullGrammar?: boolean;
  /**
   * Runs text the classifier never read as commands (fed to a shell, computed, set in git's config or the
   * environment, run by a tool such as `awk 'system(…)'`). Accept all asks; absent counts as yes.
   */
  readonly unreadCode?: boolean;
  /**
   * The classifier's rules fit the shell that runs it: bash, Git Bash or /bin/sh, the same as the
   * session's (run-command.ts). Accept all runs nothing unasked otherwise; absent means not.
   */
  readonly trustedShell?: boolean;
}

export interface DiffLine {
  readonly kind: "context" | "add" | "remove";
  /** Line number in the new file for context/add, in the old file for remove. */
  readonly line: number;
  readonly text: string;
}

export interface FileDiff {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly isNewFile: boolean;
  /** Unified hunks with 3 lines of context, computed from the exact bytes that will be written. */
  readonly lines: readonly DiffLine[];
}

export type PermissionRequest =
  | { readonly kind: "mcp"; readonly protocol?: "acp"; readonly server: string; readonly endpoint: string; readonly tool: string; readonly arguments: string; readonly requestedBy: AnswerOrigin }
  | { readonly kind: "file"; readonly tool: "write_file" | "edit_file"; readonly diff: FileDiff; readonly requestedBy: AnswerOrigin }
  | {
      readonly kind: "command";
      readonly command: string;
      /** Display path of the working folder. */
      readonly cwd: string;
      readonly shell: string;
      readonly timeoutSeconds: number;
      readonly why?: string;
      readonly classification: CommandClassification;
      readonly requestedBy: AnswerOrigin;
      /**
       * Auto on the host would run this project task, but the AI wrote something since the user last let
       * the project's code run (permissions/changes.ts): the dirty card. Allow lets it run once,
       * allow-session accepts the risk for the session.
       */
      readonly afterChanges?: true;
      /**
       * Another agent works on a related root (web spec F4, set from S3): the dirty card then offers no
       * option 3, and the core refuses a forged one (permissions/prompt-rules.ts sessionOptionOffered).
       */
      readonly otherAgent?: true;
    }
  /**
   * web_fetch to a host outside the docs allowlist and the session's approved hosts (tools/web-hosts.ts):
   * the address itself can carry project data out of this computer. allow-session approves `host` only.
   */
  | {
      readonly kind: "web";
      readonly tool: "web_fetch";
      /** The whole address as parsed (what is fetched), never the model's raw text. */
      readonly url: string;
      readonly host: string;
      /** Set when a page redirected here: the address that sent the redirect. */
      readonly redirectFrom?: string;
      readonly requestedBy: AnswerOrigin;
      /** Set when a subtask's child session asks (web spec §3.4 F8, P50): its 1-based number in this session. */
      readonly subtask?: number;
    };

export type PermissionDecision =
  | { readonly kind: "allow" }
  /** File change: switch the mode to auto-edit. Command: grant this exact command for the session. */
  | { readonly kind: "allow-session" }
  /** Option 3 with a note; an empty note stops the turn. */
  | { readonly kind: "deny"; readonly note?: string };

/* ───────────────────────── Tools (§4; slices S3, S4, registry in S11) ───────────────────────── */

export type ToolName =
  | "mcp_call"
  | "read_file"
  | "write_file"
  | "edit_file"
  | "list_files"
  | "grep"
  | "run_command"
  | "project_map"
  | "ask_advisor"
  | "run_subtask"
  | "web_search"
  | "web_fetch";
export type ToolKind = "read" | "write" | "command";

export interface ToolResult {
  /** Exactly what goes back to the model (already redacted and truncated). */
  readonly content: string;
  readonly ok: boolean;
  /**
   * One short line for the tool card, e.g. "18 líneas", "salida 0 · 0,4 s". Built at runtime and may
   * hold untrusted parts (paths, command text), so the view renders it with safeLabel, never ui():
   * ui() and uiFormat() take only literal or module-level const text (tests/safe-text.test.ts).
   */
  readonly summary: Localized;
  /**
   * A failed call's reason in the user's language: the tool card shows it instead of the first lines of
   * `content`, which is written for the model (English). Same rules as `summary` (runtime text, safeLabel).
   */
  readonly reason?: Localized;
  readonly diff?: FileDiff;
  /** For /salida: the full (redacted) command output. */
  readonly fullOutput?: string;
  /** Redacted command and structured execution results for unattended progress. */
  readonly command?: { readonly text: string; readonly exitCode: number | null; readonly ms: number; readonly diskGuard?: boolean };
  /** Requests a helper model made for this call (run_subtask's child, ask_advisor's consult): the turn summary adds them. */
  readonly helper?: { readonly role: "subtask" | "advisor"; readonly requests: number };
}

interface ToolContextBase {
  /**
   * realpath of the folder tools work in (§4.4): the project, or the sandbox copy (§15.5). Always
   * equals executor.root. Invariant owned by S11: every context is built by one factory that sets
   * root from executor.root and throws on a mismatch (root = the real project with a sandbox
   * executor would send auto edits to the real project); S11 must test that a mismatch throws.
   */
  readonly root: string;
  readonly signal: AbortSignal;
  readonly mode: PermissionMode;
  /** Character budget for one tool result (§4.7). */
  readonly outBudgetChars: number;
  readonly redactor: Redactor;
  /** Live command output lines (rich mode shows the last 8). */
  readonly onOutputLine?: (line: string) => void;
}

/** A normal session: commands run on the user's computer (§5.4). */
export interface HostToolContext extends ToolContextBase {
  readonly executor: HostExecutor;
}

/** A sandbox session (§15): commands run only through this executor; it is fixed for the session. */
export interface SandboxToolContext extends ToolContextBase {
  readonly executor: SandboxExecutor;
}

/** Required executor, no default (A13, Inv 1). run_command reaches a shell only through context.executor. */
export type ToolContext = HostToolContext | SandboxToolContext;

/** Re-exported so tools import one module. */
export type { Executor };

/** A tool after coercion and zod validation, ready to ask permission and run. */
export interface PreparedCall<A = unknown> {
  readonly name: ToolName;
  readonly args: A;
  /** `undefined` ⇒ no prompt needed in the current mode (reads, auto-run commands, auto-edit writes). */
  readonly permission?: PermissionRequest;
  /** Set when the call must not run at all (denied path, plan mode, redacted marker…): goes to the model as the tool result. */
  readonly refusal?: string;
  /** `refusal` in the user's language, for the tool card (ToolResult.reason); the model still reads `refusal`. */
  readonly refusalReason?: Localized;
}

/** How a call came to run: `answered` when the user allowed it on a prompt for this very call (not a stored grant). */
export interface ExecuteInfo {
  readonly answered: boolean;
}

export interface Tool<A = unknown> {
  readonly name: ToolName;
  readonly kind: ToolKind;
  readonly def: ToolDef;
  /** Coerced, validated args, or an error message for the model (§4.2). */
  parse(raw: unknown): { readonly ok: true; readonly args: A } | { readonly ok: false; readonly error: string };
  /** Works out whether a prompt is needed and builds it (diffs come from the exact bytes to write). */
  prepare(args: A, context: ToolContext, requestedBy: AnswerOrigin): Promise<PreparedCall<A>>;
  execute(args: A, context: ToolContext, info?: ExecuteInfo): Promise<ToolResult>;
}

/* ───────────────────────── Loop ↔ app (§6, §7; slices S11, S15) ───────────────────────── */

export type Notice =
  | { readonly kind: "no-tools-used"; readonly provider: string; readonly served?: string }
  | { readonly kind: "suggest-model-switch" }
  | { readonly kind: "pruned"; readonly messages: number }
  | { readonly kind: "silent-truncation" }
  | { readonly kind: "provider-switch"; readonly from: AnswerOrigin; readonly to: AnswerOrigin; readonly privacyWorse: boolean }
  | { readonly kind: "near-quota"; readonly provider: string; readonly used: number; readonly limit: number; readonly window: string; readonly shared: boolean }
  | { readonly kind: "chat-only" }
  | { readonly kind: "length-cut"; readonly calls: number }
  | { readonly kind: "retrying"; readonly reason: "empty" | "stream_broken" | "stall" | "context" }
  /**
   * §6.3 step 3: one message alone is larger than the context limit, so nothing was sent; the view
   * suggests /compactar. Estimates are in tokens, when known.
   */
  | { readonly kind: "context-full"; readonly estimate?: number; readonly limit?: number }
  /** §15.10: an unattended run waits (pace, shared Kilo hour, a bench seen in the event log, or quota). */
  | { readonly kind: "waiting"; readonly until: number; readonly reason: "pace" | "shared-hour" | "bench" | "quota" }
  /** §15.10: the 90 % landing note was added to the next request. */
  | { readonly kind: "landing" }
  /** §15.7: the sandbox lease turned lost; the turn stops, nothing runs on the host. */
  | { readonly kind: "sandbox-lost"; readonly reason: LostReason }
  /** Real-time loop detector triggered and injected recovery guidance. */
  | { readonly kind: "loop-detected"; readonly loopKind: string; readonly summary: string; readonly advisorUsed?: string }
  /**
   * A3 item 5: the first request of a premium model past the paid cap, with its estimated input cost
   * without cache and the step cost its window is sized for (/ajustes); once per session.
   */
  | { readonly kind: "premium-window"; readonly promptTokens: number; readonly costUsd: number; readonly stepCapUsd: number }
  /** No advisor answered the loop (`reason`: `429`, an HTTP status, `empty`…); `fallback`: the main model reflected instead. */
  | { readonly kind: "advisor-unavailable"; readonly reason: string; readonly fallback?: string }
  /**
   * R4-1: a summary or wrap-up (sent with the loop's tools, for the cache) came back with a tool call. Nothing
   * ran. `text`: a wrap-up's text was used; `retry`: asked once more with a firmer note; `no-tools`: sent again without
   * tools; `not-run`: no request left (a hard cap), the call is answered as not run.
   */
  | { readonly kind: "fork-tool-call"; readonly fork: "summary" | "wrap-up"; readonly action: "text" | "retry" | "no-tools" | "not-run" }
  /** The turn went badly (repeat escalation, 2nd loop, 2 empty replies, 3 malformed answers): the stronger model takes the rest of it. */
  | { readonly kind: "escalated"; readonly from: string; readonly to: string; readonly reason: "repeat" | "loop" | "empty" | "malformed" };

/** Requests the turn's helpers made on top of the coder's own: they use the same quota. */
export interface HelperRequests {
  readonly subtasks: number;
  readonly advisor: number;
}

export interface TurnSummary {
  /** The coder's own requests (what the step cap counts). */
  readonly requests: number;
  /** Requests made by run_subtask children and ask_advisor consults this turn; absent when there were none. */
  readonly helperRequests?: HelperRequests;
  readonly byProvider: Readonly<Record<string, number>>;
  readonly filesChanged: readonly { readonly path: string; readonly added: number; readonly removed: number }[];
  readonly commandsRun: number;
  readonly ms: number;
  readonly stoppedBy?: "done" | "step-cap" | "user" | "error" | "quota" | "requests" | "deadline" | "stuck" | "sandbox-lost" | "budget";
}

export type AgentEvent =
  | { readonly type: "step-start"; readonly step: number }
  | UpstreamEvent
  | { readonly type: "answer"; readonly origin: AnswerOrigin; readonly privacy: PrivacyClass }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly chars: number; readonly text?: string }
  | ToolProgressEvent
  | { readonly type: "tool-start"; readonly call: ToolCall; readonly name: ToolName | string }
  | { readonly type: "tool-output"; readonly callId: string; readonly line: string }
  | { readonly type: "tool-end"; readonly callId: string; readonly name?: string; readonly result: ToolResult; readonly declined: boolean }
  | { readonly type: "notice"; readonly notice: Notice }
  | { readonly type: "countdown"; readonly secondsLeft: number; readonly reason: "rate_limited" }
  | { readonly type: "turn-end"; readonly summary: TurnSummary }
  /** §15: sandbox state for the header, footer badge and /trabajos. */
  | { readonly type: "sandbox"; readonly event: SandboxEvent }
  | { readonly type: "advisor"; readonly model: string; readonly reason: string; readonly advice: string }
  | { readonly type: "subtask-start"; readonly role: string; readonly model: string; readonly task: string }
  | { readonly type: "subtask-end"; readonly role: string; readonly model: string; readonly ok: boolean; readonly summary: string }
  | {
      readonly type: "request-done";
      readonly origin: AnswerOrigin;
      readonly promptTokens: number;
      readonly completionTokens: number;
      readonly estimated: boolean;
      readonly reasoningChars: number;
      readonly latencyMs: number;
      /** Prompt tokens served from the provider's cache. */
      readonly cachedTokens: number;
      /** Prompt tokens written to the provider's cache, when it said (billed with the write surcharge). */
      readonly cacheWriteTokens?: number;
      /** What the provider says it charged (OpenRouter `usage.cost`), when it said. */
      readonly costUsd?: number;
    }
  | { readonly type: "error"; readonly error: LoopError };

/** Why a turn ended in error: a transport failure, or an answer the loop could not use. */
export type LoopError =
  | TransportError
  | { readonly kind: "malformed"; readonly provider: string; readonly model: string }
  /** §6.4: the answer was empty again after one retry; the message names the provider. */
  | { readonly kind: "empty"; readonly provider: string; readonly model: string };

/** Questions only the user can answer mid-turn. */
export type LoopQuestion =
  | { readonly kind: "repeating"; readonly tool: string; readonly times: number }
  /** Premium cost fix item 5: another `everyUsd` spent in a session without /maxcost; continue or stop. */
  | { readonly kind: "spend-checkpoint"; readonly spentUsd: number; readonly everyUsd: number }
  /** `single`: one model for everything (the team off), so the card offers another model instead of a retry that would reach the same one. */
  | { readonly kind: "markup-leak"; readonly origin: AnswerOrigin; readonly single?: true }
  | {
      readonly kind: "quota";
      readonly resetsAt?: number;
      readonly attempts: readonly AttemptSummary[];
      readonly localAvailable: boolean;
      /** One model for everything (the team off): the card also offers another model. */
      readonly single?: true;
      /** Single mode: the concrete local ref (`provider/model`) that can use tools, which use-local pins. */
      readonly localModel?: string;
    }
  /**
   * One model for everything (the team off) and that model failed after its retries (isModelFailure): retry
   * with it, pick another, use the local model (`localModel`, a concrete ref that can use tools) or stop.
   */
  | { readonly kind: "model-failed"; readonly model: string; readonly error: LoopError; readonly localModel?: string };

export type LoopAnswer =
  | { readonly kind: "continue" }
  | { readonly kind: "stop" }
  | { readonly kind: "tell"; readonly note: string }
  | { readonly kind: "retry-other-model" }
  | { readonly kind: "wait-until"; readonly at: number }
  | { readonly kind: "add-key" }
  | { readonly kind: "use-local" };

/**
 * The loop thinks a stronger model would help: the model keeps sending the same call and getting the
 * same result, and nobody can be asked. The host may switch the session's model (setModel).
 */
export interface EscalationSignal {
  readonly reason: "repeat";
  readonly tool: string;
  /** Identical results in a row, this one included. */
  readonly times: number;
  /** The first error line of the repeated result. */
  readonly detail: string;
}

/** What the loop needs from the app. */
export interface AgentHost {
  emit(event: AgentEvent): void;
  askPermission(request: PermissionRequest): Promise<PermissionDecision>;
  ask(question: LoopQuestion): Promise<LoopAnswer>;
  /**
   * Nobody answers questions mid-turn (headless runs). Like an unattended host, guards never stop the
   * turn to ask: they add a note for the model and call `escalate`.
   */
  readonly autonomous?: boolean;
  /** Hook for a stronger model: called when a guard escalates in a run nobody answers. */
  escalate?(signal: EscalationSignal): void;
  /**
   * Called by the loop before every request it sends (S11). Absent in normal sessions. Required on
   * UnattendedHost (src/agent/sandbox/types.ts). allow → send; wait → emit a `waiting` notice and call
   * again at `until` (Esc and stop abort the wait); stop → end the turn with stoppedBy = reason.
   */
  beforeRequest?(gate: RequestGate): Promise<GateDecision>;
}
