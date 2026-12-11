/**
 * A lane's transport: its own gateway's, plus a bounded resend on the same pinned model when the
 * provider failed before answering (a 5xx, a network error). A lane has no fallback model, so without
 * it one transient 502 from a free model would end the lane at once. The lane owns its gateway, so
 * clearing the short bench the failure left on its model touches no other lane.
 */
import { modelKey } from "../gateway/cooldown.js";
import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import type { AttemptSummary, ChatEvent, ChatRequest, Transport, TransportError } from "../agent/types.js";

/** Resends after a provider failure, per request. */
export const MAX_SERVER_RETRIES = 2;
/** Wait before the first resend; doubles each time. */
export const SERVER_RETRY_BASE_MS = 1_000;

const TRANSIENT_ATTEMPTS: ReadonlySet<AttemptSummary["kind"]> = new Set(["upstream", "network", "timeout", "empty", "cooldown"]);

/** A failure that happened before the provider answered anything and may pass on its own. */
export function isTransientFailure(error: TransportError): boolean {
  if (error.kind === "network") return true;
  if (error.kind === "http") return error.status >= 500;
  if (error.kind !== "all_failed") return false;
  return error.attempts.length === 0 || error.attempts.every((attempt) => TRANSIENT_ATTEMPTS.has(attempt.kind) || (attempt.status ?? 0) >= 500);
}

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(true); }, ms);
    const onAbort = (): void => { clearTimeout(timer); resolve(false); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface LaneTransportOptions {
  readonly gateway: EmbeddedGateway;
  readonly provider: string;
  readonly modelId: string;
  readonly retries?: number;
  readonly baseMs?: number;
  /** Which failures are resent (default isTransientFailure); the judge narrows it to failures nothing was billed for. */
  readonly resend?: (error: TransportError) => boolean;
}

export function laneTransport(options: LaneTransportOptions): Transport {
  const { gateway, provider, modelId } = options;
  const retries = options.retries ?? MAX_SERVER_RETRIES;
  const baseMs = options.baseMs ?? SERVER_RETRY_BASE_MS;
  const resend = options.resend ?? isTransientFailure;
  return {
    async *send(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
      for (let attempt = 0; ; attempt += 1) {
        let answered = false;
        let retry = false;
        for await (const event of gateway.transport.send(request, signal)) {
          if (event.type === "error" && !answered && attempt < retries && !signal.aborted && resend(event.error)) {
            retry = true;
            break;
          }
          if (event.type !== "served") answered = true;
          yield event;
        }
        if (!retry) return;
        if (!(await sleep(baseMs * 2 ** attempt, signal))) {
          yield { type: "error", error: { kind: "aborted" } };
          return;
        }
        // The failure benched this model for a few seconds (only this lane's gateway): resend now.
        gateway.cooldowns().clear(modelKey(provider, modelId));
      }
    },
  };
}

/** The lane's gateway with the retrying transport in place of its own. */
export function withLaneTransport(gateway: EmbeddedGateway, provider: string, modelId: string, resend?: (error: TransportError) => boolean): EmbeddedGateway {
  return { ...gateway, transport: laneTransport({ gateway, provider, modelId, ...(resend !== undefined ? { resend } : {}) }) };
}
