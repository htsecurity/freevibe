/**
 * The sandbox switch's pure rules (web spec §7.1, §7.3): the wire checks of `GET /sandbox` and
 * `GET /sandbox/availability`, the switch state from the live snapshot and that state, the progress line
 * of a `sandbox-progress` frame, and the action each failure kind offers. No DOM; the values are the
 * server's, an unknown one is undefined and never a default.
 */
import type { MessageKey } from "../i18n-strings.js";
import type { DiffLineWire, StatusWire, WireLocalized } from "../../src/web/protocol.js";
import type { SandboxAvailabilityWire, SandboxEnterWire, SandboxLastWire, SandboxResetWire, SandboxStateWire } from "../../src/web/sandbox-wire.js";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const localizedOf = (value: unknown): WireLocalized | undefined =>
  isRecord(value) && typeof value.es === "string" && typeof value.en === "string" ? { es: value.es, en: value.en } : undefined;

export const FAILURE_KINDS = [
  "no-engine", "engine-stopped", "remote-engine", "image-missing", "image-mismatch", "unsupported-arch", "probe",
  "unattended-unavailable", "lost", "folder", "copy-too-large", "copy-changed", "disk-space", "busy", "vm-busy",
] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];
const isFailureKind = (value: unknown): value is FailureKind => typeof value === "string" && (FAILURE_KINDS as readonly string[]).includes(value);

function lastOf(value: unknown): SandboxLastWire | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === "entered" && (value.network === "online" || value.network === "offline")) return { status: "entered", network: value.network };
  if (value.status === "cancelled") return { status: "cancelled" };
  const text = localizedOf(value.text);
  if (text === undefined) return undefined;
  if (value.status === "failed" && isFailureKind(value.kind)) return { status: "failed", kind: value.kind, text };
  if (value.status === "in-use") return { status: "in-use", text };
  if (value.status === "error") return { status: "error", text };
  return undefined;
}

export function sandboxStateOf(value: unknown): SandboxStateWire | undefined {
  if (!isRecord(value) || typeof value.on !== "boolean" || typeof value.opening !== "boolean" || typeof value.existingCopy !== "boolean" || typeof value.chatOnly !== "boolean") return undefined;
  const network = value.network === "online" || value.network === "offline" ? value.network : undefined;
  const last = lastOf(value.last);
  // S9b: the panel header's isolation (P59) and the last command "Repetir" names (P62).
  const extra = {
    ...(typeof value.tier === "string" ? { tier: value.tier } : {}),
    ...(typeof value.grade === "string" ? { grade: value.grade } : {}),
    ...(typeof value.lastCommand === "string" ? { lastCommand: value.lastCommand } : {}),
  };
  return { on: value.on, opening: value.opening, existingCopy: value.existingCopy, chatOnly: value.chatOnly, ...(network !== undefined ? { network } : {}), ...(last !== undefined ? { last } : {}), ...extra };
}

export function availabilityOf(value: unknown): SandboxAvailabilityWire | undefined {
  if (!isRecord(value)) return undefined;
  const engine = value.engine === "colima" || value.engine === "docker" || value.engine === "none" ? value.engine : undefined;
  const vm = value.vm === "running" || value.vm === "stopped" || value.vm === "not-initialized" || value.vm === "unavailable" ? value.vm : undefined;
  if (engine === undefined || vm === undefined || typeof value.canGoOnline !== "boolean" || typeof value.platform !== "string" || typeof value.arch !== "string") return undefined;
  return { engine, vm, canGoOnline: value.canGoOnline, platform: value.platform, arch: value.arch };
}

export const enterAcceptedOf = (value: unknown): SandboxEnterWire | undefined => {
  if (!isRecord(value)) return undefined;
  if (value.accepted === "awaiting-consent") return typeof value.promptId === "string" ? { accepted: "awaiting-consent", promptId: value.promptId } : undefined;
  return value.accepted === "started" || value.accepted === "already" ? { accepted: value.accepted } : undefined;
};

export const resetOf = (value: unknown): SandboxResetWire | undefined => {
  if (!isRecord(value)) return undefined;
  if (value.status === "none" || value.status === "started") return { status: value.status };
  return value.status === "awaiting-consent" && typeof value.promptId === "string" ? { status: "awaiting-consent", promptId: value.promptId } : undefined;
};

export const exitOf = (value: unknown): { readonly mode: StatusWire["mode"] } | undefined =>
  isRecord(value) && (value.mode === "ask" || value.mode === "auto-edit" || value.mode === "auto" || value.mode === "full" || value.mode === "accept-all" || value.mode === "plan") ? { mode: value.mode } : undefined;

export const networkOf = (value: unknown): { readonly network: "online" | "offline" } | undefined =>
  isRecord(value) && (value.network === "online" || value.network === "offline") ? { network: value.network } : undefined;

