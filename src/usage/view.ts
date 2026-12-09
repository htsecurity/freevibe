import { isLocalOllamaModel } from "../agent/gateway/agent-routes.js";
import type { Provider } from "../catalog/schema.js";
import { modelKey, providerKey, type CooldownEntry } from "../gateway/cooldown.js";
import type { Availability } from "../gateway/targets.js";
import { isHeaderParser } from "./live-parsers.js";
import { buildMeters, isLiveFresh, sumTallies, tallyByModel, type DailyAggregate } from "./meters.js";
import { dayStart, nextDayStart } from "./reset-time.js";
import type { PrivacyClass, ProviderState, ProviderUsage, QuotaUnit, UsageEvent } from "./types.js";

/**
 * Builds what `/uso`, the footer and the quota card show for one provider (spec §8.2 view, §8.4).
 * Pure: every input is passed in. Rendering (text, `*`, `~`, times) is the views' job (S14); this
 * module decides which numbers exist at all.
 */

export interface ProviderUsageInput {
  readonly provider: Provider;
  readonly availability: Availability;
  /** A key is configured (decides `keyState` quotas such as Kilo's anonymous limit). */
  readonly hasKey: boolean;
  /** `cooldowns.active()` of the running gateway. */
  readonly cooldowns: readonly CooldownEntry[];
  /** `UsageStore.events(...)`: raw events of the last 48 h, every process. */
  readonly events: readonly UsageEvent[];
  readonly daily: readonly DailyAggregate[];
  readonly now: number;
  /** The user's zone; "today" is 00:00 to 24:00 there. */
  readonly timeZone: string;
  /** Local providers only: the Ollama probe. */
  readonly local?: { readonly running: boolean; readonly model?: string };
  readonly attention?: Extract<ProviderState, { kind: "attention" }>["reason"];
}

type BenchEvent = Extract<UsageEvent, { k: "bench" }>;
type LiveEvent = Extract<UsageEvent, { k: "live" }>;

function activeExhaustion(events: readonly UsageEvent[], provider: string, now: number): BenchEvent[] {
  return events.filter((event): event is BenchEvent => event.k === "bench" && event.p === provider && event.exhausted && (event.resetsAt ?? event.until) > now);
}

function latest<T extends { readonly t: number }>(items: readonly T[]): T | undefined {
  return items.reduce<T | undefined>((best, item) => (!best || item.t >= best.t ? item : best), undefined);
}

function exhaustedState(bench: BenchEvent): ProviderState {
  return { kind: "exhausted", ...(bench.resetsAt !== undefined ? { resetsAt: bench.resetsAt } : {}) };
}

/** Rule 6: our own pause ("resting") and the provider's own reset ("exhausted") stay separate states. */
export function providerState(input: ProviderUsageInput): ProviderState {
  const { availability, provider, now } = input;
  if (!availability.available) return { kind: availability.reason === "disabled" || availability.reason === "other-user" ? "disabled" : "no-key" };
  if (provider.kind === "local" && input.local && !input.local.running) return { kind: "not-running" };
  if (provider.kind === "local" && input.local && !input.local.model) return { kind: "no-local-model" };
  if (input.attention) return { kind: "attention", reason: input.attention };
  const exhausted = latest(activeExhaustion(input.events, provider.id, now).filter((event) => event.m === undefined));
  if (exhausted) return exhaustedState(exhausted);
  const resting = input.cooldowns.find((entry) => entry.key === providerKey(provider.id) && entry.until > now);
  if (resting?.reason === "auth") return { kind: "attention", reason: "auth" };
  if (resting) return { kind: "resting", until: resting.until, reason: resting.reason, scope: "provider" };
  return { kind: "ready" };
}

function modelState(input: ProviderUsageInput, providerWide: ProviderState, model: string): ProviderState {
  if (providerWide.kind !== "ready") return providerWide;
  const exhausted = latest(activeExhaustion(input.events, input.provider.id, input.now).filter((event) => event.m === model));
  if (exhausted) return exhaustedState(exhausted);
  const resting = input.cooldowns.find((entry) => entry.key === modelKey(input.provider.id, model) && entry.until > input.now);
  if (resting) return { kind: "resting", until: resting.until, reason: resting.reason, scope: "model", model };
  return providerWide;
}

function modelsOf(input: ProviderUsageInput, from: number): string[] {
  const prefix = `m:${input.provider.id}/`;
  const seen = input.events.filter((event) => event.p === input.provider.id && event.t >= from && event.m !== undefined).map((event) => event.m ?? "");
  const cooled = input.cooldowns.filter((entry) => entry.key.startsWith(prefix)).map((entry) => entry.key.slice(prefix.length));
  return [...new Set([...seen, ...cooled])].filter((model) => model.length > 0);
}

