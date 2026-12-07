/**
 * Reasoning effort upstream (A3): the levels a model accepts come from the public market list
 * (`reasoning.supported_efforts`), so a model released tomorrow is handled the day it is listed.
 * The router only receives the lookup; nothing here fetches.
 */
import type { MarketIndex } from "../models/market.js";
import type { Target } from "./targets.js";

/** The efforts `target` accepts: [] when the list says none, undefined when nothing is known. */
export type ReasoningEfforts = (target: Target) => readonly string[] | undefined;

/** Lowest to highest, as providers name them. `none` turns reasoning off and is never chosen. */
const SCALE = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const rank = (level: string): number => SCALE.indexOf(level as (typeof SCALE)[number]);

/**
 * The supported level closest to `requested`: the highest one not above it, else the lowest one above
 * it; undefined when the model supports no reasoning level at all.
 */
export function clampEffort(requested: string, supported: readonly string[]): string | undefined {
  const wanted = rank(requested);
  const usable = supported.filter((level) => rank(level) > 0).sort((a, b) => rank(a) - rank(b));
  if (wanted < 0 || usable.length === 0) return undefined;
  const below = usable.filter((level) => rank(level) <= wanted);
  return below.at(-1) ?? usable[0];
}

/** Vendor slug of a direct provider's ids in the market list. */
const DIRECT_VENDOR: Readonly<Record<string, string>> = { openai: "openai" };

/** The lookup over the market index (OpenRouter ids exactly, a direct provider's ids by match). */
export function marketReasoningEfforts(index: () => MarketIndex | undefined): ReasoningEfforts {
  return (target) => {
    const market = index();
    if (market === undefined) return undefined;
    const found = target.provider.id === "openrouter"
      ? market.byId(target.model) ?? market.match(target.model)
      : market.match(target.model, DIRECT_VENDOR[target.provider.id]);
    return found?.reasoningEfforts;
  };
}
