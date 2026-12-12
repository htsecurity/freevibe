/**
 * Shape checks of S7's settings answers (web spec §2.6): roles and strategy, the plan card, the IA local
 * state and the catalog update outcome. The page reads only what it checked, so a wrong answer renders
 * nothing rather than garbage. Pure.
 */
import { checks } from "../envelope.js";
import type { AwaitingConsent, WireLocalized } from "../../src/web/protocol.js";
import { isRecord, localizedOf, num, str } from "../project/wire-check.js";

export const ROLES = ["architect", "coder", "advisor", "worker", "reviewer"] as const;
export type RoleName = (typeof ROLES)[number];
export const STRATEGIES = ["balanced", "free-first", "best-quality"] as const;
export type Strategy = (typeof STRATEGIES)[number];

export interface RoleRow {
  readonly role: RoleName;
  readonly model?: string;
  readonly manual: boolean;
  readonly free?: boolean;
  readonly inPer1M?: number;
  readonly outPer1M?: number;
  /** The coder row: a paid automatic coder is held back and the session starts free (S7-R4-01). */
  readonly freeStart?: true;
}

export interface RolesView {
  readonly roles: readonly RoleRow[];
  readonly strategy: Strategy;
  /** The automatic advisor and subtasks switches (P32, P33); absent from an older server. */
  readonly autoAdvisor?: boolean;
  readonly autoSubtasks?: boolean;
  /** "Equipo de modelos" (spec 2026-12-11); absent from an older server. */
  readonly modelTeam?: boolean;
}

const isRole = (value: unknown): value is RoleName => typeof value === "string" && (ROLES as readonly string[]).includes(value);
const isStrategy = (value: unknown): value is Strategy => typeof value === "string" && (STRATEGIES as readonly string[]).includes(value);

function roleOf(value: unknown): RoleRow | undefined {
  if (!isRecord(value) || !isRole(value.role) || typeof value.manual !== "boolean") return undefined;
  const model = str(value.model);
  const inPer1M = num(value.inPer1M);
  const outPer1M = num(value.outPer1M);
  return {
    role: value.role, manual: value.manual,
    ...(model !== undefined ? { model } : {}),
    ...(typeof value.free === "boolean" ? { free: value.free } : {}),
    ...(inPer1M !== undefined && outPer1M !== undefined ? { inPer1M, outPer1M } : {}),
    ...(value.freeStart === true ? { freeStart: true as const } : {}),
  };
}

export function rolesOf(data: unknown): RolesView | undefined {
  if (!isRecord(data) || !Array.isArray(data.roles) || !isStrategy(data.strategy)) return undefined;
  return {
    roles: data.roles.flatMap((item) => roleOf(item) ?? []), strategy: data.strategy,
    ...(typeof data.autoAdvisor === "boolean" ? { autoAdvisor: data.autoAdvisor } : {}),
    ...(typeof data.autoSubtasks === "boolean" ? { autoSubtasks: data.autoSubtasks } : {}),
    ...(typeof data.modelTeam === "boolean" ? { modelTeam: data.modelTeam } : {}),
  };
}

/** `{status:"applied"}`, or a consent with its card (a role or plan that needs an answer). */
export type ApplyAnswer = { readonly status: "applied" } | AwaitingConsent;

export function applyOf(data: unknown): ApplyAnswer | undefined {
  if (isRecord(data) && data.status === "applied") return { status: "applied" };
  return checks.consent(data);
}

/** `GET /projects/:pid/plan/:planId` (S7-R3-03): what became of the plan's last apply. */
export type PlanOutcome = "pending" | "applied" | "not-applied" | "unknown";
const PLAN_OUTCOMES: ReadonlySet<string> = new Set(["pending", "applied", "not-applied", "unknown"]);

export function planOutcomeOf(data: unknown): PlanOutcome | undefined {
  return isRecord(data) && typeof data.outcome === "string" && PLAN_OUTCOMES.has(data.outcome) ? data.outcome as PlanOutcome : undefined;
}

