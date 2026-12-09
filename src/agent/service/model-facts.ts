import type { Provider } from "../../catalog/schema.js";
import type { Runtime } from "../../lib/runtime.js";
import { isOpenRouterBase } from "../../providers/key-check.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { PaidModelFacts, UnknownPriceFacts } from "./cards.js";

/**
 * The facts of the model consent cards (cards.ts paidModelCard/unknownPriceCard), shared by the TUI's
 * /modelo (commands/model-select.ts) and the service's setModel: one source for the price and the
 * pricing page each client shows.
 */

/** "$0.075", "$2.50", "$15": short enough for a 7-cell column (the TUI model columns use it too). */
export function priceText(perMillion: number): string {
  if (perMillion <= 0) return "0";
  if (perMillion < 0.1) return `$${Number(perMillion.toFixed(3))}`;
  if (perMillion < 10) return `$${perMillion.toFixed(2)}`;
  return `$${Number(perMillion.toFixed(1))}`;
}

/** OpenRouter's page for the model (without a `:free`-style suffix), else the provider's limits or docs. */
function pricingUrl(provider: Provider | undefined, modelId: string): string | undefined {
  if (!provider) return undefined;
  if (isOpenRouterBase(provider.baseUrl)) return `https://openrouter.ai/${modelId.replace(/:[a-z0-9-]+$/iu, "")}`;
  return provider.urls.limits ?? provider.urls.docs;
}

export function paidCardFacts(runtime: Pick<Runtime, "catalog">, model: LiveModelInfo, needsConnect: boolean): PaidModelFacts {
  const provider = runtime.catalog.providers.find((item) => item.id === model.providerId);
  const url = pricingUrl(provider, model.modelId);
  return {
    model: model.displayName, inputPrice: priceText(model.inputPer1M), outputPrice: priceText(model.outputPer1M), provider: model.providerName, needsConnect,
    ...(url ? { pricingUrl: url } : {}),
  };
}

/** A typed `<provider>/<model-id>` the live list does not show. */
export function unknownPriceFacts(provider: Provider, ref: string): UnknownPriceFacts {
  const modelId = ref.slice(provider.id.length + 1);
  const url = pricingUrl(provider, modelId);
  return { modelId, provider: provider.name, ...(url ? { pricingUrl: url } : {}) };
}
