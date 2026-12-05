/**
 * Fixtures for the agent loop tests (S11): a scripted mock Transport that also plays the S7 upstream
 * tracker (attempt events), a recording AgentHost, an instant clock, and session builders for a host
 * project and a fake sandbox copy. Nothing here opens a socket or starts a process: the host executor
 * gets a recording runner instead of run.ts.
 */
import { createHostExecutor } from "../../src/agent/exec/host-executor.js";
import type { RunProcessRequest } from "../../src/agent/exec/run.js";
import type { ShellSpec } from "../../src/agent/exec/shell.js";
import { createAgentSession, type AgentSession, type AgentSessionOptions, type LoopClock, type UpstreamFeed } from "../../src/agent/loop.js";
import type { ExecResult, GateDecision, RequestGate } from "../../src/agent/sandbox/types.js";
import type {
  AgentEvent,
  AgentHost,
  ChatEvent,
  ChatRequest,
  FinishReason,
  LoopAnswer,
  LoopQuestion,
  Notice,
  PermissionDecision,
  PermissionRequest,
  Transport,
  TransportError,
  UpstreamEvent,
} from "../../src/agent/types.js";

/* ───────────────────────── Mock transport ───────────────────────── */

/** One scripted answer. `attempts` upstream attempt events are emitted before the events (default 1). */
export interface ScriptAnswer {
  readonly events: readonly ChatEvent[];
  readonly attempts?: number;
  /** Provider named in the attempt events (default: the served provider, else "mock"). */
  readonly provider?: string;
  /** Wait for the request's signal to abort before answering (then the answer is `aborted`). */
  readonly hang?: boolean;
}

export type ScriptItem = ScriptAnswer | ((request: ChatRequest, index: number) => ScriptAnswer);

export interface MockTransport extends Transport {
  /** Every request sent, in order. */
  readonly requests: () => readonly ChatRequest[];
  readonly sends: () => number;
  /** Upstream attempts emitted so far. */
  readonly attempts: () => number;
  /** The S7 tracker's stand-in: attempt events for each send. */
  readonly feed: UpstreamFeed;
}

export function servedEvent(provider: string, model = `${provider}-model`): ChatEvent {
  return { type: "served", provider, model, attempt: 1 };
}

export interface CallSpec {
  readonly name: string;
  readonly args: object | string;
  /** The provider's own id (the loop canonicalises it). */
  readonly id?: string;
}

/** A tool-calling answer from `provider`. */
export function toolAnswer(provider: string, calls: readonly CallSpec[], options: { readonly reason?: FinishReason; readonly text?: string } = {}): ScriptAnswer {
  const toolCalls = calls.map((call, i) => ({
    id: call.id ?? `call_${i}`,
    name: call.name,
    args: typeof call.args === "string" ? call.args : JSON.stringify(call.args),
  }));
  const text = options.text ?? "";
  return {
    events: [
      servedEvent(provider),
      ...(text === "" ? [] : [{ type: "text" as const, text }]),
      { type: "finish", reason: options.reason ?? "tool_calls", text, toolCalls, usage: { prompt: 100, completion: 10 } },
    ],
  };
}

export function textAnswer(provider: string, text: string, reason: FinishReason = "stop"): ScriptAnswer {
  return {
    events: [servedEvent(provider), { type: "text", text }, { type: "finish", reason, text, toolCalls: [], usage: { prompt: 100, completion: 10 } }],
  };
}

export function emptyAnswer(provider: string): ScriptAnswer {
  return { events: [servedEvent(provider), { type: "finish", reason: "stop", text: "", toolCalls: [] }] };
}

export function errorAnswer(error: TransportError, options: { readonly attempts?: number; readonly provider?: string } = {}): ScriptAnswer {
  return { events: [{ type: "error", error }], ...options };
}

