/**
 * Which API a local provider speaks (spec 2026-12-11, Task 3). Ollama gets its native calls (`/api/tags`,
 * `/api/show`, `/api/chat`); a custom local server the user connected (LM Studio, llama-server, any
 * OpenAI-compatible loopback URL) is spoken to as OpenAI-compatible (`/v1/models`, `/v1/chat/completions`).
 * Both stay kind "local" (runtime.ts), so privacy treats them alike: nothing leaves the machine.
 */
import { z } from "zod";
import type { Provider } from "../catalog/schema.js";
import type { TargetContext } from "../gateway/targets.js";
import type { FetchLike } from "../gateway/upstream.js";
import { hasNoControl } from "../lib/sanitize.js";
import { isOllamaBaseUrl } from "./ollama.js";

export type LocalApi = "ollama" | "openai";

/** How long a custom server's model list may take (the same bound as the Ollama listing). */
const OPENAI_LIST_TIMEOUT_MS = 1_500;
/** At most this many models of one custom server are listed (as LOCAL_LIST_MAX for Ollama). */
const OPENAI_LIST_MAX = 40;

const modelListSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1).max(300).refine(hasNoControl, "control characters in model id") }).passthrough()),
}).passthrough();

/**
 * "openai" for a provider the user connected (config.customProviders) whose URL is not Ollama's port;
 * "ollama" for every other local provider: the bundled `ollama`, and a catalog's own local entry whatever
 * its port (the test catalogs' mock runs on a random one).
 */
export function localApi(provider: Pick<Provider, "id" | "baseUrl">, ctx: Pick<TargetContext, "config">): LocalApi {
  const custom = ctx.config.customProviders.some((item) => item.id === provider.id);
  return custom && !isOllamaBaseUrl(provider.baseUrl) ? "openai" : "ollama";
}

/**
 * The enabled Ollama-API provider (the shipped `ollama`, or a custom one on an Ollama URL): the first local
 * provider that speaks Ollama's API, is not disabled, and is not served by another user of this computer
 * (SC-24). The gateway's probe, the local listing and both clients' local choice read this one rule.
 */
export function enabledOllamaProvider(ctx: Pick<TargetContext, "catalog" | "config" | "otherUserLocal">): Provider | undefined {
  return ctx.catalog.providers.find((provider) => provider.kind === "local" && localApi(provider, ctx) === "ollama"
    && !ctx.config.disabledProviders.includes(provider.id) && ctx.otherUserLocal?.has(provider.id) !== true);
}

/** The Ollama model a `provider/model` ref names when its provider is a local Ollama-API one; else undefined. */
export function ollamaModelOf(ref: string, ctx: Pick<TargetContext, "catalog" | "config">): string | undefined {
  const provider = ctx.catalog.providers.find((item) => item.kind === "local" && ref.startsWith(`${item.id}/`));
  if (provider === undefined || localApi(provider, ctx) !== "ollama") return undefined;
  const model = ref.slice(provider.id.length + 1);
  return model.length > 0 ? model : undefined;
}

export interface OpenAiLocalListOptions {
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}

/**
 * The model ids an OpenAI-compatible local server lists at `${baseUrl}/models` (baseUrl ends in /v1).
 * Never throws: a server that is off, slow or answers something else lists nothing.
 */
export async function listOpenAiLocalModels(baseUrl: string, options: OpenAiLocalListOptions): Promise<readonly string[]> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const signal = AbortSignal.timeout(options.timeoutMs ?? OPENAI_LIST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/u, "")}/models`, { method: "GET", signal, redirect: "error" });
    if (!response.ok) {
      await response.body?.cancel();
      return [];
    }
    const parsed = modelListSchema.safeParse(await response.json());
    if (!parsed.success) return [];
    return [...new Set(parsed.data.data.map((model) => model.id))].slice(0, OPENAI_LIST_MAX);
  } catch {
    return [];
  }
}
