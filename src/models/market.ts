import { z } from "zod";

/**
 * The public model market: OpenRouter's `/api/v1/models` list, which carries, per model, its
 * release date, prices, tool and reasoning support, deprecation date and benchmark scores
 * (Artificial Analysis indexes and Design Arena Elo ratings). Every ranking decision in freevibe
 * reads these fields instead of a list of model names, so a model released yesterday is ranked
 * the day it appears and a superseded one sinks without anyone editing the code.
 */

/** USD per 1M tokens. */
export interface MarketPrice {
  readonly inputPer1M: number;
  readonly outputPer1M: number;
  readonly cacheReadPer1M?: number;
}

export interface MarketModel {
  /** The id as listed, e.g. `z-ai/glm-5.4` or `nvidia/nemotron-3-ultra-550b-a55b:free`. */
  readonly id: string;
  /** The id without a leading `~` and without a `:variant` suffix. */
  readonly baseId: string;
  /** `free`, `tee`, `batch`, `extended`, … when the id has a `:variant` suffix. */
  readonly variant?: string;
  readonly vendor: string;
  readonly name: string;
  readonly createdMs?: number;
  readonly expiresMs?: number;
  readonly contextLength?: number;
  /** Undefined when the list publishes no price or a variable one (routers such as `openrouter/auto`). */
  readonly price?: MarketPrice;
  readonly tools: boolean;
  readonly reasoningEfforts: readonly string[];
  readonly textOutput: boolean;
  /** Its parameters are tool parameters only (toolsOnlyParams): it returns tool calls, never text (ScaleDown Toolcall). */
  readonly toolsOnly?: true;
  /** `~vendor/x-latest` style pointer to another model. */
  readonly isAlias: boolean;
  /** Artificial Analysis intelligence index (0..~70 today). */
  readonly intelligence?: number;
  /** Artificial Analysis engineering index. */
  readonly engineering?: number;
  /** Design Arena Elo by `arena:category`, e.g. `models:codecategories`, `agents:fullstack`. */
  readonly arena: Readonly<Record<string, number>>;
  /** 1-based position in OpenRouter's programming usage ranking, when listed there. */
  readonly programmingRank?: number;
}

const numberish = z.union([z.number(), z.string()]);