export interface PlanRole {
  readonly role: RoleName;
  readonly name: string;
  readonly price?: string;
  readonly free?: boolean;
  readonly score?: number;
}

export interface PlanView {
  readonly planId: string;
  readonly source: "llm" | "data" | "fallback";
  readonly title: string;
  readonly summary: string;
  readonly roles: readonly PlanRole[];
  readonly effort: "low" | "medium" | "high" | "max";
  readonly budgetUsd?: number;
  readonly totalUsd: number;
  readonly hours: number;
  readonly overBudget: boolean;
  readonly newModels: readonly string[];
}

const EFFORTS = new Set(["low", "medium", "high", "max"]);
const SOURCES = new Set(["llm", "data", "fallback"]);

function planRoleOf(value: unknown): PlanRole | undefined {
  if (!isRecord(value) || !isRole(value.role) || str(value.name) === undefined) return undefined;
  const price = str(value.price);
  const score = num(value.score);
  return {
    role: value.role, name: value.name as string,
    ...(price !== undefined ? { price } : {}),
    ...(typeof value.free === "boolean" ? { free: value.free } : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

function newModelsOf(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => (isRecord(item) && str(item.name) !== undefined ? [item.name as string] : []));
}

export function planOf(data: unknown): PlanView | undefined {
  if (!isRecord(data) || str(data.planId) === undefined || str(data.title) === undefined || str(data.summary) === undefined) return undefined;
  if (!SOURCES.has(String(data.source)) || !EFFORTS.has(String(data.effort)) || !Array.isArray(data.roles)) return undefined;
  const totalUsd = num(data.totalUsd);
  const hours = num(data.hours);
  if (totalUsd === undefined || hours === undefined) return undefined;
  const budgetUsd = num(data.budgetUsd);
  return {
    planId: data.planId as string, source: data.source as PlanView["source"], title: data.title as string, summary: data.summary as string,
    roles: data.roles.flatMap((item) => planRoleOf(item) ?? []), effort: data.effort as PlanView["effort"],
    totalUsd, hours, overBudget: data.overBudget === true, newModels: newModelsOf(data.newModels),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
  };
}

/** Why an installed local model cannot be picked (local-models.ts LocalUnusable). */
export type LocalUnusableView =
  | { readonly kind: "no-tools" }
  | { readonly kind: "too-big"; readonly sizeBytes: number; readonly memoryBytes: number }
  | { readonly kind: "no-info" };

export interface LocalRow {
  readonly id: string;
  /** `provider/id`, what a pick sets as the session model; absent from an older server. */
  readonly ref?: string;
  readonly tools: boolean;
  readonly fits: boolean;
  readonly eligible: boolean;
  readonly recommended: boolean;
  readonly sizeBytes?: number;
  readonly contextLength?: number;
  readonly unusable?: LocalUnusableView;
  /** A custom OpenAI-compatible local server's model: its tool support cannot be read. */
  readonly toolsUnknown?: true;
}

function unusableOf(value: unknown): LocalUnusableView | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "no-tools" || value.kind === "no-info") return { kind: value.kind };
  const sizeBytes = num(value.sizeBytes);
  const memoryBytes = num(value.memoryBytes);
  return value.kind === "too-big" && sizeBytes !== undefined && memoryBytes !== undefined ? { kind: "too-big", sizeBytes, memoryBytes } : undefined;
}

/** Which local servers are on (the server's localServersOf): `none` leaves «En tu ordenador» out. */
export type LocalServersView = "none" | "custom" | "ollama";

const LOCAL_SERVERS: ReadonlySet<string> = new Set<LocalServersView>(["none", "custom", "ollama"]);

export interface LocalView {
  readonly running: boolean;
  readonly otherUser: boolean;
  readonly servers?: LocalServersView;
  readonly models: readonly LocalRow[];
  readonly current?: string;
  readonly numCtx?: number;
  readonly thinking: boolean;
  readonly window?: number;
}

