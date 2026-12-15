/**
 * Hand validators for what the projects, session and hub routes answer (web spec §2.3, §2.4, §2.7): the
 * browser ships no zod (§2.10), so each answer and frame is checked here before the page reads it, and
 * a malformed one is dropped. Pure.
 */
import type {
  FsBrowseEntry,
  FsBrowseResponse,
  FsPickResponse,
  HeldBy,
  InputAcceptedWire,
  OpenProjectResponse,
  ProjectState,
  ProjectSummary,
  PromptWire,
  QueuedItemWire,
  StatusMeterWire,
  StatusWire,
  TranscriptItemWire,
  TranscriptPage,
  WelcomeWire,
  WireFrame,
  WireLocalized,
  WirePromptOption,
} from "../../src/web/protocol.js";

export type Rec = Readonly<Record<string, unknown>>;

export const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);
export const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
export const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

const OPAQUE = /^[A-Za-z0-9_-]{22}$/u;
const PID = /^[0-9a-f]{16}$/u;
const MODES = new Set(["ask", "auto-edit", "auto", "full", "accept-all", "plan"]);
const EFFORTS = new Set(["low", "medium", "high", "max"]);
const TONES = new Set(["normal", "careful", "danger"]);

export function localizedOf(value: unknown): WireLocalized | undefined {
  return isRecord(value) && typeof value.es === "string" && typeof value.en === "string" ? { es: value.es, en: value.en } : undefined;
}

/** Every element checked; one bad element drops the whole list. */
function listOf<T>(value: unknown, check: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map(check);
  return items.every((item) => item !== undefined) ? (items as T[]) : undefined;
}

function optionOf(value: unknown): WirePromptOption | undefined {
  if (!isRecord(value) || typeof value.value !== "string") return undefined;
  const label = localizedOf(value.label);
  if (label === undefined) return undefined;
  const note = isRecord(value.note) ? localizedOf(value.note.prompt) : undefined;
  const field = isRecord(value.field) ? localizedOf(value.field.label) : undefined;
  const maxLength = isRecord(value.field) ? num(value.field.maxLength) : undefined;
  return {
    value: value.value,
    label,
    ...(localizedOf(value.detail) !== undefined ? { detail: localizedOf(value.detail) } : {}),
    ...(value.tone === "danger" || value.tone === "normal" ? { tone: value.tone } : {}),
    ...(note !== undefined && isRecord(value.note) ? { note: { prompt: note, required: value.note.required === true } } : {}),
    ...(field !== undefined ? { field: { kind: "text" as const, label: field, maxLength: maxLength ?? 120 } } : {}),
    ...(value.requires === "full-diff" ? { requires: "full-diff" as const } : {}),
  };
}

function cardOf(value: unknown): PromptWire["card"] | undefined {
  if (!isRecord(value)) return undefined;
  const title = localizedOf(value.title);
  const body = listOf(value.body, localizedOf);
  const options = listOf(value.options, optionOf);
  const tone = str(value.tone);
  const keyGuardMs = num(value.keyGuardMs) ?? 0;
  if (title === undefined || body === undefined || options === undefined || tone === undefined || !TONES.has(tone)) return undefined;
  if (typeof value.defaultValue !== "string" || typeof value.cancelValue !== "string" || keyGuardMs < 0) return undefined;
  return { title, body, options, tone: tone as PromptWire["card"]["tone"], defaultValue: value.defaultValue, cancelValue: value.cancelValue, keyGuardMs };
}

function scopeOf(value: unknown): PromptWire["scope"] | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "hub") return { kind: "hub" };
  return value.kind === "project" && typeof value.pid === "string" ? { kind: "project", pid: value.pid } : undefined;
}

