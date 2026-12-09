/**
 * IA local "Descargar" (web spec §8.3, §2.7 `local-progress`): one `ollama pull` at a time, run against
 * Ollama's own API on 127.0.0.1:11434 (never another host, redirects refused, the listener-owner check
 * first: another user's Ollama is never asked, SC-24). The route opens `confirm/local-setup` first; only its
 * "yes" calls `start`, which returns at once: the download runs in the background, its progress goes out as
 * hub `local-progress {pct, phase}` frames (only when the whole percent or the phase changes, at most a few a
 * second) and the last state stays readable for `GET /models/local/setup`. Every failure ends in that state,
 * never as an unhandled rejection. Tests inject the fetch and the owner check; nothing else reaches Ollama.
 */
import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { FetchLike } from "../gateway/upstream.js";
import { listenerOwner, type OwnerCheck } from "../lib/loopback-owner.js";
import { oneLine } from "../lib/sanitize.js";
import { LOCAL_OTHER_USER, OLLAMA_ORIGIN } from "../providers/ollama.js";
import type { HostEventWire, WireLocalized } from "./protocol.js";

/** No byte from Ollama for this long ends the pull (a stalled download, a listener that never answers). */
export const PULL_IDLE_TIMEOUT_MS = 120_000;
/** The least time between two progress frames whose phase did not change. */
export const PULL_FRAME_GAP_MS = 400;
const MAX_LINE_CHARS = 64_000;
const MAX_PHASE_CHARS = 60;
const MAX_REASON_CHARS = 200;
const OLLAMA_PORT = 11_434;

/** Free bytes on the disk where Ollama keeps its models (`OLLAMA_MODELS`, else ~/.ollama, else home). */
export async function ollamaFreeDisk(): Promise<number | undefined> {
  const places = [process.env.OLLAMA_MODELS, join(homedir(), ".ollama"), homedir()].filter((place): place is string => place !== undefined && place !== "");
  for (const place of places) {
    try {
      const stats = await statfs(place);
      return stats.bavail * stats.bsize;
    } catch {
      // Not there yet (Ollama makes ~/.ollama on first use): the next place is on the same disk.
    }
  }
  return undefined;
}

export type PullPhase = "running" | "done" | "failed";

export interface PullState {
  readonly model: string;
  readonly state: PullPhase;
  /** 0–100, never going back while one pull runs. */
  readonly pct: number;
  /** Ollama's own status words ("pulling manifest", "downloading", "verifying sha256 digest", "success"). */
  readonly phase: string;
  readonly reason?: WireLocalized;
}

export interface LocalPulls {
  /** Starts pulling `model` in the background; false when a pull already runs (that one goes on). */
  start(model: string): boolean;
  /** The running pull, else the last one's outcome. */
  current(): PullState | undefined;
  /** Stops a running pull (the plane is closing). */
  close(): void;
}

export interface LocalPullDeps {
  readonly fetchImpl?: FetchLike;
  readonly owner?: OwnerCheck;
  readonly publish: (event: Extract<HostEventWire, { readonly type: "local-progress" }>) => void;
  readonly clock?: () => number;
  readonly idleTimeoutMs?: number;
}

const COPY = {
  failed: { es: "Ollama no pudo descargarlo: {r}", en: "Ollama could not download it: {r}" },
  stopped: { es: "La descarga se paró: freevibe se cerró o Ollama dejó de responder.", en: "The download stopped: freevibe closed or Ollama stopped answering." },
  unreachable: { es: "Ollama no está en marcha en este ordenador.", en: "Ollama is not running on this computer." },
} as const satisfies Record<string, WireLocalized>;

const lineSchema = z.object({
  status: z.string().max(MAX_LINE_CHARS).optional(),
  digest: z.string().max(200).optional(),
  total: z.number().nonnegative().finite().optional(),
  completed: z.number().nonnegative().finite().optional(),
  error: z.string().max(MAX_LINE_CHARS).optional(),
}).passthrough();

type PullLine = z.infer<typeof lineSchema>;

const fillReason = (template: WireLocalized, reason: string): WireLocalized => {
  const text = oneLine(reason, MAX_REASON_CHARS);
  return { es: template.es.replace("{r}", text), en: template.en.replace("{r}", text) };
};

/** "pulling 6a0746a1ec1a" with a digest reads "downloading"; other status words are kept, on one short line. */
function phaseOf(line: PullLine, previous: string): string {
  if (line.status === undefined) return previous;
  if (line.digest !== undefined && line.status.startsWith("pulling")) return "downloading";
  return oneLine(line.status, MAX_PHASE_CHARS) || previous;
}

/** Bytes per layer, so the percentage covers every layer and does not restart at 0 on each one. */
class LayerTotals {
  #layers = new Map<string, { readonly total: number; readonly completed: number }>();

