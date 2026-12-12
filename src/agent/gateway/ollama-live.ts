import { z } from "zod";
import type { FetchLike } from "../../gateway/upstream.js";
import { loopbackHost } from "../../lib/loopback.js";
import { sameModel } from "../../providers/ollama.js";
import { readBodyLimited } from "./error-resets.js";
import { isLocalOllamaModel } from "./agent-routes.js";
import type { OllamaModelInfo } from "./ollama-native.js";

const PROBE_TIMEOUT = 1_500;
const MAX_PROBE_BYTES = 2 * 1024 * 1024;
const positiveInteger = z.number().int().positive();
const showSchema = z.object({
  capabilities: z.array(z.string()).default([]),
  model_info: z.record(z.string(), z.unknown()).default({}),
  remote_host: z.string().optional(),
  remote_model: z.string().optional(),
});
const runningSchema = z.object({
  models: z.array(z.object({ name: z.string(), context_length: positiveInteger.optional() })),
});

/** The plain-http loopback origin of a local Ollama base URL (`localhost` read as 127.0.0.1), else undefined. */
export function ollamaLoopbackOrigin(baseUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return undefined;
  }
  const host = loopbackHost(url);
  if (url.protocol !== "http:" || host === undefined) return undefined;
  return `http://${host === "::1" ? "[::1]" : host}${url.port ? `:${url.port}` : ""}`;
}

async function probe(origin: string, route: string, fetchImpl: FetchLike, model?: string): Promise<unknown> {
  try {
    const response = await fetchImpl(`${origin}/api/${route}`, {
      ...(model ? { method: "POST", body: JSON.stringify({ model }), headers: { "content-type": "application/json" } } : {}),
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    return JSON.parse(await readBodyLimited(response, MAX_PROBE_BYTES)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * What Ollama's /api/show says about a model: it runs here (with its capabilities), it is served from a remote
 * host (or is a `:cloud` model, or the URL is not a loopback Ollama), or Ollama did not answer in a usable way.
 */
export type OllamaDescription =
  | { readonly kind: "local"; readonly info: OllamaModelInfo }
  | { readonly kind: "remote" }
  | { readonly kind: "unknown" };

export async function describeOllamaModel(baseUrl: string, model: string, fetchImpl: FetchLike = fetch): Promise<OllamaDescription> {
  const origin = ollamaLoopbackOrigin(baseUrl);
  if (!origin || !isLocalOllamaModel(model)) return { kind: "remote" };
  const { data } = showSchema.safeParse(await probe(origin, "show", fetchImpl, model));
  if (!data) return { kind: "unknown" };
  if (data.remote_host || data.remote_model) return { kind: "remote" };
  const entry = Object.entries(data.model_info).find(([key]) => key.endsWith(".context_length"));
  const contextLength = positiveInteger.safeParse(entry?.[1]).data;
  return { kind: "local", info: { capabilities: data.capabilities, ...(contextLength ? { contextLength } : {}) } };
}

export async function showOllamaModel(baseUrl: string, model: string, fetchImpl: FetchLike = fetch): Promise<OllamaModelInfo | undefined> {
  const described = await describeOllamaModel(baseUrl, model, fetchImpl);
  return described.kind === "local" ? described.info : undefined;
}

export async function ollamaRunningWindow(baseUrl: string, model: string, fetchImpl: FetchLike = fetch): Promise<number | undefined> {
  const origin = ollamaLoopbackOrigin(baseUrl);
  if (!origin || !isLocalOllamaModel(model)) return undefined;
  const { data } = runningSchema.safeParse(await probe(origin, "ps", fetchImpl));
  return data?.models.find(({ name }) => sameModel(name, model))?.context_length;
}