/** A pending prompt (§2.7 PromptWire). Unlike an S4 consent, its cancel value need not be an offered option. */
export function promptOf(value: unknown): PromptWire | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !OPAQUE.test(value.id) || typeof value.kind !== "string") return undefined;
  const card = cardOf(value.card);
  const scope = scopeOf(value.scope);
  const createdAt = num(value.createdAt);
  if (card === undefined || scope === undefined || createdAt === undefined || (value.lifetime !== "turn" && value.lifetime !== "ui")) return undefined;
  return {
    id: value.id, kind: value.kind, scope, lifetime: value.lifetime, card, createdAt,
    ...(isRecord(value.detail) ? { detail: value.detail } : {}),
    ...(num(value.expiresAt) !== undefined ? { expiresAt: num(value.expiresAt) } : {}),
  };
}

export function frameOf(value: unknown): WireFrame | undefined {
  if (!isRecord(value) || !Number.isInteger(value.seq) || (value.seq as number) < 0 || num(value.at) === undefined) return undefined;
  if (!isRecord(value.e) || typeof value.e.type !== "string") return undefined;
  return { seq: value.seq as number, at: value.at as number, ...(typeof value.session === "string" ? { session: value.session } : {}), e: value.e as WireFrame["e"] };
}

const optionalNum = (value: unknown): boolean => value === undefined || num(value) !== undefined;

/** One status-line meter (P76): the fields meterText reads, each of its type; anything else is dropped. */
function statusMeterOf(value: unknown): StatusMeterWire | undefined {
  if (!isRecord(value) || typeof value.provider !== "string" || !isRecord(value.meter)) return undefined;
  const meter = value.meter;
  const shaped = typeof meter.unit === "string" && typeof meter.window === "string" && num(meter.used) !== undefined && typeof meter.basis === "string" && typeof meter.shared === "boolean";
  return shaped && optionalNum(meter.limit) && optionalNum(meter.remaining) && optionalNum(meter.observedAt) ? (value as unknown as StatusMeterWire) : undefined;
}

const statusMetersOf = (value: unknown): StatusMeterWire[] =>
  (Array.isArray(value) ? value : []).flatMap((item: unknown) => {
    const meter = statusMeterOf(item);
    return meter === undefined ? [] : [meter];
  });

export function statusOf(value: unknown): StatusWire | undefined {
  if (!isRecord(value) || typeof value.model !== "string" || typeof value.mode !== "string" || !MODES.has(value.mode)) return undefined;
  if (typeof value.chatOnly !== "boolean" || typeof value.running !== "boolean") return undefined;
  const effort = typeof value.effort === "string" && EFFORTS.has(value.effort) ? value.effort : undefined;
  const sandbox = value.sandbox === "online" || value.sandbox === "offline" ? value.sandbox : undefined;
  return {
    ...(value as unknown as StatusWire),
    vision:value.vision===true?true:undefined,
    turnRequests: num(value.turnRequests) ?? 0,
    meters: statusMetersOf(value.meters),
    ...(effort === undefined ? { effort: undefined } : {}),
    ...(sandbox === undefined ? { sandbox: undefined } : {}),
    ...(value.noModel === true ? { noModel: true as const } : { noModel: undefined }),
  };
}

function queuedOf(value: unknown): QueuedItemWire | undefined {
  return isRecord(value) && typeof value.id === "string" && typeof value.text === "string" ? { id: value.id, text: value.text, ...(value.steerable===true?{steerable:true as const}:{}) } : undefined;
}

export const queueOf = (value: unknown): QueuedItemWire[] | undefined => listOf(value, queuedOf);

const itemOf = (value: unknown): TranscriptItemWire | undefined => (isRecord(value) && typeof value.kind === "string" ? (value as TranscriptItemWire) : undefined);

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function readyOf(value: unknown): WelcomeWire["ready"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => (isRecord(item) && typeof item.name === "string" ? [{ name: item.name, keyless: item.keyless === true }] : []));
}