  add(line: PullLine): void {
    if (line.digest === undefined || line.total === undefined || line.total <= 0) return;
    const completed = Math.min(line.completed ?? 0, line.total);
    this.#layers = new Map([...this.#layers, [line.digest, { total: line.total, completed }]]);
  }

  pct(): number {
    const layers = [...this.#layers.values()];
    const total = layers.reduce((sum, layer) => sum + layer.total, 0);
    if (total <= 0) return 0;
    const completed = layers.reduce((sum, layer) => sum + layer.completed, 0);
    return Math.min(99, Math.floor((completed / total) * 100));
  }
}

function jsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Splits a byte stream into whole lines (NDJSON). */
async function* linesOf(body: ReadableStream<Uint8Array>, touched: () => void): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    touched();
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split("\n");
    rest = parts.pop() ?? "";
    if (rest.length > MAX_LINE_CHARS) throw new Error("line too long");
    for (const part of parts) if (part.trim() !== "") yield part;
  }
  rest += decoder.decode();
  if (rest.trim() !== "") yield rest;
}

export function createLocalPulls(deps: LocalPullDeps): LocalPulls {
  const clock = deps.clock ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  let state: PullState | undefined;
  let abort: AbortController | undefined;
  let lastFrame = { at: Number.NEGATIVE_INFINITY, pct: -1, phase: "" };

  function show(next: PullState): void {
    state = next;
    const now = clock();
    const changed = next.phase !== lastFrame.phase || next.state !== "running";
    if (!changed && (next.pct === lastFrame.pct || now - lastFrame.at < PULL_FRAME_GAP_MS)) return;
    lastFrame = { at: now, pct: next.pct, phase: next.phase };
    deps.publish({ type: "local-progress", pct: next.pct, phase: next.state === "failed" ? "failed" : next.phase });
  }

  async function pull(model: string, controller: AbortController): Promise<PullState> {
    const verdict = await (deps.owner ?? listenerOwner)("127.0.0.1", OLLAMA_PORT);
    if (verdict === "other") return { model, state: "failed", pct: 0, phase: "failed", reason: LOCAL_OTHER_USER };
    let idle: ReturnType<typeof setTimeout> | undefined;
    const touched = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => controller.abort(), deps.idleTimeoutMs ?? PULL_IDLE_TIMEOUT_MS);
    };
    touched();
    try {
      const response = await fetchImpl(`${OLLAMA_ORIGIN}/api/pull`, {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, stream: true }),
      });
      if (!response.ok || response.body === null) return { model, state: "failed", pct: 0, phase: "failed", reason: fillReason(COPY.failed, `HTTP ${response.status}`) };
      return await follow(model, response.body, touched);
    } finally {
      clearTimeout(idle);
    }
  }

  async function follow(model: string, body: ReadableStream<Uint8Array>, touched: () => void): Promise<PullState> {
    const layers = new LayerTotals();
    let current: PullState = { model, state: "running", pct: 0, phase: "starting" };
    for await (const raw of linesOf(body, touched)) {
      const parsed = lineSchema.safeParse(jsonOrUndefined(raw));
      if (!parsed.success) continue;
      if (parsed.data.error !== undefined) return { ...current, state: "failed", phase: "failed", reason: fillReason(COPY.failed, parsed.data.error) };
      layers.add(parsed.data);
      if (parsed.data.status === "success") return { model, state: "done", pct: 100, phase: "success" };
      current = { model, state: "running", pct: Math.max(current.pct, layers.pct()), phase: phaseOf(parsed.data, current.phase) };
      show(current);
    }
    // The stream ended without "success": Ollama stopped half-way.
    return { ...current, state: "failed", phase: "failed", reason: COPY.stopped };
  }

  function failureOf(model: string, error: unknown, controller: AbortController): PullState {
    const pct = state?.model === model ? state.pct : 0;
    if (controller.signal.aborted) return { model, state: "failed", pct, phase: "failed", reason: COPY.stopped };
    const unreachable = error instanceof TypeError && /fetch failed|ECONNREFUSED/iu.test(`${error.message} ${String(error.cause ?? "")}`);
    return { model, state: "failed", pct, phase: "failed", reason: unreachable ? COPY.unreachable : fillReason(COPY.failed, error instanceof Error ? error.message : String(error)) };
  }

  return {
    start(model) {
      if (abort !== undefined) return false;
      const controller = new AbortController();
      abort = controller;
      lastFrame = { at: Number.NEGATIVE_INFINITY, pct: -1, phase: "" };
      show({ model, state: "running", pct: 0, phase: "starting" });
      void pull(model, controller)
        .catch((error: unknown) => failureOf(model, error, controller))
        .then((outcome) => {
          abort = undefined;
          show(outcome);
        });
      return true;
    },
    current: () => state,
    close() {
      abort?.abort();
    },
  };
}