function localRowOf(value: unknown): LocalRow | undefined {
  if (!isRecord(value) || str(value.id) === undefined) return undefined;
  const flags = [value.tools, value.fits, value.eligible, value.recommended];
  if (flags.some((flag) => typeof flag !== "boolean")) return undefined;
  const sizeBytes = num(value.sizeBytes);
  const contextLength = num(value.contextLength);
  const ref = str(value.ref);
  const unusable = unusableOf(value.unusable);
  return {
    id: value.id as string, tools: value.tools === true, fits: value.fits === true, eligible: value.eligible === true, recommended: value.recommended === true,
    ...(ref !== undefined ? { ref } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(unusable !== undefined ? { unusable } : {}),
    ...(value.toolsUnknown === true ? { toolsUnknown: true as const } : {}),
  };
}

export function localOf(data: unknown): LocalView | undefined {
  if (!isRecord(data) || typeof data.running !== "boolean" || !Array.isArray(data.models)) return undefined;
  const current = str(data.current);
  const numCtx = num(data.numCtx);
  const window = num(data.window);
  return {
    running: data.running, otherUser: data.otherUser === true, models: data.models.flatMap((item) => localRowOf(item) ?? []), thinking: data.thinking === true,
    ...(typeof data.servers === "string" && LOCAL_SERVERS.has(data.servers) ? { servers: data.servers as LocalServersView } : {}),
    ...(current !== undefined ? { current } : {}),
    ...(numCtx !== undefined ? { numCtx } : {}),
    ...(window !== undefined ? { window } : {}),
  };
}

export function localUseOf(data: unknown): { readonly model: string; readonly restart: "now" | "after-turn" } | undefined {
  if (!isRecord(data) || str(data.model) === undefined || (data.restart !== "now" && data.restart !== "after-turn")) return undefined;
  return { model: data.model as string, restart: data.restart };
}

export type CatalogOutcome =
  | { readonly ok: true; readonly previous?: string; readonly next: string; readonly active?: string }
  | { readonly ok: false; readonly reason: WireLocalized };

export function catalogOf(data: unknown): { readonly last?: CatalogOutcome } | undefined {
  if (!isRecord(data)) return undefined;
  const last = data.last;
  if (!isRecord(last)) return {};
  if (last.ok === true && str(last.next) !== undefined) {
    const previous = str(last.previous);
    const active = str(last.active);
    return { last: { ok: true, next: last.next as string, ...(previous !== undefined ? { previous } : {}), ...(active !== undefined ? { active } : {}) } };
  }
  const reason = localizedOf(last.reason);
  return last.ok === false && reason !== undefined ? { last: { ok: false, reason } } : {};
}

/** `GET /projects/:pid/loops` (P34): the loop detector's kinds the page names. */
export const LOOP_KINDS = ["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"] as const;
export type LoopKindName = (typeof LOOP_KINDS)[number];

export interface LoopsView {
  readonly detectors: readonly LoopKindName[];
}

const isLoopKind = (value: unknown): value is LoopKindName => typeof value === "string" && (LOOP_KINDS as readonly string[]).includes(value);

/** `POST /projects/:pid/advisor/ask` (P32): the advice, or why the advisor could not give one. */
export type AdvisorAnswer = { readonly model: string; readonly advice: string } | { readonly model: string; readonly failure: string };

export function advisorAnswerOf(data: unknown): AdvisorAnswer | undefined {
  if (!isRecord(data) || typeof data.model !== "string") return undefined;
  if (typeof data.advice === "string") return { model: data.model, advice: data.advice };
  if (typeof data.failure === "string") return { model: data.model, failure: data.failure };
  return undefined;
}

export function loopsOf(data: unknown): LoopsView | undefined {
  if (!isRecord(data) || !Array.isArray(data.detectors)) return undefined;
  return { detectors: data.detectors.filter(isLoopKind) };
}
