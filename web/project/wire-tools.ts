/**
 * Hand validators for the session tool routes (web spec §2.4, S6): the browser ships no zod (§2.10), so
 * each answer is checked here before a panel reads it; a malformed one is dropped. Pure.
 */
import type {
  ActionResultWire,
  ChangedFileWire,
  CompactWire,
  ContextWire,
  DiffLineWire,
  FileDiffWire,
  InfoCardLineWire,
  InfoCardWire,
  ModeCycleWire,
  PermissionModeWire,
  ResumeWire,
  SessionSummaryWire,
  ThoughtWire,
  UndoPlanFileWire,
  UndoPlanWire,
} from "../../src/web/protocol.js";
import { sessionActivityOf } from "./work-model.js";
import { isRecord, localizedOf, num, str } from "./wire-check.js";

const MODES: ReadonlySet<string> = new Set(["ask", "auto-edit", "auto", "full", "accept-all", "plan"]);
const FILE_STATES: ReadonlySet<string> = new Set(["unchanged", "changed", "missing", "blocked"]);

/** Every element checked; one bad element drops the whole list. */
function listOf<T>(value: unknown, check: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map(check);
  return items.every((item) => item !== undefined) ? (items as T[]) : undefined;
}

export const modeOf = (value: unknown): PermissionModeWire | undefined => (typeof value === "string" && MODES.has(value) ? (value as PermissionModeWire) : undefined);

export function actionResultOf(value: unknown): ActionResultWire | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === "applied") return { status: "applied" };
  if (value.status === "awaiting-consent" && typeof value.promptId === "string") return { status: "awaiting-consent", promptId: value.promptId };
  if (value.status === "refused" && typeof value.code === "string") return { status: "refused", code: value.code };
  if (value.status === "needs-key" && typeof value.provider === "string") return { status: "needs-key", provider: value.provider };
  return undefined;
}

export function modeCycleOf(value: unknown): ModeCycleWire | undefined {
  if (!isRecord(value)) return undefined;
  const result = actionResultOf(value.result);
  const mode = modeOf(value.mode);
  // A mode that is there but unknown is a broken answer, not "no mode".
  if (result === undefined || (value.mode !== undefined && mode === undefined)) return undefined;
  return { result, ...(mode !== undefined ? { mode } : {}) };
}

function sessionOf(value: unknown): SessionSummaryWire | undefined {
  if (!isRecord(value)) return undefined;
  const id = str(value.id);
  const createdAt = num(value.createdAt);
  const updatedAt = num(value.updatedAt);
  const firstPrompt = str(value.firstPrompt);
  const requests = num(value.requests);
  if (id === undefined || createdAt === undefined || updatedAt === undefined || firstPrompt === undefined || requests === undefined) return undefined;
  const activity=sessionActivityOf(value.activity);
  return { id, createdAt, updatedAt, firstPrompt, requests,...(activity?{activity}:{}) };
}

export const sessionsOf = (value: unknown): SessionSummaryWire[] | undefined => listOf(value, sessionOf);

export function resumeOf(value: unknown): ResumeWire | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === "resumed" && typeof value.id === "string") return { status: "resumed", id: value.id };
  if (value.status === "refused" && typeof value.code === "string") return { status: "refused", code: value.code };
  return value.status === "none" ? { status: "none" } : undefined;
}

function changedOf(value: unknown): ChangedFileWire | undefined {
  if (!isRecord(value)) return undefined;
  const index = num(value.index);
  const path = str(value.path);
  const added = num(value.added);
  const removed = num(value.removed);
  const current=value.current;
  if(current!==undefined && (typeof current!=="string"||!/^[a-zA-Z0-9_-]{43}$/u.test(current)))return;
  return index === undefined || path === undefined || added === undefined || removed === undefined ? undefined : { index, path, added, removed,...(current?{current}:{}) };
}

export const changesOf = (value: unknown): ChangedFileWire[] | undefined => listOf(value, changedOf);

function diffLineOf(value: unknown): DiffLineWire | undefined {
  if (!isRecord(value)) return undefined;
  const line = num(value.line);
  const text = str(value.text);
  const kind = value.kind === "context" || value.kind === "add" || value.kind === "remove" ? value.kind : undefined;
  return line === undefined || text === undefined || kind === undefined ? undefined : { kind, line, text };
}

export function fileDiffOf(value: unknown): FileDiffWire | undefined {
  if (!isRecord(value)) return undefined;
  const path = str(value.path);
  const added = num(value.added);
  const removed = num(value.removed);
  const lines = listOf(value.lines, diffLineOf);
  if (path === undefined || added === undefined || removed === undefined || lines === undefined) return undefined;
  return { path, added, removed, isNewFile: value.isNewFile === true, lines };
}

