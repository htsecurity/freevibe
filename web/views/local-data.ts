/**
 * Decoders for IA local "Descargar" (web spec §8.3): the catalog models still to download and the running
 * or last `ollama pull`, as `GET /models/local` and `GET /models/local/setup` send them. Pure.
 */
import type { WireLocalized } from "../../src/web/protocol.js";
import { isRecord, localizedOf, num, str } from "../project/wire-check.js";

export interface DownloadRow {
  readonly id: string;
  readonly name: string;
  readonly downloadGb?: number;
  readonly minMemoryGb: number;
  readonly fits: boolean;
  readonly recommended: boolean;
}

export type PullPhase = "running" | "done" | "failed";

export interface PullView {
  readonly model: string;
  readonly state: PullPhase;
  readonly pct: number;
  readonly phase: string;
  readonly reason?: WireLocalized;
}

function downloadRowOf(value: unknown): DownloadRow | undefined {
  if (!isRecord(value) || str(value.id) === undefined || str(value.name) === undefined) return undefined;
  const minMemoryGb = num(value.minMemoryGb);
  if (minMemoryGb === undefined || typeof value.fits !== "boolean" || typeof value.recommended !== "boolean") return undefined;
  const downloadGb = num(value.downloadGb);
  return {
    id: value.id as string, name: value.name as string, minMemoryGb, fits: value.fits, recommended: value.recommended,
    ...(downloadGb !== undefined ? { downloadGb } : {}),
  };
}

export function pullOf(value: unknown): PullView | undefined {
  if (!isRecord(value) || str(value.model) === undefined || str(value.phase) === undefined) return undefined;
  const pct = num(value.pct);
  if (pct === undefined || (value.state !== "running" && value.state !== "done" && value.state !== "failed")) return undefined;
  const reason = localizedOf(value.reason);
  return { model: value.model as string, state: value.state, pct, phase: value.phase as string, ...(reason !== undefined ? { reason } : {}) };
}

/** The download half of `GET /models/local` (an older server without it: nothing to download). */
export function downloadsOf(data: unknown): { readonly downloads: readonly DownloadRow[]; readonly pull?: PullView } {
  if (!isRecord(data)) return { downloads: [] };
  const downloads = Array.isArray(data.downloads) ? data.downloads.flatMap((item) => downloadRowOf(item) ?? []) : [];
  const pull = pullOf(data.pull);
  return { downloads, ...(pull !== undefined ? { pull } : {}) };
}

/** `GET /models/local/setup`. */
export function pullStateOf(data: unknown): { readonly pull?: PullView } | undefined {
  if (!isRecord(data)) return undefined;
  const pull = pullOf(data.pull);
  return pull !== undefined ? { pull } : {};
}
