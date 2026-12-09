/**
 * The quiescence hold behind SandboxExecutor.whileQuiescent (S1 review R2-01). The copy is shared with the
 * VM, and a path walk in Node cannot be atomic, so the host reads the copy for a review or an apply only
 * while nothing there can write it: the executor's command lock is held (no command starts), none is
 * running, and the engine has just listed no container of this sandbox. Anything else refuses.
 */
import type { SingleFlight } from "../client/transport.js";
import type { QuiescentRun } from "./types.js";

/** How long the hold waits for a command that is finishing before it refuses. */
export const QUIET_WAIT_MS = 2_000;

export interface QuietHoldParts {
  readonly lock: SingleFlight;
  readonly waitMs: number;
  /** No command running, the last container removal confirmed, not disposed. */
  readonly idle: () => boolean;
  /** The engine answered and listed no container of this sandbox. */
  readonly noContainers: () => Promise<boolean>;
}

export async function holdQuiet<T>(parts: QuietHoldParts, work: () => Promise<T>): Promise<QuiescentRun<T>> {
  const release = await parts.lock.acquire(AbortSignal.timeout(parts.waitMs));
  if (!release) return { ok: false };
  try {
    if (!parts.idle()) return { ok: false };
    if (!(await parts.noContainers().catch(() => false)) || !parts.idle()) return { ok: false };
    return { ok: true, value: await work() };
  } finally {
    release();
  }
}