function undoFileOf(value: unknown): UndoPlanFileWire | undefined {
  if (!isRecord(value)) return undefined;
  const rel = str(value.rel);
  const state = typeof value.state === "string" && FILE_STATES.has(value.state) ? (value.state as UndoPlanFileWire["state"]) : undefined;
  const action = value.action === "restore" || value.action === "remove" ? value.action : undefined;
  return rel === undefined || state === undefined || action === undefined ? undefined : { rel, state, action };
}

export function undoPlanOf(value: unknown): UndoPlanWire | undefined {
  if (!isRecord(value)) return undefined;
  if (value.unavailable === "sandbox" || value.unavailable === "none" || value.unavailable === "chat-only") return { unavailable: value.unavailable };
  const id = str(value.id);
  const createdAt = num(value.createdAt);
  const files = listOf(value.files, undoFileOf);
  return id === undefined || createdAt === undefined || files === undefined ? undefined : { id, createdAt, files };
}

export function contextOf(value: unknown): ContextWire | undefined {
  if (!isRecord(value)) return undefined;
  const usedTokens = num(value.usedTokens);
  if (usedTokens === undefined || typeof value.compactable !== "boolean") return undefined;
  const window = num(value.window);
  const percent = num(value.percent);
  return { usedTokens, compactable: value.compactable, ...(window !== undefined ? { window } : {}), ...(percent !== undefined ? { percent } : {}) };
}

export function compactOf(value: unknown): CompactWire | undefined {
  if (!isRecord(value)) return undefined;
  const before = num(value.beforeTokens);
  const after = num(value.afterTokens);
  if (value.status === "compacted" && before !== undefined && after !== undefined) return { status: "compacted", beforeTokens: before, afterTokens: after };
  if (value.status === "failed") return { status: "failed" };
  return value.status === "refused" && typeof value.code === "string" ? { status: "refused", code: value.code } : undefined;
}

export function thoughtOf(value: unknown): ThoughtWire | undefined {
  if (!isRecord(value)) return undefined;
  const index = num(value.index);
  const total = num(value.total);
  const text = str(value.text);
  const chars = num(value.chars);
  const ms = num(value.ms);
  return index === undefined || total === undefined || text === undefined || chars === undefined || ms === undefined ? undefined : { index, total, text, chars, ms };
}

/** `GET /thoughts`: the thought, or `null` when there is none yet (S6-R1-12); undefined when malformed. */
export function thoughtAnswerOf(value: unknown): { readonly thought: ThoughtWire | null } | undefined {
  if (isRecord(value) && value.thought === null) return { thought: null };
  const thought = thoughtOf(value);
  return thought === undefined ? undefined : { thought };
}

export function outputOf(value: unknown): { readonly text: string | null } | undefined {
  if (!isRecord(value)) return undefined;
  if (value.text === null) return { text: null };
  return typeof value.text === "string" ? { text: value.text } : undefined;
}

export const stringsOf = (value: unknown): string[] | undefined => listOf(value, str);

export function revokedOf(value: unknown): { readonly revoked: boolean } | undefined {
  return isRecord(value) && typeof value.revoked === "boolean" ? { revoked: value.revoked } : undefined;
}

function cardLineOf(value: unknown): InfoCardLineWire | undefined {
  if (!isRecord(value)) return undefined;
  const text = localizedOf(value.text);
  if (text === undefined) return undefined;
  const label = localizedOf(value.label);
  const tone = value.tone === "warn" || value.tone === "ok" ? value.tone : undefined;
  return { text, ...(label !== undefined ? { label } : {}), ...(tone !== undefined ? { tone } : {}) };
}

export function infoCardOf(value: unknown): InfoCardWire | undefined {
  if (!isRecord(value)) return undefined;
  const kind = str(value.kind);
  const title = localizedOf(value.title);
  const lines = listOf(value.lines, cardLineOf);
  if (kind === undefined || title === undefined || lines === undefined) return undefined;
  const text = str(value.text);
  return { kind, title, lines, ...(text !== undefined ? { text } : {}) };
}

/** A stored handoff block (session-store SessionHandoff), as `/state` carries it. */
export interface HandoffWire {
  readonly objective: string;
  readonly files: readonly string[];
  readonly failing?: { readonly command: string; readonly error: string };
  readonly ended: string;
}

export function handoffOf(value: unknown): HandoffWire | undefined {
  if (!isRecord(value)) return undefined;
  const objective = str(value.objective);
  const files = listOf(value.files, str);
  const ended = str(value.ended);
  if (objective === undefined || files === undefined || ended === undefined) return undefined;
  const failing = isRecord(value.failing) && typeof value.failing.command === "string" && typeof value.failing.error === "string"
    ? { command: value.failing.command, error: value.failing.error }
    : undefined;
  return { objective, files, ended, ...(failing !== undefined ? { failing } : {}) };
}
