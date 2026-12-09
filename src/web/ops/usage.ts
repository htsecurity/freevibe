/**
 * Uso y cuotas (web spec §5.6 Sistema, P76): the same rows as the TUI's `/uso` panel (`buildProviderUsage`
 * over the daemon gateway's usage store and cooldowns, one per catalog provider), flattened to the wire
 * with every fact the panel and its detail show: state with its reason and time, meters with their basis,
 * reset source and shared scope, per-model states, the served model and the limit sources. The page
 * words them (S8-R2-01). Without a gateway (tests, a plane not yet listening) the rows come from no events.
 */
import { isLocalOllamaModel } from "../../agent/gateway/agent-routes.js";
import type { Provider, Quota } from "../../catalog/schema.js";
import type { Cooldowns } from "../../gateway/cooldown.js";
import { providerAvailability } from "../../gateway/targets.js";
import type { UsageStore } from "../../gateway/usage.js";
import type { Runtime } from "../../lib/runtime.js";
import { hasKey, readyAccess } from "../../providers/readiness.js";
import type { Meter, ProviderState, ProviderUsage } from "../../usage/types.js";
import { buildProviderUsage } from "../../usage/view.js";
import type { UsageMeterWire, UsageModelWire, UsageRowWire } from "../protocol-admin.js";

const RAW_WINDOW_MS = 48 * 60 * 60_000;

export interface UsageSources {
  readonly usage?: Pick<UsageStore, "events" | "daily">;
  readonly cooldowns?: Pick<Cooldowns, "active">;
}

function resetRuleOf(quota: Quota): UsageMeterWire["resetRule"] {
  if (quota.reset.kind === "rolling") return "rolling";
  if (quota.reset.kind === "calendar") return quota.reset.timeZone === "UTC" ? "calendar-utc" : "calendar-pacific";
  return undefined;
}

function quotaFacts(quota: Quota | undefined): Pick<UsageMeterWire, "scope" | "resetRule"> {
  if (quota === undefined) return {};
  const rule = resetRuleOf(quota);
  return { scope: quota.scope, ...(rule !== undefined ? { resetRule: rule } : {}) };
}

/** One meter as the wire carries it: the Uso rows and the status line (P76) alike. */
export function meterWire(meter: Meter, quota: Quota | undefined): UsageMeterWire {
  return {
    unit: meter.unit,
    window: meter.window,
    ...(meter.model !== undefined ? { model: meter.model } : {}),
    used: meter.used,
    ...(meter.limit !== undefined ? { limit: meter.limit } : {}),
    ...(meter.remaining !== undefined ? { remaining: meter.remaining } : {}),
    ...(meter.resetsAt !== undefined ? { resetsAt: meter.resetsAt } : {}),
    basis: meter.usedBasis,
    shared: meter.sharedScope,
    ...(meter.limitBasis !== undefined ? { limitBasis: meter.limitBasis } : {}),
    ...(meter.resetBasis !== undefined ? { resetBasis: meter.resetBasis } : {}),
    ...(meter.observedAt !== undefined ? { observedAt: meter.observedAt } : {}),
    ...quotaFacts(quota),
  };
}

function untilOf(state: ProviderState): number | undefined {
  if (state.kind === "resting") return state.until;
  if (state.kind === "exhausted") return state.resetsAt;
  return undefined;
}

function reasonOf(state: ProviderState): string | undefined {
  return state.kind === "resting" || state.kind === "attention" ? state.reason : undefined;
}

/** The state as the wire carries it: its kind, plus the time and the reason the TUI's stateText names. */
function stateFields(state: ProviderState): Pick<UsageModelWire, "state" | "until" | "reason"> {
  const until = untilOf(state);
  const reason = reasonOf(state);
  return { state: state.kind, ...(until !== undefined ? { until } : {}), ...(reason !== undefined ? { reason } : {}) };
}

/** The local row's model is really local: the configured one and the last one that answered (no `:cloud`). */
function staysLocal(usage: ProviderUsage): boolean {
  const served = usage.lastAnswer?.servedModel;
  return usage.privacy === "local" && (served === undefined || isLocalOllamaModel(served));
}

function catalogFacts(usage: ProviderUsage, provider: Provider | undefined): Partial<UsageRowWire> {
  if (provider === undefined) return {};
  const sources = provider.quotas.flatMap((quota) => quota.sources.map((url) => ({ quota: quota.id, url })));
  return {
    ...(provider.kind === "local" ? { local: { staysLocal: staysLocal(usage) } } : {}),
    published: provider.quotas.length > 0,
    ...(sources.length > 0 ? { sources } : {}),
  };
}

export function usageRowWire(usage: ProviderUsage, provider?: Provider): UsageRowWire {
  const { requests, ok, rateLimited, failed, tokens, tokensUnknown } = usage.today;
  const today = { requests, ok, rateLimited, failed, ...(tokens !== undefined ? { tokens } : {}), tokensUnknown };
  const quotaOf = (meter: Meter): Quota | undefined => provider?.quotas.find((quota) => quota.id === meter.quotaId);
  return {
    provider: usage.provider,
    name: usage.name,
    ...stateFields(usage.state),
    today,
    meters: usage.meters.map((meter) => meterWire(meter, quotaOf(meter))),
    models: usage.models.map((item) => ({ model: item.model, ...stateFields(item.state) })),
    privacy: usage.privacy,
    ...(usage.lastAnswer?.servedModel !== undefined ? { servedModel: usage.lastAnswer.servedModel } : {}),
    ...catalogFacts(usage, provider),
  };
}

/** Every catalog provider, idle ones included, as the TUI's `/uso` lists them. */
export function usageRows(runtime: Runtime, sources: UsageSources, now: number, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): readonly UsageRowWire[] {
  const events = sources.usage?.events(now - RAW_WINDOW_MS) ?? [];
  const daily = sources.usage?.daily() ?? [];
  const cooldowns = sources.cooldowns?.active() ?? [];
  return runtime.catalog.providers.map((provider) =>
    usageRowWire(buildProviderUsage({
      provider, availability: providerAvailability(provider, runtime), hasKey: hasKey(provider, runtime), cooldowns, events, daily, now, timeZone,
      ...(provider.kind === "local" ? { local: { running: readyAccess(provider, runtime) !== undefined, ...(runtime.config.localModel !== undefined ? { model: runtime.config.localModel } : {}) } } : {}),
    }), provider),
  );
}
