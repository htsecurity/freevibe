import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import { providerAvailability } from "../gateway/targets.js";
import { hasKey } from "../providers/readiness.js";
import { buildProviderUsage } from "../usage/view.js";
import type { StatusMeter } from "../agent/service/status.js";
import { quotaOf } from "./views/format.js";
import type { UsageRow } from "./views/usage-panel.js";

/**
 * What /usage may say about Ollama. The gateway only asks Ollama about the chosen local model, so with
 * no model chosen nothing was probed: that is "no local model", never "not running" (/doctor and /local
 * ask Ollama directly and may well find it open).
 */
export function localProbe(modelAnswered: boolean, model: string | undefined): { readonly running: boolean; readonly model: string | undefined } {
  const chosen = model !== undefined && model !== "";
  return { running: modelAnswered || !chosen, model };
}

export function appUsageRows(gateway: EmbeddedGateway, now = Date.now(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): UsageRow[] {
  const runtime = gateway.runtime();
  const store = gateway.usage();
  const cooldowns = gateway.cooldowns().active();
  const events = store.events(now - 48 * 60 * 60_000);
  const daily = store.daily();
  return runtime.catalog.providers.map((provider) => ({
    provider,
    usage: buildProviderUsage({
      provider, availability: providerAvailability(provider, runtime), hasKey: hasKey(provider, runtime),
      cooldowns, events, daily, now, timeZone,
      ...(provider.kind === "local" ? { local: localProbe(gateway.localInfo() !== undefined, runtime.config.localModel) } : {}),
    }),
  }));
}

/** Each ready provider's first meter, for the status line (the TUI footer and the web page alike). */
export function statusMeters(gateway: EmbeddedGateway, now = Date.now(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): StatusMeter[] {
  return appUsageRows(gateway, now, timeZone)
    .filter((row) => row.usage.state.kind === "ready")
    .flatMap(({ provider, usage }) => usage.meters.slice(0, 1).map((meter) => ({ provider: usage.provider, meter, quota: quotaOf(provider, meter) })));
}
