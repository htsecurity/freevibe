import { isLocalOllamaModel } from "../gateway/agent-routes.js";
import { showOllamaModel } from "../gateway/ollama-live.js";
import type { FetchLike } from "../../gateway/upstream.js";
import type { LocalModel } from "../../catalog/schema.js";
import { listenerOwner, type OwnerCheck } from "../../lib/loopback-owner.js";
import { listOllamaModels, OLLAMA_ORIGIN, recommendLocalModel, sameModel } from "../../providers/ollama.js";

/**
 * The local model list (web spec §8.3, P25): the one rule both clients use. Ollama on 127.0.0.1:11434 only,
 * 1.5 s, at most 40 models. A model is listed only when it runs on this computer: never a `:cloud` or
 * `-cloud` model and never one Ollama serves from a remote host (showOllamaModel refuses both). It is
 * eligible ("Usar este") when it has tools and fits in memory. A listener another user owns lists
 * nothing (SC-24, F9): without an injected check the real listener-owner check runs, once per listing.
 */

export const LOCAL_LIST_TIMEOUT_MS = 1_500;
export const LOCAL_LIST_MAX = 40;

export interface LocalModelRow {
  readonly id: string;
  readonly sizeBytes?: number;
  readonly tools: boolean;
  readonly fits: boolean;
  readonly eligible: boolean;
  readonly recommended: boolean;
  readonly contextLength?: number;
}

export interface LocalModelsState {
  readonly running: boolean;
  /** SC-24: the Ollama port belongs to another user of this computer. */
  readonly otherUser?: true;
  readonly models: readonly LocalModelRow[];
}

export interface LocalModelsDeps {
  readonly fetchImpl?: FetchLike;
  /** Default: the real listener-owner check (listenerOwner). */
  readonly owner?: OwnerCheck;
  readonly totalMemBytes: number;
  /** The catalog's local models (recommendLocalModel). */
  readonly catalogLocal: readonly LocalModel[];
}

export async function listLocalModels(deps: LocalModelsDeps): Promise<LocalModelsState> {
  // SC-24: asked before anything is sent to the port; the verdict is handed on, so it is asked once.
  const verdict = await (deps.owner ?? listenerOwner)("127.0.0.1", 11_434);
  if (verdict === "other") return { running: false, otherUser: true, models: [] };
  const status = await listOllamaModels({ timeoutMs: LOCAL_LIST_TIMEOUT_MS, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), owner: async () => verdict });
  if (!status.running) return { running: false, models: [] };
  // The catalog id is the Ollama tag (qwen3.5:9b); its name is a display label (Qwen3.5 9B).
  const recommended = recommendLocalModel(deps.catalogLocal, deps.totalMemBytes)?.id;
  const candidates = status.models.filter((model) => isLocalOllamaModel(model.name)).slice(0, LOCAL_LIST_MAX);
  const shown = await Promise.all(candidates.map(async (model) => ({ model, info: await showOllamaModel(`${OLLAMA_ORIGIN}/v1`, model.name, deps.fetchImpl) })));
  const models = shown.flatMap(({ model, info }): LocalModelRow[] => {
    // Undefined: a remote-served model, or one Ollama would not describe; neither is listed as local.
    if (info === undefined) return [];
    const tools = info.capabilities.includes("tools");
    const fits = (model.sizeBytes ?? Number.POSITIVE_INFINITY) <= deps.totalMemBytes;
    return [{
      id: model.name, tools, fits, eligible: tools && fits, recommended: recommended !== undefined && sameModel(model.name, recommended),
      ...(model.sizeBytes !== undefined ? { sizeBytes: model.sizeBytes } : {}),
      ...(info.contextLength !== undefined ? { contextLength: info.contextLength } : {}),
    }];
  });
  return { running: true, models };
}
