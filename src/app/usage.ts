import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import { providerAvailability } from "../gateway/targets.js";
import { hasKey } from "../providers/readiness.js";
import { buildProviderUsage } from "../usage/view.js";
import type { UsageRow } from "./views/usage-panel.js";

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
      ...(provider.kind === "local" ? { local: { running: gateway.localInfo() !== undefined, model: runtime.config.localModel } } : {}),
    }),
  }));
}
