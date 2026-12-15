import { advice, parallelPhases, type GuardianState, type Report, type ReviewerName, type ReviewPreview } from "../guardian/protocol.js";
import { isRecord } from "./wire-check.js";

const isCount = (n: unknown): boolean => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isToken = (s: unknown): boolean => typeof s === "string" && /^[a-f0-9]{32}$/u.test(s);

function validProof(f: Record<string,unknown>): boolean {
  const p = f.proof;
  const t = f.relatedTest;
  if (p === undefined) return t === undefined;
  if (f.rule !== "boundary" || !isRecord(p) || !Number.isFinite(p.limit) || typeof p.above !== "boolean" || typeof p.inclusive !== "boolean") return false;
  if (p.nextLimit !== undefined || p.nextInclusive !== undefined) {
    if (!Number.isFinite(p.nextLimit) || typeof p.nextInclusive !== "boolean" || p.nextLimit === p.limit) return false;
  }
  if (p.yes === undefined && p.no === undefined) return t === undefined;
  if (p.yes === p.no) return false;
  return Number.isFinite(p.yes) && Number.isFinite(p.no)
    && (t === undefined || (isRecord(t) && typeof t.path === "string" && isCount(t.line)));
}

function isReviewer(value: unknown): value is ReviewerName {
  return value === "codex" || value === "claude";
}

export function reviewersOf(data: unknown): ReviewerName[] | undefined {
  if (!isRecord(data) || !Array.isArray(data.reviewers) || data.reviewers.length > 2 || !data.reviewers.every(isReviewer)) return;
  return new Set(data.reviewers).size === data.reviewers.length ? data.reviewers : undefined;
}

function validParallel(p: unknown, reviewers: ReviewerName[]): boolean {
  if (p === undefined) return true;
  if (!isRecord(p) || !isReviewer(p.reviewer) || !reviewers.includes(p.reviewer)
      || !parallelPhases.some(phase => phase === p.phase)
      || (p.limit !== 1 && p.limit !== 3 && p.limit !== 5) || typeof p.used !== "number" || !isCount(p.used) || p.used > p.limit
      || !isCount(p.endsAt) || (p.reviewing !== undefined && !isCount(p.reviewing)) || (p.queued !== undefined && !isCount(p.queued))) return false;
  if (p.blocked !== undefined && !["sensitive","outside","incomplete","disconnected","account"].some(reason => p.blocked === reason)) return false;
  const r = p.result;
  return r === undefined || (isRecord(r) && isCount(r.revision) && typeof r.text === "string" && r.text.length <= 32_000
    && typeof r.number === "number" && isCount(r.number) && r.number > 0 && r.number <= p.used);
}

export function reportOf(data: unknown): Report | undefined {
  if (!isRecord(data) || !isCount(data.revision) || !isCount(data.watched) || !isCount(data.total) || !isCount(data.skipped) || typeof data.partial !== "boolean") return;
  if (!Array.isArray(data.changes) || !data.changes.every((c: unknown) => isRecord(c) && typeof c.path === "string" && isCount(c.added) && isCount(c.removed) && ["new","edit","delete","unavailable"].includes(String(c.kind)))) return;
  if (!Array.isArray(data.findings) || !data.findings.every((f: unknown) => isRecord(f) && typeof f.path === "string" && (f.line === undefined || isCount(f.line)) && typeof f.rule === "string" && Object.hasOwn(advice, f.rule) && validProof(f) && (f.severity === "error" || f.severity === "warning"))) return;
  return data as unknown as Report;
}

export function guardOf(data: unknown): GuardianState | undefined {
  if (!isRecord(data) || !isToken(data.id) || !reportOf(data)) return;
  const reviewers = reviewersOf(data);
  if (!reviewers || !validParallel(data.parallel, reviewers)) return;
  return data as unknown as GuardianState;
}

export function previewOf(data: unknown): ReviewPreview | undefined {
  return isRecord(data) && typeof data.text === "string" && typeof data.ticket === "string" && isToken(data.ticket) && typeof data.revision === "number" && isCount(data.revision) ? { text: data.text, ticket: data.ticket, revision: data.revision } : undefined;
}