export const applyStartOf = (value: unknown): { readonly status: "awaiting-consent"; readonly promptId: string } | { readonly status: "empty" } | undefined => {
  if (!isRecord(value)) return undefined;
  if (value.status === "empty") return { status: "empty" };
  return value.status === "awaiting-consent" && typeof value.promptId === "string" ? { status: "awaiting-consent", promptId: value.promptId } : undefined;
};

/** Where the switch stands: the snapshot says where the session runs; `GET /sandbox` says whether it is opening. */
export type Where = "unknown" | "host" | "online" | "offline" | "opening";

export function whereOf(status: StatusWire | undefined, opening: boolean): Where {
  if (opening) return "opening";
  if (status === undefined) return "unknown";
  return status.sandbox ?? "host";
}

/** The three places the menu offers (owner rule §12: always visible and selectable). */
export type Place = "host" | "offline" | "online";

/** What choosing `place` asks of the server from `where`, or nothing when it is already there. */
export type Move = { readonly kind: "enter"; readonly network: "online" | "offline" } | { readonly kind: "exit" } | { readonly kind: "network"; readonly network: "online" | "offline" } | undefined;

export function moveOf(where: Where, place: Place): Move {
  if (where === "opening" || where === "unknown") return undefined;
  if (place === "host") return where === "host" ? undefined : { kind: "exit" };
  if (where === "host") return { kind: "enter", network: place };
  return where === place ? undefined : { kind: "network", network: place };
}

/** The progress line of one `sandbox-progress` frame (§7.1 Starting), when it has one. */
export function progressKey(event: unknown): MessageKey | undefined {
  if (!isRecord(event)) return undefined;
  if (event.kind === "probe-start") return "sbxProbe";
  if (event.kind === "probe-done" && event.ok === true) return "sbxProbeOk";
  if (event.kind === "command-container" && event.state === "queued") return "sbxQueued";
  if (event.kind === "command-container" && event.state === "created") return "sbxStarting";
  return undefined;
}

/** What a failure card offers (§7.3): try the same enter again (with its label), the install command, the Docker link. */
export interface FailureActions {
  readonly retry?: MessageKey;
  readonly install?: string;
  readonly dockerLink?: string;
}

const RETRY: ReadonlySet<FailureKind> = new Set(["engine-stopped", "remote-engine", "probe", "copy-changed", "busy", "vm-busy"]);
const PREPARE: ReadonlySet<FailureKind> = new Set(["image-missing", "image-mismatch"]);

export const INSTALL_COMMAND = "brew install colima docker";
export const DOCKER_DESKTOP_URL = "https://www.docker.com/products/docker-desktop/";

export function failureActions(last: SandboxLastWire): FailureActions {
  if (last.status === "in-use") return { retry: "sbxRetry" };
  if (last.status !== "failed") return {};
  if (last.kind === "no-engine") return { install: INSTALL_COMMAND, dockerLink: DOCKER_DESKTOP_URL, retry: "sbxRetry" };
  if (last.kind === "lost") return { retry: "sbxReenter" };
  if (PREPARE.has(last.kind)) return { retry: "sbxPrepare" };
  return RETRY.has(last.kind) ? { retry: "sbxRetry" } : {};
}

/** `POST /sandbox/exec` and `/rerun` (202). */
export const execAcceptedOf = (value: unknown): { readonly accepted: "run" | "entering" } | undefined =>
  isRecord(value) && (value.accepted === "run" || value.accepted === "entering") ? { accepted: value.accepted } : undefined;

/** `GET /security` (P67): where the session runs, as the TUI's /seguridad reads it. */
export type SecurityView = { readonly kind: "host" } | { readonly kind: "sandbox"; readonly tier: string; readonly grade: string; readonly network: "none" | "bridge" };

export function securityOf(value: unknown): SecurityView | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "host") return { kind: "host" };
  if (value.kind !== "sandbox" || typeof value.tier !== "string" || typeof value.grade !== "string") return undefined;
  return value.network === "none" || value.network === "bridge" ? { kind: "sandbox", tier: value.tier, grade: value.grade, network: value.network } : undefined;
}

/** `POST /sandbox/apply/diff` (P64): one review entry's diff, or why it is not shown. The lines stay raw. */
export type FileDiffView =
  | { readonly status: "ok"; readonly lines: readonly DiffLineWire[] }
  | { readonly status: "unavailable"; readonly reason: "too-large" | "binary" | "unreadable" };

const isDiffLine = (line: unknown): line is DiffLineWire =>
  isRecord(line) && (line.kind === "add" || line.kind === "remove" || line.kind === "context") && typeof line.line === "number" && typeof line.text === "string";

export function fileDiffOf(value: unknown): FileDiffView | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === "ok" && isRecord(value.diff) && Array.isArray(value.diff.lines)) return { status: "ok", lines: value.diff.lines.filter(isDiffLine) };
  if (value.status !== "unavailable") return undefined;
  return value.reason === "too-large" || value.reason === "binary" || value.reason === "unreadable" ? { status: "unavailable", reason: value.reason } : undefined;
}
