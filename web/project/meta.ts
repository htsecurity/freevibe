/**
 * What the project page reads from `/app/api/meta` (web spec §2.2), loaded once per page: the card guard's
 * times `promptGuard` (§5.4 rule 6: the constants live once, in the server's prompt-guard.ts, and are never
 * copied into the page; cards wait for them before they open) and each mode's line `modeDetails` (P44,
 * S6-R1-08: the TUI /modo picker's own words, never a separate web text).
 */
import { planeGet } from "../api.js";
import type { PermissionModeWire, WireLocalized } from "../../src/web/protocol.js";
import type { GuardTimes } from "./guard.js";
import { isRecord, localizedOf, num } from "./wire-check.js";

export type ModeDetails = Readonly<Record<PermissionModeWire, WireLocalized>>;

interface PageMeta {
  readonly guard?: GuardTimes;
  readonly modeDetails?: ModeDetails;
}

let loading: Promise<PageMeta | undefined> | undefined;

function timesOf(data: Readonly<Record<string, unknown>>): GuardTimes | undefined {
  const guard = isRecord(data.promptGuard) ? data.promptGuard : undefined;
  const keyGuardMs = num(guard?.keyGuardMs);
  const typingPauseMs = num(guard?.typingPauseMs);
  const typingKeyGuardMs = num(guard?.typingKeyGuardMs);
  if (keyGuardMs === undefined || typingPauseMs === undefined || typingKeyGuardMs === undefined) return undefined;
  return { keyGuardMs, typingPauseMs, typingKeyGuardMs };
}

const MODES: readonly PermissionModeWire[] = ["ask", "auto-edit", "auto", "plan", "full", "accept-all"];

export function modeDetailsOf(value: unknown): ModeDetails | undefined {
  if (!isRecord(value)) return undefined;
  const entries = MODES.map((mode) => [mode, localizedOf(value[mode])] as const);
  if (entries.some(([, words]) => words === undefined)) return undefined;
  return Object.fromEntries(entries) as ModeDetails;
}

function metaOf(data: unknown): PageMeta | undefined {
  if (!isRecord(data)) return undefined;
  const guard = timesOf(data);
  const modeDetails = modeDetailsOf(data.modeDetails);
  return { ...(guard !== undefined ? { guard } : {}), ...(modeDetails !== undefined ? { modeDetails } : {}) };
}

function pageMeta(): Promise<PageMeta | undefined> {
  loading ??= planeGet("/app/api/meta", metaOf).then((result) => {
    if (!result.ok) loading = undefined;
    return result.ok ? result.data : undefined;
  });
  return loading;
}

export async function guardTimes(): Promise<GuardTimes | undefined> {
  return (await pageMeta())?.guard;
}

export async function modeDetails(): Promise<ModeDetails | undefined> {
  return (await pageMeta())?.modeDetails;
}