export function welcomeOf(value: unknown): WelcomeWire | undefined {
  if (!isRecord(value) || typeof value.folder !== "string" || typeof value.model !== "string" || typeof value.mode !== "string" || !MODES.has(value.mode)) return undefined;
  const roles = isRecord(value.roles) ? value.roles : {};
  const local = isRecord(value.local) && typeof value.local.model === "string" ? value.local : undefined;
  const last = isRecord(value.lastSession) && typeof value.lastSession.firstPrompt === "string" ? value.lastSession : undefined;
  const effort = typeof value.effort === "string" && EFFORTS.has(value.effort) ? (value.effort as WelcomeWire["effort"]) : undefined;
  return {
    version: str(value.version) ?? "", folder: value.folder, git: value.git === true, subfolder: value.subfolder === true,
    ...(typeof value.branch === "string" ? { branch: value.branch } : {}),
    mode: value.mode as WelcomeWire["mode"], model: value.model,
    ...(typeof value.modelName === "string" ? { modelName: value.modelName } : {}),
    ...(typeof value.free === "boolean" ? { free: value.free } : {}),
    ready: readyOf(value.ready),
    ...(local !== undefined ? { local: { model: String(local.model), ...(num(local.contextTokens) !== undefined ? { contextTokens: num(local.contextTokens) } : {}) } } : {}),
    instructions: strings(value.instructions),
    roles: { ...(typeof roles.advisor === "string" ? { advisor: roles.advisor } : {}), ...(typeof roles.architect === "string" ? { architect: roles.architect } : {}) },
    isolated: value.isolated === true,
    ...(value.sandbox === "online" || value.sandbox === "offline" ? { sandbox: value.sandbox } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(num(value.budgetUsd) !== undefined ? { budgetUsd: num(value.budgetUsd) } : {}),
    ...(last !== undefined ? { lastSession: { ageMs: num(last.ageMs) ?? 0, firstPrompt: String(last.firstPrompt) } } : {}),
    ...(value.noModel === true ? { noModel: true as const } : {}),
    ...(value.teamKept === true ? { teamKept: true as const } : {}),
  };
}

import { sessionActivityOf,workOf } from "./work-model.js";
export function projectStateOf(value: unknown): ProjectState | undefined {
  if (!isRecord(value) || typeof value.pid !== "string" || !PID.test(value.pid) || typeof value.name !== "string") return undefined;
  const transcript = listOf(value.transcript, itemOf);
  const pending = listOf(value.pending, promptOf);
  const queue = queueOf(value.queue);
  const lastSeq = num(value.lastSeq);
  if (transcript === undefined || pending === undefined || queue === undefined || lastSeq === undefined || !isRecord(value.session)) return undefined;
  const snapshot = value.snapshot === undefined ? undefined : statusOf(value.snapshot);
  const welcome = welcomeOf(value.welcome);
  const turn = isRecord(value.turn) && num(value.turn.startSeq) !== undefined ? { active: true as const, startSeq: value.turn.startSeq as number } : undefined;
  return {
    pid: value.pid, name: value.name, displayPath: str(value.displayPath) ?? "", chatOnly: value.chatOnly === true,
    ...(snapshot !== undefined ? { snapshot } : {}),
    session: { ...(typeof value.session.id === "string" ? { id: value.session.id } : {}), resumed: value.session.resumed === true,
      ...(value.session.resumed!==true && !transcript.length && typeof value.session.draftFrom==="string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(value.session.draftFrom)?{draftFrom:value.session.draftFrom}:{}) },
    ...(value.work?{work:workOf(value.work)}:{}),
    transcript, ...(typeof value.transcriptBefore === "string" ? { transcriptBefore: value.transcriptBefore } : {}),
    ...(turn !== undefined ? { turn } : {}), pending, queue, lastSeq,
    ...(welcome !== undefined ? { welcome } : {}),
  };
}

export function transcriptPageOf(value: unknown): TranscriptPage | undefined {
  if (!isRecord(value)) return undefined;
  const items = listOf(value.items, itemOf);
  return items === undefined ? undefined : { items, ...(typeof value.before === "string" ? { before: value.before } : {}) };
}

export function heldByOf(value: unknown): HeldBy | undefined {
  if (!isRecord(value) || (value.client !== "tui" && value.client !== "headless" && value.client !== "web") || num(value.since) === undefined) return undefined;
  const relation = value.relation === "parent" || value.relation === "child" ? value.relation : "same";
  return { client: value.client, since: value.since as number, relation };
}

function summaryOf(value: unknown): ProjectSummary | undefined {
  if (!isRecord(value) || typeof value.pid !== "string" || !PID.test(value.pid) || typeof value.name !== "string") return undefined;
  const live = value.live === "open" || value.live === "parked" ? value.live : "closed";
  const heldBy = heldByOf(value.heldBy);
  const activity=sessionActivityOf(value.activity);
  const branch=typeof value.branch==="string"&&/^[^\p{C}]{1,120}$/u.test(value.branch)?value.branch:undefined;
  const currentSession=typeof value.currentSession==="string"&&/^[a-zA-Z0-9_-]{1,64}$/u.test(value.currentSession)?value.currentSession:undefined;
  return {
    ...(activity?{activity}:{}),...(branch?{branch}:{}),...(currentSession?{currentSession}:{}),
    ...(live==="open" && value.checkingAccount===true?{checkingAccount:true}:{}),
    pid: value.pid, name: value.name, displayPath: str(value.displayPath) ?? "", trusted: value.trusted === true,
    ...(num(value.lastOpenedAt) !== undefined ? { lastOpenedAt: num(value.lastOpenedAt) } : {}),
    live, running: value.running === true, pendingPrompt: value.pendingPrompt === true, chatOnly: value.chatOnly === true,
    sessionCount: num(value.sessionCount) ?? 0, ...(heldBy !== undefined ? { heldBy } : {}),
  };
}

export const projectsOf = (value: unknown): ProjectSummary[] | undefined => listOf(value, summaryOf);

export function openOf(value: unknown): OpenProjectResponse | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === "open" && typeof value.pid === "string" && PID.test(value.pid)) return { status: "open", pid: value.pid };
  if (value.status === "awaiting-consent" && typeof value.promptId === "string") return { status: "awaiting-consent", promptId: value.promptId };
  return undefined;
}

export function pickOf(value: unknown): FsPickResponse | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.path === "string") return { path: value.path };
  if (value.cancelled === true) return { cancelled: true };
  return value.unavailable === true ? { unavailable: true } : undefined;
}

