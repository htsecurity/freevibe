import { createHash } from "node:crypto";
import type {
  GateDecision,
  ProgressEvent,
  RequestGate,
  RouteSnapshot,
  SandboxExecutor,
  UnattendedAnswer,
  UnattendedBudget,
  UnattendedHost,
} from "../sandbox/types.js";
import type { AgentEvent, EscalationSignal, LoopQuestion } from "../types.js";
import { DEFAULT_KILO_PACE, usesAnonymousKilo } from "./budget.js";
import { UnattendedPacing } from "./pacing.js";
import { copyFingerprint, StuckDetector } from "./stuck.js";

const REPEATING_NOTE = "You repeated the same call 3 times. Change approach, or finish and say what is blocking you.";
const QUOTA_BACKOFF = [15, 30, 60] as const;
const MINUTE_MS = 60_000;

export interface UnattendedHostOptions {
  readonly executor: SandboxExecutor;
  readonly budget: UnattendedBudget;
  readonly route: RouteSnapshot;
  readonly usageLogDir: string;
  /** Bytes in the initial copy, retained across resume, for the between-step disk guard. */
  readonly copyBaselineBytes?: number;
  /** Wait for this gateway's queued usage lines before reading the shared file. */
  readonly awaitUsageLog?: () => Promise<void>;
  /** Original run start, including when a session is reconstructed during resume. */
  readonly startedAt?: number;
  readonly shouldStop?: () => boolean | Promise<boolean>;
  readonly now?: () => number;
  readonly emit?: (event: AgentEvent) => void;
  readonly recordProgress?: (event: ProgressEvent) => void;
  readonly replay?: readonly ProgressEvent[];
  /** A guard escalated (a repeat nobody can answer): the hook for switching to a stronger model. */
  readonly onEscalate?: (signal: EscalationSignal) => void;
}

