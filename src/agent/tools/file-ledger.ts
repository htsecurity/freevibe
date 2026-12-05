/**
 * File ledger (spec §4.3). Records `{mtimeMs, size, sha1}` per realpath at the agent's last read or
 * write. `edit_file`, `write_file` over an existing non-empty file, and `append` to any existing file
 * need a current entry; files the agent created count as read.
 *
 * The content decides: an entry is stale when the size or the sha1 differs (a `touch` that changes
 * only the mtime is not a change). The map is replaced on every update, never mutated in place.
 */
import { createHash } from "node:crypto";

export interface FileFingerprint {
  readonly mtimeMs: number;
  readonly size: number;
  readonly sha1: string;
}

export type LedgerState = "current" | "unread" | "stale";

export interface FileLedger {
  record(real: string, fingerprint: FileFingerprint): void;
  check(real: string, fingerprint: FileFingerprint): LedgerState;
  forget(real: string): void;
  /** Everything must be read again (S10: a resumed session starts with a stale ledger). */
  clear(): void;
}

export const READ_FIRST = "Read the file first (read_file), then change it.";
export const CHANGED_SINCE_READ = "The file changed since you read it; read it again.";

export function sha1Of(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("hex");
}

export function fingerprintOf(bytes: Uint8Array, mtimeMs: number): FileFingerprint {
  return { mtimeMs, size: bytes.byteLength, sha1: sha1Of(bytes) };
}

export function createFileLedger(): FileLedger {
  let entries: ReadonlyMap<string, FileFingerprint> = new Map();
  return {
    record: (real, fingerprint) => {
      entries = new Map([...entries, [real, fingerprint]]);
    },
    check: (real, fingerprint) => {
      const known = entries.get(real);
      if (known === undefined) return "unread";
      return known.size === fingerprint.size && known.sha1 === fingerprint.sha1 ? "current" : "stale";
    },
    forget: (real) => {
      entries = new Map([...entries].filter(([key]) => key !== real));
    },
    clear: () => {
      entries = new Map();
    },
  };
}

/** The tool result for a ledger state that blocks a change, or undefined when it may go ahead. */
export function ledgerRefusal(state: LedgerState): string | undefined {
  if (state === "unread") return READ_FIRST;
  return state === "stale" ? CHANGED_SINCE_READ : undefined;
}