function entryOf(value: unknown): FsBrowseEntry | undefined {
  if (!isRecord(value) || typeof value.name !== "string") return undefined;
  const token = typeof value.token === "string" && OPAQUE.test(value.token) ? value.token : null;
  return { name: value.name, token, git: value.git === true, protected: value.protected === true || token === null, hidden: value.hidden === true };
}

export function browseOf(value: unknown): FsBrowseResponse | undefined {
  if (!isRecord(value) || typeof value.token !== "string" || typeof value.display !== "string") return undefined;
  const entries = listOf(value.entries, entryOf);
  if (entries === undefined) return undefined;
  return {
    token: value.token, display: value.display, entries,
    ...(typeof value.parentToken === "string" ? { parentToken: value.parentToken } : {}),
    ...(value.truncated === true ? { truncated: true as const } : {}),
  };
}

export function inputAcceptedOf(value: unknown): InputAcceptedWire | undefined {
  if (!isRecord(value)) return undefined;
  const pending = value.draftPending === true ? {draftPending:true as const} : {};
  if (value.accepted === "run") return { accepted: "run",...pending };
  return value.accepted === "queued" && num(value.position) !== undefined ? { accepted: "queued", position: value.position as number,...pending } : undefined;
}

export const newProjectOf = (value: unknown): { path: string } | undefined => (isRecord(value) && typeof value.path === "string" ? { path: value.path } : undefined);