function attemptProvider(answer: ScriptAnswer): string {
  if (answer.provider !== undefined) return answer.provider;
  const served = answer.events.find((event) => event.type === "served");
  return served?.type === "served" ? served.provider : "mock";
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * Answers each send with the next script item; once the script is used up, `fallback` answers (or a
 * test failure: an error event that says so).
 */
export function scriptedTransport(script: readonly ScriptItem[], fallback?: ScriptItem): MockTransport {
  let requests: readonly ChatRequest[] = [];
  let attempts = 0;
  let listeners: readonly ((event: UpstreamEvent) => void)[] = [];
  const feed: UpstreamFeed = {
    subscribe: (listener) => {
      listeners = [...listeners, listener];
      return () => {
        listeners = listeners.filter((other) => other !== listener);
      };
    },
  };
  const pick = (request: ChatRequest, index: number): ScriptAnswer => {
    const item = script[index] ?? fallback;
    if (item === undefined) return errorAnswer({ kind: "network", message: `script exhausted at send ${index + 1}` });
    return typeof item === "function" ? item(request, index) : item;
  };
  async function* send(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const index = requests.length;
    requests = [...requests, request];
    const answer = pick(request, index);
    const provider = attemptProvider(answer);
    for (let n = 1; n <= (answer.attempts ?? 1); n += 1) {
      attempts += 1;
      for (const listener of listeners) listener({ type: "attempt", n, provider, model: `${provider}-model` });
    }
    if (answer.hang === true) await waitForAbort(signal);
    for (const event of answer.events) {
      if (signal.aborted) {
        yield { type: "error", error: { kind: "aborted" } };
        return;
      }
      yield event;
    }
  }
  return { send, feed, requests: () => requests, sends: () => requests.length, attempts: () => attempts };
}

/* ───────────────────────── Recording host ───────────────────────── */

export interface HostScript {
  readonly permission?: (request: PermissionRequest) => PermissionDecision | Promise<PermissionDecision>;
  readonly answer?: (question: LoopQuestion) => LoopAnswer | Promise<LoopAnswer>;
  /** When given, the host has beforeRequest (an unattended-style host). */
  readonly beforeRequest?: (gate: RequestGate) => GateDecision | Promise<GateDecision>;
}

export interface RecordingHost extends AgentHost {
  readonly events: () => readonly AgentEvent[];
  readonly notices: () => readonly Notice[];
  readonly questions: () => readonly LoopQuestion[];
  readonly permissions: () => readonly PermissionRequest[];
  readonly gates: () => readonly RequestGate[];
}

export function recordingHost(script: HostScript = {}): RecordingHost {
  let events: readonly AgentEvent[] = [];
  let questions: readonly LoopQuestion[] = [];
  let permissions: readonly PermissionRequest[] = [];
  let gates: readonly RequestGate[] = [];
  const before = script.beforeRequest;
  const base: RecordingHost = {
    emit: (event) => {
      events = [...events, event];
    },
    askPermission: async (request) => {
      permissions = [...permissions, request];
      return script.permission ? script.permission(request) : { kind: "allow" };
    },
    ask: async (question) => {
      questions = [...questions, question];
      return script.answer ? script.answer(question) : { kind: "stop" };
    },
    events: () => events,
    notices: () => events.flatMap((event) => (event.type === "notice" ? [event.notice] : [])),
    questions: () => questions,
    permissions: () => permissions,
    gates: () => gates,
  };
  if (before === undefined) return base;
  return {
    ...base,
    beforeRequest: async (gate) => {
      gates = [...gates, gate];
      return before(gate);
    },
  };
}

/* ───────────────────────── Clock ───────────────────────── */

export interface FakeClock extends LoopClock {
  /** Every sleep requested, in ms. */
  readonly sleeps: () => readonly number[];
}

/** Time moves only when the loop sleeps; a sleep under an aborted signal returns false at once. */
export function fakeClock(start = 1_000_000): FakeClock {
  let now = start;
  let sleeps: readonly number[] = [];
  return {
    now: () => now,
    sleep: async (ms, signal) => {
      sleeps = [...sleeps, ms];
      if (signal.aborted) return false;
      now += Math.max(0, ms);
      return true;
    },
    sleeps: () => sleeps,
  };
}

/* ───────────────────────── Sessions ───────────────────────── */

export const TEST_SHELL: ShellSpec = { kind: "bash", path: "/bin/bash", label: "/bin/bash" };

export interface RecordingRunner {
  readonly run: (request: RunProcessRequest) => Promise<ExecResult>;
  readonly calls: () => readonly RunProcessRequest[];
}

/** Stands in for run.ts: records the command and answers exit 0 with `output`. Spawns nothing. */
export function recordingRunner(output = "ok\n"): RecordingRunner {
  let calls: readonly RunProcessRequest[] = [];
  return {
    run: async (request) => {
      calls = [...calls, request];
      return { exitCode: 0, timedOut: false, interrupted: false, output, droppedBytes: 0, ms: 5 };
    },
    calls: () => calls,
  };
}

export type SessionOverrides = Partial<Omit<AgentSessionOptions, "executor" | "transport" | "host">>;

/** A normal (host) session on `root`, with a recording command runner and the instant clock. */
export async function hostSession(
  root: string,
  transport: MockTransport,
  host: AgentHost,
  overrides: SessionOverrides & { readonly runner?: RecordingRunner } = {},
): Promise<AgentSession> {
  const runner = overrides.runner ?? recordingRunner();
  const executor = await createHostExecutor({ root, shell: TEST_SHELL, providerEnvNames: [], secretValues: [], runner: runner.run });
  return createAgentSession({
    executor,
    transport,
    host,
    lang: "en",
    shell: TEST_SHELL,
    globalSecrets: [],
    upstream: transport.feed,
    clock: fakeClock(),
    ...overrides,
  });
}

/** A sandbox session on a fake executor (tests/helpers/fake-sandbox-executor.ts mints it). */
export async function sandboxSession(
  executor: AgentSessionOptions["executor"],
  transport: MockTransport,
  host: AgentHost,
  overrides: SessionOverrides = {},
): Promise<AgentSession> {
  return createAgentSession({ executor, transport, host, lang: "en", globalSecrets: [], upstream: transport.feed, clock: fakeClock(), ...overrides });
}

/** The last turn-end summary the host saw. */
export function lastSummary(host: RecordingHost): Extract<AgentEvent, { type: "turn-end" }>["summary"] | undefined {
  const ends = host.events().flatMap((event) => (event.type === "turn-end" ? [event.summary] : []));
  return ends[ends.length - 1];
}

/** Tool results the loop gave the model, by call order. */
export function toolResults(session: AgentSession): readonly string[] {
  return session.history().flatMap((entry) => (entry.role === "tool" ? [entry.content] : []));
}
