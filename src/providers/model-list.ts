import { z } from "zod";
import { hasNoControl } from "../lib/sanitize.js";

/** One entry of an OpenAI-style model list. Unknown fields are kept but never trusted. */
const priceSchema = z.union([z.string(), z.number()]);

export const modelEntrySchema = z
  .object({
    id: z.string().min(1).max(300).refine(hasNoControl, "control characters in model id"),
    name: z.string().max(300).optional(),
    context_length: z.number().int().positive().optional(),
    supported_parameters: z.array(z.string()).optional(),
    pricing: z
      .object({ prompt: priceSchema.optional(), completion: priceSchema.optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
export type ModelEntry = z.infer<typeof modelEntrySchema>;

const openAiListSchema = z.object({ data: z.array(z.unknown()) }).passthrough();
/** Cloudflare's model search: `{ result: [{ name: "@cf/...", ... }] }`. */
const cloudflareListSchema = z.object({ result: z.array(z.unknown()) }).passthrough();
const namedEntrySchema = z.object({ name: z.string().min(1) }).passthrough();

/** Cloudflare entries carry the model id in `name`; give them an `id` so one entry schema fits all. */
function withIdFromName(item: unknown): unknown {
  const named = namedEntrySchema.safeParse(item);
  if (!named.success || "id" in named.data) return item;
  return { ...named.data, id: named.data.name };
}

function listItems(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) return body;
  const openAi = openAiListSchema.safeParse(body);
  if (openAi.success) return openAi.data.data;
  const cloudflare = cloudflareListSchema.safeParse(body);
  return cloudflare.success ? cloudflare.data.result.map(withIdFromName) : undefined;
}

/**
 * Parses `{ data: [{ id, ... }] }`, a bare array, or Cloudflare's `{ result: [{ name }] }`.
 * Entries that do not look like a model are skipped one by one. Returns undefined when the
 * body is not a list at all.
 */
export function parseModelList(body: unknown): ModelEntry[] | undefined {
  const items = listItems(body);
  if (!items) return undefined;
  const entries: ModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const entry = modelEntrySchema.safeParse(item);
    if (!entry.success || seen.has(entry.data.id)) continue;
    seen.add(entry.data.id);
    entries.push(entry.data);
  }
  return entries;
}
