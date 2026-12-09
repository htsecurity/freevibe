import { fill } from "../agent/service/card-spec.js";
import { WRITE_EPOCH_COPY } from "../agent/service/copy-notices.js";
import { tr } from "../lib/lang.js";
import { failureReason } from "../agent/service/failure-reason.js";

/**
 * Where a failed write-epoch bump goes (spec §1.4 F4: "a failed bump is logged and the local note still
 * counts"; S3-R1-04). The tracker keeps its own note either way; this only makes the miss visible:
 * one stderr line for -p, one notice line in the TUI.
 */

/** The error's message, redacted, stripped of terminal controls, on one line and bounded (service failure-reason.ts). */
export const epochFailureReason = failureReason;

/** -p: one `! …` line per failure on stderr (stdout, `--json` included, is unchanged). */
export function headlessEpochFailure(write: (line: string) => void, redact: (text: string) => string): (error: unknown) => void {
  return (error) => {
    write(`! ${tr(fill(WRITE_EPOCH_COPY.failed, { r: epochFailureReason(error, redact) }))}\n`);
  };
}

export interface EpochFailureSink {
  /** What sharedWrites calls (its `onError`). */
  readonly onError: (error: unknown) => void;
  /** The TUI's reporter, once the controller exists; failures before it are handed over in order. */
  bind(report: (error: unknown) => void): void;
}

/** The TUI builds its sharedWrites before the controller, so the reporter is bound late. */
export function lateEpochFailureSink(): EpochFailureSink {
  let early: readonly unknown[] = [];
  let report: ((error: unknown) => void) | undefined;
  return {
    onError(error) {
      if (report) report(error);
      else early = [...early, error];
    },
    bind(next) {
      report = next;
      const held = early;
      early = [];
      for (const error of held) next(error);
    },
  };
}