/** Ollama `:cloud` models leave the machine (§7.9; the same rule as the agent routes, isLocalOllamaModel). */
export function privacyOf(provider: Pick<Provider, "kind" | "privacy">, localModel?: string): PrivacyClass {
  if (provider.kind === "local") return localModel && !isLocalOllamaModel(localModel) ? "leaves-machine" : "local";
  return provider.privacy.trainsOnFreeTier;
}

type TokEvent = Extract<UsageEvent, { k: "tok" }>;
type ReqEvent = Extract<UsageEvent, { k: "req" }>;

/**
 * A tap event and a router `ok` this close in time, for the same provider and model, describe the
 * same answer. The router records a translated stream's `ok` when it ends, right after the tap.
 */
export const ANSWER_MATCH_MS = 60_000;

/**
 * Rule 8: the served model (from the tap) is shown, not the requested alias. The last answer is the
 * newest tap event or router `ok` (a daemon has no tap); a tie goes to the tap. A router `ok` takes
 * the served model only from a tap event of the same answer.
 */
function lastAnswerOf(events: readonly UsageEvent[], provider: string): ProviderUsage["lastAnswer"] {
  const taps = events.filter((event): event is TokEvent => event.k === "tok" && event.p === provider);
  const tapped = latest(taps);
  const answered = latest(events.filter((event): event is ReqEvent => event.k === "req" && event.p === provider && event.o === "ok"));
  if (tapped && (!answered || tapped.t >= answered.t)) {
    return { requestedModel: tapped.m, ...(tapped.served !== undefined ? { servedModel: tapped.served } : {}), at: tapped.t };
  }
  if (!answered) return undefined;
  const same = latest(taps.filter((tap) => tap.m === answered.m && tap.served !== undefined && Math.abs(tap.t - answered.t) <= ANSWER_MATCH_MS));
  return { requestedModel: answered.m, ...(same?.served !== undefined ? { servedModel: same.served } : {}), at: answered.t };
}

/** Rules 4 and 7: every attempt counts; tokens are absent (unknown), never 0, when no answer reported them. */
export function todayOf(events: readonly UsageEvent[], provider: string, from: number, to: number): ProviderUsage["today"] {
  const total = sumTallies(tallyByModel(events, provider, from, to).values());
  const tokens = total.promptTokens + total.completionTokens;
  return {
    requests: total.requests,
    ok: total.ok,
    rateLimited: total.rateLimited,
    failed: total.failed,
    ...(total.tokenReports > 0 ? { tokens } : {}),
    tokensUnknown: Math.max(0, total.ok - total.tokenReports),
  };
}

export function buildProviderUsage(input: ProviderUsageInput): ProviderUsage {
  const from = dayStart(input.now, input.timeZone);
  const to = Math.min(input.now, nextDayStart(input.now, input.timeZone) - 1);
  const state = providerState(input);
  const lastAnswer = lastAnswerOf(input.events, input.provider.id);
  return {
    provider: input.provider.id,
    name: input.provider.name,
    state,
    models: modelsOf(input, from).map((model) => ({ model, state: modelState(input, state, model) })),
    meters: buildMeters({ provider: input.provider, hasKey: input.hasKey, events: input.events, daily: input.daily, now: input.now }),
    today: todayOf(input.events, input.provider.id, from, to),
    privacy: privacyOf(input.provider, input.local?.model ?? lastAnswer?.servedModel),
    ...(lastAnswer ? { lastAnswer } : {}),
  };
}

/** A limit a provider stated in an error body: shown as «límite visto: N (08:12)», never as the Y of X/Y (rule 9). */
export interface SeenLimit {
  readonly unit: QuotaUnit;
  readonly window: "minute" | "day";
  readonly model?: string;
  readonly limit: number;
  readonly observedAt: number;
  readonly resetsAt?: number;
}

export function seenLimits(events: readonly UsageEvent[], provider: string, now: number): SeenLimit[] {
  const newest = new Map<string, LiveEvent>();
  for (const event of events) {
    if (event.k !== "live" || event.p !== provider || isHeaderParser(event.parser) || event.limit === undefined || !isLiveFresh(event, now)) continue;
    const key = `${event.unit}|${event.window}|${event.m ?? ""}`;
    const current = newest.get(key);
    if (!current || current.t <= event.t) newest.set(key, event);
  }
  return [...newest.values()].map((event) => ({
    unit: event.unit,
    window: event.window,
    ...(event.m !== undefined ? { model: event.m } : {}),
    limit: event.limit ?? 0,
    observedAt: event.t,
    ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}),
  }));
}