export function createUnattendedHost(options: UnattendedHostOptions): UnattendedHost {
  const { executor, budget, route, replay = [], now = Date.now, shouldStop = () => false, copyBaselineBytes } = options;
  const originalStart = options.startedAt ?? replay.find((event) => event.k === "start")?.t;
  const stuck = new StuckDetector();
  let pendingStep: Extract<ProgressEvent, { k: "step" }> | undefined;
  const notes = new Set<"landing" | "repeating" | "markup-leak">();
  const previousAttempts = replay.filter((event) => event.k === "attempt");
  const pacing = new UnattendedPacing(options.usageLogDir, previousAttempts.filter(({ provider }) => provider === "kilo").map(({ t }) => t));
  const kiloPacePerHour = usesAnonymousKilo(route) ? budget.kiloPacePerHour ?? DEFAULT_KILO_PACE : undefined;
  const useLocal = route.localModel !== undefined && route.providers.some(({ id, privacy }) => id === "ollama" && privacy === "local");
  let local = false;
  let quotaBackoff = 0;

  const observe = (event: ProgressEvent): void => {
    stuck.observe(event);
    if (event.k === "note") notes.add(event.note);
  };
  for (const event of replay) observe(event);

  const record = (event: ProgressEvent): void => {
    observe(event);
    options.recordProgress?.(event);
  };

  const mark = (note: "repeating" | "markup-leak"): boolean => {
    if (notes.has(note)) return false;
    record({ v: 1, k: "note", t: now(), note });
    return true;
  };

  const ask = async (question: LoopQuestion): Promise<UnattendedAnswer> => {
    switch (question.kind) {
      case "repeating":
        return mark("repeating") ? { kind: "tell", note: REPEATING_NOTE } : { kind: "stop" };
      case "markup-leak":
        return mark("markup-leak") ? { kind: "retry-other-model" } : { kind: "stop" };
      // The loop never asks an unattended run (it has beforeRequest and its own spend caps); if it did, spending stops.
      case "spend-checkpoint":
        return { kind: "stop" };
      // Only a single-model session on a host someone answers asks this; an unattended run never does.
      case "model-failed":
        return { kind: "stop" };
      case "quota": {
        const current = now();
        if (current >= budget.deadline) return { kind: "stop" };
        if (useLocal && !local && question.localAvailable) {
          local = true;
          return { kind: "use-local" };
        }
        let reset = question.resetsAt;
        if (reset === undefined) {
          reset = current + (QUOTA_BACKOFF[quotaBackoff] ?? 60) * MINUTE_MS;
          quotaBackoff = Math.min(quotaBackoff + 1, QUOTA_BACKOFF.length - 1);
        }
        return Number.isFinite(reset) && reset > current && reset <= budget.deadline
          ? { kind: "wait-until", at: reset }
          : { kind: "stop" };
      }
    }
  };

  const emit = (event: AgentEvent): void => {
    const t = now();
    switch (event.type) {
      case "attempt":
        if (event.provider === "kilo") pacing.recordKilo(t);
        record({ v: 1, k: "attempt", t, provider: event.provider, model: event.model });
        break;
      case "step-start":
        pendingStep = { v: 1, k: "step", t, step: event.step };
        break;
      case "tool-end": {
        const { result, callId } = event;
        record({ v: 1, k: "tool", t, callId, name: event.name?.substring(0, 100) ?? "tool", ok: result.ok, summary: result.summary.en.substring(0, 500), changed: result.diff !== undefined });
        if (result.command !== undefined) {
          const { text, ...meta } = result.command;
          const identity = createHash("sha256").update(text).digest("hex");
          record({ v: 1, k: "command", t, callId, command: text.substring(0, 500), identity, ...meta });
        }
        break;
      }
      case "notice":
        if (event.notice.kind === "waiting") {
          record({ v: 1, k: "wait", t, until: event.notice.until, reason: event.notice.reason });
        } else if (event.notice.kind === "landing") {
          record({ v: 1, k: "note", t, note: "landing" });
        }
        break;
    }
    options.emit?.(event);
  };

  let checkedStep: number | undefined;
  let lastFingerprint: string | undefined;
  let growth = false;
  let landing = notes.has("landing");
  const beforeRequest = async (gate: RequestGate): Promise<GateDecision> => {
    // Bound a wait at the deadline, so even a multi-day bench wakes the loop on time.
    const attempts = previousAttempts.length + gate.attemptsUsed;
    if (await shouldStop()) return { kind: "stop", reason: "user" };
    if (attempts >= budget.maxAttempts) return { kind: "stop", reason: "requests" };
    if (gate.now >= budget.deadline) return { kind: "stop", reason: "deadline" };
    if (stuck.stopped || growth) return { kind: "stop", reason: "stuck" };
    if (executor.lease.status() !== "active") return { kind: "stop", reason: "sandbox-lost" };
    let changed = false;
    if (copyBaselineBytes !== undefined && (checkedStep !== gate.step || pendingStep !== undefined)) {
      const current = await copyFingerprint(executor.root, copyBaselineBytes);
      checkedStep = gate.step;
      growth = current === undefined;
      if (growth) return { kind: "stop", reason: "stuck" };
      changed = lastFingerprint !== undefined && current !== lastFingerprint;
      lastFingerprint = current;
    }
    if (pendingStep !== undefined) {
      record(changed ? { ...pendingStep, changed } : pendingStep);
      pendingStep = undefined;
    }
    if (stuck.stopped) return { kind: "stop", reason: "stuck" };
    const candidates = local && route.localModel !== undefined ? [{ provider: "ollama", model: route.localModel }] : route.candidates;
    await options.awaitUsageLog?.();
    const pace = await pacing.decide({
      now: gate.now, candidates,
      ...(budget.pacePerHour === undefined ? {} : { pacePerHour: budget.pacePerHour }),
      ...(kiloPacePerHour === undefined ? {} : { kiloPacePerHour }),
    });
    if (await shouldStop()) return { kind: "stop", reason: "user" };
    if (Math.max(gate.now, now()) >= budget.deadline) return { kind: "stop", reason: "deadline" };
    if (executor.lease.status() !== "active") return { kind: "stop", reason: "sandbox-lost" };
    if (pace !== undefined) return { ...pace, until: Math.min(pace.until, budget.deadline) };
    const startedAt = originalStart ?? gate.startedAt;
    const close = attempts * 10 >= budget.maxAttempts * 9 || (gate.now - startedAt) * 10 >= (budget.deadline - startedAt) * 9;
    const landingNote = !landing && close;
    landing ||= landingNote;
    return { kind: "allow", landingNote };
  };

  return {
    unattended: true, executor, ask, emit, beforeRequest,
    escalate: (signal: EscalationSignal) => options.onEscalate?.(signal),
    askPermission: async () => ({ kind: "deny", note: "Nobody can approve this now." }),
  };
}