const richEntrySchema = z
  .object({
    id: z.string().min(1).max(300),
    name: z.string().max(300).optional(),
    created: z.number().int().nonnegative().optional(),
    context_length: z.number().int().positive().nullable().optional(),
    pricing: z
      .object({ prompt: numberish.optional(), completion: numberish.optional(), input_cache_read: numberish.optional() })
      .passthrough()
      .optional(),
    supported_parameters: z.array(z.string()).nullable().optional(),
    reasoning: z
      .object({ supported_efforts: z.array(z.string()).nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    expiration_date: z.string().nullable().optional(),
    architecture: z
      .object({ output_modalities: z.array(z.string()).nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    benchmarks: z
      .object({
        artificial_analysis: z
          .object({
            intelligence_index: z.number().nullable().optional(),
            engineering_index: z.number().nullable().optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
        design_arena: z
          .array(z.object({ arena: z.string(), category: z.string(), elo: z.number().nullable().optional() }).passthrough())
          .nullable()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const VARIANT_RE = /:([a-z0-9-]+)$/i;

/** Splits `~vendor/model:variant` into its parts. */
export function splitMarketId(id: string): { readonly baseId: string; readonly variant?: string; readonly vendor: string; readonly isAlias: boolean } {
  const isAlias = id.startsWith("~");
  const noTilde = isAlias ? id.slice(1) : id;
  const match = VARIANT_RE.exec(noTilde);
  const baseId = match ? noTilde.slice(0, match.index) : noTilde;
  const vendor = baseId.includes("/") ? (baseId.split("/")[0] ?? "") : "";
  return { baseId, ...(match?.[1] ? { variant: match[1].toLowerCase() } : {}), vendor, isAlias };
}

/** OpenRouter publishes USD per token as strings; anything negative means "variable" (routers). */
function perMillion(raw: string | number | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Number((n * 1_000_000).toFixed(6));
}

function parsePrice(pricing: z.infer<typeof richEntrySchema>["pricing"]): MarketPrice | undefined {
  if (!pricing) return undefined;
  const input = perMillion(pricing.prompt);
  const output = perMillion(pricing.completion);
  if (input === undefined || output === undefined) return undefined;
  const cache = perMillion(pricing.input_cache_read);
  return { inputPer1M: input, outputPer1M: output, ...(cache !== undefined ? { cacheReadPer1M: cache } : {}) };
}

function parseDateMs(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

function arenaOf(entries: readonly { arena: string; category: string; elo?: number | null }[] | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of entries ?? []) {
    if (typeof entry.elo !== "number" || !Number.isFinite(entry.elo)) continue;
    out[`${entry.arena}:${entry.category}`.toLowerCase()] = entry.elo;
  }
  return out;
}

const TOOL_PARAMS: ReadonlySet<string> = new Set(["tools", "tool_choice"]);

/**
 * A listing whose parameters are tool parameters only, `tool_choice` among them: a constrained-decoding
 * model that returns tool calls and never text (ScaleDown Toolcall lists exactly ["tool_choice", "tools"]).
 * A bare ["tools"] is not enough: that is the shorthand synthetic entries use for "can use tools".
 */
export function toolsOnlyParams(params: readonly string[] | undefined): boolean {
  return params !== undefined && params.includes("tool_choice") && params.every((param) => TOOL_PARAMS.has(param));
}

/** Parses one list entry; returns undefined for anything that is not a usable model record. */
export function parseMarketEntry(raw: unknown, programmingRank?: ReadonlyMap<string, number>): MarketModel | undefined {
  const parsed = richEntrySchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const e = parsed.data;
  const parts = splitMarketId(e.id);
  const aa = e.benchmarks?.artificial_analysis;
  const price = parsePrice(e.pricing);
  const outputs = e.architecture?.output_modalities;
  const rank = programmingRank?.get(e.id) ?? programmingRank?.get(parts.baseId);
  const expiresMs = parseDateMs(e.expiration_date);
  return {
    id: e.id,
    baseId: parts.baseId,
    ...(parts.variant ? { variant: parts.variant } : {}),
    vendor: parts.vendor,
    name: (e.name ?? e.id).replace(/^[^:]{1,40}:\s+/, "").trim() || e.id,
    ...(e.created ? { createdMs: e.created * 1000 } : {}),
    ...(expiresMs !== undefined ? { expiresMs } : {}),
    ...(e.context_length ? { contextLength: e.context_length } : {}),
    ...(price ? { price } : {}),
    tools: (e.supported_parameters ?? []).includes("tools"),
    reasoningEfforts: e.reasoning?.supported_efforts ?? [],
    textOutput: !outputs || outputs.length === 0 || outputs.includes("text"),
    ...(toolsOnlyParams(e.supported_parameters ?? undefined) ? { toolsOnly: true as const } : {}),
    isAlias: parts.isAlias,
    ...(typeof aa?.intelligence_index === "number" ? { intelligence: aa.intelligence_index } : {}),
    ...(typeof aa?.engineering_index === "number" ? { engineering: aa.engineering_index } : {}),
    arena: arenaOf(e.benchmarks?.design_arena),
    ...(rank !== undefined ? { programmingRank: rank } : {}),
  };
}

/** Reads the ids of `?category=programming` in order (most used first). */
export function parseProgrammingRanking(body: unknown): ReadonlyMap<string, number> {
  const ranks = new Map<string, number>();
  const list = z.object({ data: z.array(z.object({ id: z.string() }).passthrough()) }).passthrough().safeParse(body);
  if (!list.success) return ranks;
  list.data.data.forEach((item, index) => {
    if (!ranks.has(item.id)) ranks.set(item.id, index + 1);
  });
  return ranks;
}

/** Collapses everything but letters and digits, so `claude-sonnet-5-5` and `claude-sonnet-5.5` meet. */
export function looseKey(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** The last path segment without dates, `-latest`, `-instruct`, `-preview` or `:variant`. */
export function modelStem(id: string): string {
  const { baseId } = splitMarketId(id.trim());
  const last = baseId.split("/").at(-1) ?? baseId;
  return looseKey(
    last
      .replace(/-(?:20\d{2}-?\d{2}-?\d{2}|\d{4}|\d{6,8})$/u, "")
      .replace(/-(?:latest|instruct|it|preview|exp)$/u, ""),
  );
}

export interface MarketIndex {
  readonly models: readonly MarketModel[];
  readonly fetchedAt: number;
  readonly source: "live" | "cache" | "keyed-list";
  /** The OpenRouter `/models` body the index was built from (`{ data: [...] }`), for callers that need its raw entries. */
  readonly listBody?: unknown;
  byId(id: string): MarketModel | undefined;
  /** Finds the market record of a provider model id (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, …). */
  match(providerModelId: string, vendorHint?: string): MarketModel | undefined;
}

/** Builds the lookup index; concrete ids beat `~aliases`, base ids beat `:variants`. */
export function buildMarketIndex(models: readonly MarketModel[], fetchedAt: number, source: MarketIndex["source"], listBody?: unknown): MarketIndex {
  const byIdMap = new Map<string, MarketModel>();
  const byLoose = new Map<string, MarketModel>();
  const byStem = new Map<string, MarketModel[]>();
  const rankOf = (m: MarketModel): number => (m.isAlias ? 2 : 0) + (m.variant ? 1 : 0);
  for (const m of models) {
    byIdMap.set(m.id, m);
    const loose = looseKey(m.baseId);
    const prev = byLoose.get(loose);
    if (!prev || rankOf(m) < rankOf(prev)) byLoose.set(loose, m);
    const stem = modelStem(m.id);
    if (stem) byStem.set(stem, [...(byStem.get(stem) ?? []), m]);
  }
  return {
    models,
    fetchedAt,
    source,
    ...(listBody !== undefined ? { listBody } : {}),
    byId: (id) => byIdMap.get(id),
    match(providerModelId, vendorHint) {
      const exact = byIdMap.get(providerModelId);
      if (exact) return exact;
      const { baseId } = splitMarketId(providerModelId.replace(/^models\//, "").replace(/^@cf\//, ""));
      const loose = byLoose.get(looseKey(baseId));
      if (loose) return loose;
      const candidates = byStem.get(modelStem(baseId)) ?? [];
      const usable = candidates.filter((c) => !c.isAlias).sort((a, b) => rankOf(a) - rankOf(b));
      if (usable.length === 0) return undefined;
      const hinted = vendorHint ? usable.find((c) => c.vendor === vendorHint) : undefined;
      return hinted ?? (usable.length === 1 || new Set(usable.map((c) => c.vendor)).size === 1 ? usable[0] : undefined);
    },
  };
}

/** Parses a whole `{ data: [...] }` list. */
export function parseMarketList(body: unknown, programmingRank?: ReadonlyMap<string, number>): MarketModel[] {
  const list = z.object({ data: z.array(z.unknown()) }).passthrough().safeParse(body);
  if (!list.success) return [];
  const out: MarketModel[] = [];
  for (const raw of list.data.data) {
    const model = parseMarketEntry(raw, programmingRank);
    if (model) out.push(model);
  }
  return out;
}
