/**
 * `/api/status` as the read-only pages use it (Proveedores, Rutas, the gateway line, the notice; P105,
 * P106): a hand validator (the browser ships no zod, §2.10) and the pure views the dashboard computed.
 * Ported unchanged from the dashboard script; times are absolute so polls do not churn the DOM.
 */
import type { MessageKey } from "./i18n-strings.js";

export interface WireLocalizedText {
  readonly es?: string;
  readonly en?: string;
}

export interface Bench {
  readonly scope: "provider" | "model";
  readonly model?: string;
  readonly remainingMs: number;
}

export interface ProviderStatus {
  readonly id: string;
  readonly name: string;
  readonly kind: "cloud" | "local";
  readonly available: boolean;
  readonly reason?: string;
  readonly keySource?: string;
  readonly summary: WireLocalizedText;
  readonly signupUrl: string;
  readonly benched: readonly Bench[];
}

export interface RouteStatus {
  readonly alias: string;
  readonly description: WireLocalizedText;
  readonly candidates: readonly { readonly provider: string; readonly model: string; readonly ready: boolean; readonly remainingMs: number }[];
}

export interface GatewayStatus {
  readonly version: string;
  readonly baseUrl: string;
  readonly catalogVerifiedAt: string;
  readonly providers: readonly ProviderStatus[];
  readonly routes: readonly RouteStatus[];
  readonly usageToday: readonly { readonly provider: string; readonly requests: number }[];
  readonly models: readonly string[];
  readonly imageModels?: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): WireLocalizedText => (isRecord(value) ? { es: str(value.es), en: str(value.en) } : {});

function bench(value: unknown): Bench[] {
  if (!isRecord(value) || (value.scope !== "provider" && value.scope !== "model")) return [];
  return [{ scope: value.scope, ...(typeof value.model === "string" ? { model: value.model } : {}), remainingMs: num(value.remainingMs) }];
}

function provider(value: unknown): ProviderStatus[] {
  if (!isRecord(value) || typeof value.id !== "string") return [];
  return [{
    id: value.id,
    name: str(value.name) || value.id,
    kind: value.kind === "local" ? "local" : "cloud",
    available: value.available === true,
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
    ...(typeof value.keySource === "string" ? { keySource: value.keySource } : {}),
    summary: text(value.summary),
    signupUrl: str(value.signupUrl),
    benched: list(value.benched).flatMap(bench),
  }];
}

function route(value: unknown): RouteStatus[] {
  if (!isRecord(value) || typeof value.alias !== "string") return [];
  const candidates = list(value.candidates).flatMap((item) =>
    isRecord(item) ? [{ provider: str(item.provider), model: str(item.model), ready: item.ready === true, remainingMs: num(item.remainingMs) }] : [],
  );
  return [{ alias: value.alias, description: text(value.description), candidates }];
}

/** The status, or undefined when `value` is not one. */
export function parseStatus(value: unknown): GatewayStatus | undefined {
  if (!isRecord(value) || value.name !== "freevibe") return undefined;
  return {
    version: str(value.version),
    baseUrl: str(value.baseUrl),
    catalogVerifiedAt: str(value.catalogVerifiedAt),
    providers: list(value.providers).flatMap(provider),
    routes: list(value.routes).flatMap(route),
    usageToday: list(value.usageToday).flatMap((row) => (isRecord(row) ? [{ provider: str(row.provider), requests: num(row.requests) }] : [])),
    models: list(value.models).filter((id): id is string => typeof id === "string"),
    ...(Array.isArray(value.imageModels)?{imageModels:value.imageModels.filter((id):id is string=>typeof id==="string"&&id.length<=256)}:{}),
  };
}

export type ProviderState = "ready" | "resting" | "nokey" | "off" | "setting";

export function providerState(item: ProviderStatus): ProviderState {
  if (!item.available) {
    if (item.reason === "disabled") return "off";
    if (item.reason === "missing_setting") return "setting";
    return "nokey";
  }
  return item.benched.some((entry) => entry.scope === "provider" && entry.remainingMs > 0) ? "resting" : "ready";
}

/** Absolute time (ms since the epoch) when a cooldown ends, rounded so polls don't churn the DOM. */
export function untilOf(fetchedAt: number, remainingMs: number): number {
  if (!remainingMs || remainingMs <= 0) return 0;
  return Math.round((fetchedAt + remainingMs) / 1000) * 1000;
}

const providerWait = (item: ProviderStatus): number => Math.max(0, ...item.benched.filter((entry) => entry.scope === "provider").map((entry) => entry.remainingMs));

export interface NoticeData {
  readonly tone: "error" | "info" | "rest";
  readonly title: MessageKey;
  readonly body: MessageKey;
  readonly until?: number;
  readonly link?: true;
}

export function noticeData(status: GatewayStatus | undefined, gateway: "loading" | "up" | "down", authFailed: boolean, fetchedAt: number): NoticeData | null {
  if (gateway === "down") return { tone: "error", title: "nTitleDown", body: "nBodyDown" };
  if (authFailed) return { tone: "error", title: "nTitleAuth", body: "nBodyAuth" };
  if (!status) return null;
  const states = status.providers.map(providerState);
  if (!states.some((item) => item === "ready" || item === "resting")) return { tone: "info", title: "nTitleSetup", body: "nBodySetup", link: true };
  if (states.includes("ready")) return null;
  const waits = status.providers.flatMap((item) => item.benched.filter((entry) => entry.scope === "provider").map((entry) => entry.remainingMs));
  return { tone: "rest", title: "nTitleResting", body: "nBodyResting", until: untilOf(fetchedAt, Math.min(...waits)), link: true };
}

