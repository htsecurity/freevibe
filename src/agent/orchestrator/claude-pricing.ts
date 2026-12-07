/**
 * The offline Claude rows of the price table (R5-2). USD per 1M input / output / cache-read tokens, from the
 * claude-api reference (model table cached 2026-11-03, models.md). Any id form works (direct `anthropic/…`,
 * OpenRouter's dotted `anthropic/claude-opus-4.6`, a dated snapshot, a `kilo/` or `requesty/` prefix): the id
 * is read with the gateway's own Claude id parser (anthropic-models.ts). A Claude id this table does not list
 * is priced at the highest price of its family, and an Anthropic id of no known family at the highest of all,
 * so /maxcost and the $5 checkpoint fail safe (they count too much, never too little).
 */
import { parseClaudeId, type ClaudeFamily } from "../../gateway/anthropic-models.js";
import type { ModelCostProfile } from "./pricing.js";

/** Haiku 5.5 bills a prompt above this many tokens at its long-prompt rates. */
const HAIKU_LONG_PROMPT_TOKENS = 100_000;

interface FamilyTraits {
  readonly quality: number;
  readonly speed: number;
}

const TRAITS: Readonly<Record<ClaudeFamily, FamilyTraits>> = {
  fable: { quality: 5, speed: 2 },
  mythos: { quality: 5, speed: 2 },
  opus: { quality: 5, speed: 3 },
  sonnet: { quality: 5, speed: 4 },
  haiku: { quality: 4, speed: 5 },
};

function row(family: ClaudeFamily, inputPer1M: number, outputPer1M: number, cacheReadPer1M: number, extra: Partial<ModelCostProfile> = {}): ModelCostProfile {
  return { inputPer1M, outputPer1M, cacheReadPer1M, isFree: false, supportsEffort: true, ...TRAITS[family], ...extra };
}

/** Listed models by their bare dashed id (claude-<family>-<major>[-<minor>]). */
const CLAUDE_PRICING: Readonly<Record<string, ModelCostProfile>> = {
  "claude-fable-5-2": row("fable", 8, 40, 0.2),
  "claude-mythos-5-2": row("mythos", 8, 40, 0.2),
  "claude-fable-5-1": row("fable", 10, 50, 0.25),
  "claude-mythos-5-1": row("mythos", 10, 50, 0.25),
  // models.md: Fable 5 / Mythos 5 cache reads are $1, not Fable 5.1's $0.25.
  "claude-fable-5": row("fable", 10, 50, 1),
  "claude-mythos-5": row("mythos", 10, 50, 1),
  "claude-opus-5-5": row("opus", 4, 20, 0.2),
  "claude-opus-5": row("opus", 5, 25, 0.5),
  "claude-opus-4-8": row("opus", 5, 25, 0.5),
  "claude-opus-4-7": row("opus", 5, 25, 0.5),
  "claude-opus-4-6": row("opus", 5, 25, 0.5),
  "claude-sonnet-5-5": row("sonnet", 2, 10, 0.1),
  "claude-sonnet-5": row("sonnet", 2, 10, 0.2),
  "claude-sonnet-4-6": row("sonnet", 3, 15, 0.3),
  "claude-haiku-5-5": row("haiku", 0.1, 0.5, 0.01, {
    longPrompt: { abovePromptTokens: HAIKU_LONG_PROMPT_TOKENS, inputPer1M: 0.5, outputPer1M: 2.5, cacheReadPer1M: 0.05 },
  }),
  "claude-haiku-4-5": row("haiku", 1, 5, 0.1),
};

/**
 * An unlisted id of a family: its highest listed price. Opus keeps the $15/$75 of Opus 4/4.1 (and the
 * cache read at 0.1x): the listed Opus rows top out at $5/$25, and lowering the guess would under-count.
 */
const FAMILY_CEILING: Readonly<Record<ClaudeFamily, ModelCostProfile>> = {
  fable: row("fable", 10, 50, 1),
  mythos: row("mythos", 10, 50, 1),
  opus: row("opus", 15, 75, 1.5),
  sonnet: row("sonnet", 3, 15, 0.3),
  haiku: row("haiku", 1, 5, 0.1),
};

/** An Anthropic id of no known family: the most expensive ceiling. */
const ANY_CLAUDE_CEILING: ModelCostProfile = FAMILY_CEILING.opus;

function canonicalId(family: ClaudeFamily, version: number): string {
  const major = Math.floor(version / 100);
  const minor = version % 100;
  return minor === 0 ? `claude-${family}-${major}` : `claude-${family}-${major}-${minor}`;
}

/** True for a ref the Claude table prices: a Claude id anywhere in it, or a direct Anthropic model. */
export function isClaudeRef(lower: string): boolean {
  return lower.includes("claude") || lower.startsWith("anthropic/");
}

/** The price of a Claude ref (lower case): its row, else its family's ceiling, else the overall ceiling. */
export function claudeModelPrice(lower: string): ModelCostProfile {
  const parsed = parseClaudeId(lower);
  if (parsed === undefined) return ANY_CLAUDE_CEILING;
  return CLAUDE_PRICING[canonicalId(parsed.family, parsed.version)] ?? FAMILY_CEILING[parsed.family];
}
