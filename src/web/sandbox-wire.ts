/**
 * The sandbox routes' answers as the page reads them (web spec §2.5). Types only and free of server
 * imports, so the browser build can use them (the body schemas are sandbox-schemas.ts). Kept apart from
 * protocol.ts so the slices that share it only ever add lines there.
 */
import type { FileDiffWire, PermissionModeWire, WireLocalized } from "./protocol.js";

export type SandboxNetworkWire = "online" | "offline";

/** SandboxFailure["kind"] (sandbox/types.ts §7.3); the server assigns its kinds to this type, so a new one fails to compile there. */
export type SandboxFailureKindWire =
  | "no-engine" | "engine-stopped" | "remote-engine" | "image-missing" | "image-mismatch" | "unsupported-arch" | "probe"
  | "unattended-unavailable" | "lost" | "folder" | "copy-too-large" | "copy-changed" | "disk-space" | "busy" | "vm-busy";

/** One change of the copy (manager.ts SandboxDiffEntry). */
export interface SandboxDiffEntryWire {
  readonly preview?: string;
  readonly path: string;
  readonly kind: "added" | "modified" | "deleted";
  readonly bytes: number;
  readonly sha256?: string;
  /** The §7.5 review group (the panel's list, §7.2); absent when the review could not say. */
  readonly group?: "blocked" | "flagged" | "code" | "media" | "deleted";
}

/** `GET /app/api/sandbox/availability`. */
export interface SandboxAvailabilityWire {
  readonly engine: "colima" | "docker" | "none";
  readonly vm: "running" | "stopped" | "not-initialized" | "unavailable";
  readonly canGoOnline: boolean;
  readonly platform: string;
  readonly arch: string;
}

/** The last enter's outcome, as the switch shows it (§7.1, §7.3). */
export type SandboxLastWire =
  | { readonly status: "entered"; readonly network: SandboxNetworkWire }
  | { readonly status: "failed"; readonly kind: SandboxFailureKindWire; readonly text: WireLocalized }
  | { readonly status: "in-use"; readonly text: WireLocalized }
  | { readonly status: "error"; readonly text: WireLocalized }
  | { readonly status: "cancelled" };

/** `GET /app/api/projects/:pid/sandbox`. */
export interface SandboxStateWire {
  readonly on: boolean;
  readonly network?: SandboxNetworkWire;
  readonly opening: boolean;
  readonly existingCopy: boolean;
  readonly chatOnly: boolean;
  readonly last?: SandboxLastWire;
  /** The open sandbox's isolation tier and grade (§7.2 status). */
  readonly tier?: string;
  readonly grade?: string;
  /** The last "Ejecutar en el sandbox" command, redacted (Repetir). */
  readonly lastCommand?: string;
}

/** `awaiting-consent`: a previous copy exists and `confirm/sandbox-resume` is open (§7.1). */
export type SandboxEnterWire = { readonly accepted: "started" | "already" } | { readonly accepted: "awaiting-consent"; readonly promptId: string };

export interface SandboxExitWire {
  readonly mode: PermissionModeWire;
}

export interface SandboxDiffWire {
  readonly entries: readonly SandboxDiffEntryWire[];
  /** Every change in the copy (the panel lists the first 40). */
  readonly total: number;
}

export type SandboxApplyWire = { readonly status: "awaiting-consent"; readonly promptId: string } | { readonly status: "empty" };

/** `POST /sandbox/reset` (§7.2): no copy, a reset under way, or `confirm/sandbox-reset` open first. */
export type SandboxResetWire = { readonly status: "none" } | { readonly status: "started" } | { readonly status: "awaiting-consent"; readonly promptId: string };

/** `POST /sandbox/exec` and `/sandbox/rerun` (202): runs now, or once the sandbox it enters is on. */
export interface SandboxExecWire {
  readonly accepted: "run" | "entering";
}

/** `POST /sandbox/apply/diff`: the file's diff, or why it is not shown. */
export type SandboxFileDiffWire =
  | { readonly status: "ok"; readonly diff: FileDiffWire }
  | { readonly status: "unavailable"; readonly path: string; readonly reason: "too-large" | "binary" | "unreadable" };

/** One other process using freevibe's VM (`listVmUsers`), for the `confirm/vm-stop` card. */
export interface SandboxVmUserWire {
  readonly pid: number;
}