export interface ProviderRow {
  readonly id: string;
  readonly name: string;
  readonly kind: "cloud" | "local";
  readonly state: ProviderState;
  readonly summary: WireLocalizedText;
  readonly signupUrl: string;
  /** A cloud provider that is ready with no saved key needs none. */
  readonly keyless: boolean;
  readonly requests: number;
  readonly providerUntil: number;
  readonly models: readonly { readonly model: string; readonly until: number }[];
}

export function providerRows(status: GatewayStatus, fetchedAt: number): ProviderRow[] {
  const totals = new Map<string, number>();
  for (const row of status.usageToday) totals.set(row.provider, (totals.get(row.provider) ?? 0) + row.requests);
  return status.providers.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    // S8-R1-12: a local provider the router cannot use yet (no local model) needs a setting, as the count says.
    state: providerState(item) === "ready" && !routable(item, status) ? "setting" : providerState(item),
    summary: item.summary,
    signupUrl: item.signupUrl,
    keyless: item.kind === "cloud" && item.available && !item.keySource,
    requests: totals.get(item.id) ?? 0,
    providerUntil: untilOf(fetchedAt, providerWait(item)),
    models: item.benched.filter((entry) => entry.scope === "model").map((entry) => ({ model: entry.model ?? "", until: untilOf(fetchedAt, entry.remainingMs) })),
  }));
}

export type HopState = "next" | "ready" | "resting" | "off" | "nolocal";

export interface Hop {
  readonly n: number;
  readonly name: string;
  readonly model: string;
  readonly state: HopState;
  readonly until: number;
}

export interface RouteView {
  readonly alias: string;
  readonly description: WireLocalizedText;
  readonly hops: readonly Hop[];
}

export function routeViews(status: GatewayStatus, fetchedAt: number): RouteView[] {
  const providers = new Map(status.providers.map((item) => [item.id, item]));
  return status.routes.map((entry) => {
    let nextTaken = false;
    const hops = entry.candidates.map((candidate, index): Hop => {
      const owner = providers.get(candidate.provider);
      const until = Math.max(untilOf(fetchedAt, candidate.remainingMs), owner ? untilOf(fetchedAt, providerWait(owner)) : 0);
      let state: HopState;
      if (candidate.model === "@local") state = "nolocal";
      else if (!candidate.ready) state = "off";
      else if (until > fetchedAt) state = "resting";
      else if (!nextTaken) {
        state = "next";
        nextTaken = true;
      } else state = "ready";
      return { n: index + 1, name: owner ? owner.name : candidate.provider, model: candidate.model, state, until };
    });
    return { alias: entry.alias, description: entry.description, hops };
  });
}

/** The fallback route names, before the first status arrives. */
export const FALLBACK_ALIASES: readonly { readonly alias: string; readonly description: WireLocalizedText }[] = [
  { alias: "freevibe/coder", description: { en: "The best free coding models, tried in order.", es: "Los mejores modelos gratis para programar, por orden." } },
  { alias: "freevibe/fast", description: { en: "Quick answers for small edits and chat.", es: "Respuestas rápidas para cambios pequeños y chat." } },
  { alias: "freevibe/reasoning", description: { en: "Slower models that think step by step.", es: "Modelos más lentos que razonan paso a paso." } },
  { alias: "freevibe/local", description: { en: "A model running on your own computer.", es: "Un modelo que corre en tu propio ordenador." } },
];

export interface ModelOptions {
  readonly aliases: readonly string[];
  readonly direct: readonly string[];
}

export function modelOptions(status: GatewayStatus | undefined): ModelOptions {
  const ids = status ? status.models : FALLBACK_ALIASES.map((item) => item.alias);
  const aliasSet = new Set(status ? status.routes.map((entry) => entry.alias) : FALLBACK_ALIASES.map((item) => item.alias));
  return { aliases: ids.filter((id) => aliasSet.has(id)), direct: ids.filter((id) => !aliasSet.has(id)) };
}

export function preferredDefault(all: readonly string[]): string {
  return all.includes("freevibe/coder") ? "freevibe/coder" : all[0] ?? "";
}

/**
 * S8-R1-12: whether the router can use a provider now. A local provider listed in routes needs one usable
 * hop (a local model chosen); one in no route (a custom local API) goes by its availability.
 */
function routable(item: ProviderStatus, status: GatewayStatus): boolean {
  if (item.kind !== "local") return true;
  const hops = status.routes.flatMap((route) => route.candidates).filter((candidate) => candidate.provider === item.id);
  return hops.length === 0 || hops.some((candidate) => candidate.ready);
}

/** The one "N of M ready" every page shows (sidebar, Proveedores, Bienvenida, Sistema). */
export function readyCount(status: GatewayStatus): { readonly ready: number; readonly total: number } {
  const ready = status.providers.filter((item) => providerState(item) === "ready" && routable(item, status)).length;
  return { ready, total: status.providers.length };
}
