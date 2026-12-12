import { totalmem } from "node:os";
import { isLocalOllamaModel } from "../gateway/agent-routes.js";
import { describeOllamaModel, ollamaLoopbackOrigin, type OllamaDescription } from "../gateway/ollama-live.js";
import type { FetchLike } from "../../gateway/upstream.js";
import type { LocalModel, Provider } from "../../catalog/schema.js";
import { updateConfig } from "../../lib/config.js";
import { loopbackHost, urlPort } from "../../lib/loopback.js";
import { listenerOwner, type OwnerCheck } from "../../lib/loopback-owner.js";
import type { Runtime } from "../../lib/runtime.js";
import { safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { enabledOllamaProvider, listOpenAiLocalModels, localApi, ollamaModelOf } from "../../providers/local-api.js";
import { bytesToGb, listOllamaModels, OLLAMA_ORIGIN, recommendLocalModel, sameModel } from "../../providers/ollama.js";

/**
 * The local model list (web spec §8.3, P25; spec 2026-12-11 Task 3): the one rule every client uses.
 *
 * Ollama (listLocalModels): every installed model at the Ollama-API provider's own URL (default
 * 127.0.0.1:11434), at most 40. A model is listed only when it runs on this computer: never a `:cloud` or
 * `-cloud` model and never one Ollama serves from a remote host. Every other installed model is listed,
 * and one that cannot be used says why (`unusable`): no tools, bigger than this computer's memory, or
 * Ollama did not describe it in time. A listener another user owns lists nothing (SC-24, F9): without an
 * injected check the real listener-owner check runs, once per listing, on that URL's host and port.
 *
 * Custom OpenAI-compatible local servers (listAllLocalModels adds them): their `/v1/models`, never
 * `/api/show`; tool support cannot be read, so their models are selectable with a note (`toolsUnknown`).
 *
 * The whole listing, every `/api/show` included, ends within LOCAL_LIST_TIMEOUT_MS.
 */

export const LOCAL_LIST_TIMEOUT_MS = 1_500;
export const LOCAL_LIST_MAX = 40;

/** Why an installed local model cannot be picked. */
export type LocalUnusable =
  | { readonly kind: "no-tools" }
  | { readonly kind: "too-big"; readonly sizeBytes: number; readonly memoryBytes: number }
  /** Ollama did not describe the model (its /api/show failed or ran out of time). */
  | { readonly kind: "no-info" };

export interface LocalModelRow {
  readonly id: string;
  /** The local provider that serves it (`ollama`, or a custom server's id). */
  readonly provider: string;
  /** `provider/id`: what a pick sets as the session model. */
  readonly ref: string;
  readonly sizeBytes?: number;
  readonly tools: boolean;
  /** A custom OpenAI-compatible server: its tool support cannot be read (selectable, with a note). */
  readonly toolsUnknown?: true;
  readonly fits: boolean;
  readonly eligible: boolean;
  readonly recommended: boolean;
  readonly contextLength?: number;
  /** Set when the model cannot be picked; the reason is shown with localUnusableText. */
  readonly unusable?: LocalUnusable;
}

/**
 * Which local servers are on (not disabled): `none` (no local provider: «En tu ordenador» is left out),
 * `custom` (only custom OpenAI-compatible servers), `ollama` (an Ollama-API provider, ours or another
 * user's). It tells "nothing set up" (hide) from "Ollama is off" or "not yours" (say so).
 */
export type LocalServers = "none" | "custom" | "ollama";

export interface LocalModelsState {
  /** Ollama's state (custom servers do not change it). */
  readonly running: boolean;
  /** SC-24: the Ollama port belongs to another user of this computer (its listener, or the runtime's otherUserLocal). */
  readonly otherUser?: true;
  /** Set by listAllLocalModels (localServersOf); absent from a single provider's listing. */
  readonly servers?: LocalServers;
  /** Ollama's rows, then the custom servers' rows. */
  readonly models: readonly LocalModelRow[];
}

export interface LocalModelsDeps {
  readonly fetchImpl?: FetchLike;
  /** Default: the real listener-owner check (listenerOwner). */
  readonly owner?: OwnerCheck;
  readonly totalMemBytes: number;
  /** The catalog's local models (recommendLocalModel). */
  readonly catalogLocal: readonly LocalModel[];
  /** The bound for the whole listing, `/api/show` calls included. Default LOCAL_LIST_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /** The Ollama-API provider's own URL (with or without /v1). Default OLLAMA_ORIGIN. */
  readonly baseUrl?: string;
  /** That provider's id, for each row's `provider` and `ref`. Default "ollama". */
  readonly providerId?: string;
}

const COPY = {
  noTools: { en: "cannot use tools", es: "no sabe usar herramientas" },
  tooBigMac: { en: "does not fit in memory: {size} GB and your Mac has {memory} GB", es: "no cabe en la memoria: {size} GB y tu Mac tiene {memory} GB" },
  tooBig: { en: "does not fit in memory: {size} GB and your computer has {memory} GB", es: "no cabe en la memoria: {size} GB y tu ordenador tiene {memory} GB" },
  noInfo: { en: "Ollama did not say what this model can do; open /model again", es: "Ollama no dijo qué sabe hacer este modelo; vuelve a abrir /modelo" },
  toolsUnknown: { en: "check that the model can use tools", es: "comprueba que el modelo sabe usar herramientas" },
} as const;

/** GB as bytesToGb (1024³ bytes), one decimal, the language's comma, and no ",0" (24 GB, 39,5 GB). */
const gb = (bytes: number): SafeText => safeNumber(Math.round(bytesToGb(bytes) * 10) / 10, { maximumFractionDigits: 1 });

/** Why a local model cannot be picked, in words; the computer is "your Mac" on macOS. */
export function localUnusableText(reason: LocalUnusable, platform: NodeJS.Platform = process.platform): SafeText {
  switch (reason.kind) {
    case "no-tools": return ui(COPY.noTools);
    case "no-info": return ui(COPY.noInfo);
    case "too-big": {
      const values = { size: gb(reason.sizeBytes), memory: gb(reason.memoryBytes) };
      return platform === "darwin" ? uiFormat(COPY.tooBigMac, values) : uiFormat(COPY.tooBig, values);
    }
  }
}

/** The note a custom server's model carries: freevibe cannot tell whether it can use tools. */
export function localToolsUnknownText(): SafeText {
  return ui(COPY.toolsUnknown);
}

interface Deadline {
  readonly fetchImpl: FetchLike;
  readonly end: () => void;
}

/**
 * One deadline for a whole listing: every request through `fetchImpl` is aborted when it passes, and also
 * raced against it, so a server (or a fake) that ignores the abort cannot hold the listing up.
 */
function withDeadline(inner: FetchLike | undefined, timeoutMs: number): Deadline {
  const send: FetchLike = inner ?? ((input, init) => fetch(input, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("the local model listing ran out of time")), timeoutMs);
  const expired = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  expired.catch(() => undefined);
  return {
    fetchImpl: (input, init) => {
      const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
      return Promise.race([send(input, { ...init, signal }), expired]);
    },
    end: () => clearTimeout(timer),
  };
}

function unusableOf(sizeBytes: number | undefined, totalMemBytes: number, described: OllamaDescription): LocalUnusable | undefined {
  if (sizeBytes !== undefined && sizeBytes > totalMemBytes) return { kind: "too-big", sizeBytes, memoryBytes: totalMemBytes };
  if (described.kind !== "local") return { kind: "no-info" };
  return described.info.capabilities.includes("tools") ? undefined : { kind: "no-tools" };
}

/** Every installed Ollama model at the Ollama-API provider's URL, each with whether it can be picked. */
export async function listLocalModels(deps: LocalModelsDeps): Promise<LocalModelsState> {
  const origin = ollamaLoopbackOrigin(deps.baseUrl ?? OLLAMA_ORIGIN);
  const host = origin === undefined ? undefined : loopbackHost(origin);
  if (origin === undefined || host === undefined) return { running: false, models: [] };
  // SC-24: asked before anything is sent to the port; the verdict is handed on, so it is asked once.
  const verdict = await (deps.owner ?? listenerOwner)(host, urlPort(new URL(origin)));
  if (verdict === "other") return { running: false, otherUser: true, models: [] };
  const timeoutMs = deps.timeoutMs ?? LOCAL_LIST_TIMEOUT_MS;
  const deadline = withDeadline(deps.fetchImpl, timeoutMs);
  try {
    const status = await listOllamaModels({ origin, timeoutMs, fetchImpl: deadline.fetchImpl, owner: async () => verdict });
    if (!status.running) return { running: false, models: [] };
    const providerId = deps.providerId ?? "ollama";
    // The catalog id is the Ollama tag (qwen3.5:9b); its name is a display label (Qwen3.5 9B).
    const recommended = recommendLocalModel(deps.catalogLocal, deps.totalMemBytes)?.id;
    const candidates = status.models.filter((model) => isLocalOllamaModel(model.name)).slice(0, LOCAL_LIST_MAX);
    const described = await Promise.all(candidates.map(async (model) => ({ model, described: await describeOllamaModel(`${origin}/v1`, model.name, deadline.fetchImpl) })));
    const models = described.flatMap(({ model, described: about }): LocalModelRow[] => {
      // Served from a remote host: not a model of this computer, so not listed as local.
      if (about.kind === "remote") return [];
      const unusable = unusableOf(model.sizeBytes, deps.totalMemBytes, about);
      const info = about.kind === "local" ? about.info : undefined;
      return [{
        id: model.name, provider: providerId, ref: `${providerId}/${model.name}`,
        tools: info?.capabilities.includes("tools") === true,
        fits: model.sizeBytes === undefined || model.sizeBytes <= deps.totalMemBytes,
        eligible: unusable === undefined,
        recommended: recommended !== undefined && sameModel(model.name, recommended),
        ...(model.sizeBytes !== undefined ? { sizeBytes: model.sizeBytes } : {}),
        ...(info?.contextLength !== undefined ? { contextLength: info.contextLength } : {}),
        ...(unusable !== undefined ? { unusable } : {}),
      }];
    });
    return { running: true, models };
  } finally {
    deadline.end();
  }
}

export interface AllLocalModelsDeps {
  readonly fetchImpl?: FetchLike;
  readonly owner?: OwnerCheck;
  readonly totalMemBytes: number;
  readonly timeoutMs?: number;
}

type LocalRuntime = Pick<Runtime, "catalog" | "config" | "otherUserLocal">;

function customRow(provider: Provider, id: string): LocalModelRow {
  return { id, provider: provider.id, ref: `${provider.id}/${id}`, tools: false, toolsUnknown: true, fits: true, eligible: true, recommended: false };
}

/**
 * Which local servers are on (LocalServers), and whether every Ollama-API one is served by another user
 * of this computer (SC-24: the listing skips it, so it is "not ours", not "off"). Both clients read this.
 */
export function localServersOf(runtime: LocalRuntime): { readonly servers: LocalServers; readonly otherUser?: true } {
  const enabled = runtime.catalog.providers.filter((provider) => provider.kind === "local" && !runtime.config.disabledProviders.includes(provider.id));
  const ollama = enabled.filter((provider) => localApi(provider, runtime) === "ollama");
  const servers: LocalServers = ollama.length > 0 ? "ollama" : enabled.length > 0 ? "custom" : "none";
  const otherUser = ollama.length > 0 && ollama.every((provider) => runtime.otherUserLocal?.has(provider.id) === true);
  return { servers, ...(otherUser ? { otherUser: true as const } : {}) };
}

/**
 * The TUI's and the web's local list: the enabled Ollama-API provider's models (listLocalModels, whether
 * or not a local model is configured) and every enabled custom OpenAI-compatible local server's models,
 * all within one LOCAL_LIST_TIMEOUT_MS. A provider that is disabled or that another user serves is skipped;
 * `servers` and `otherUser` (localServersOf) say why there may be no Ollama rows.
 */
export async function listAllLocalModels(runtime: LocalRuntime, deps: AllLocalModelsDeps): Promise<LocalModelsState> {
  const on = localServersOf(runtime);
  const ollama = enabledOllamaProvider(runtime);
  const custom = runtime.catalog.providers.filter((provider) => provider.kind === "local" && localApi(provider, runtime) === "openai"
    && !runtime.config.disabledProviders.includes(provider.id) && runtime.otherUserLocal?.has(provider.id) !== true);
  const timeoutMs = deps.timeoutMs ?? LOCAL_LIST_TIMEOUT_MS;
  const deadline = withDeadline(deps.fetchImpl, timeoutMs);
  try {
    const [listed, customRows] = await Promise.all([
      ollama === undefined
        ? Promise.resolve<LocalModelsState>({ running: false, models: [] })
        : listLocalModels({
            fetchImpl: deadline.fetchImpl, totalMemBytes: deps.totalMemBytes, catalogLocal: runtime.catalog.localModels, timeoutMs,
            baseUrl: ollama.baseUrl, providerId: ollama.id, ...(deps.owner !== undefined ? { owner: deps.owner } : {}),
          }),
      Promise.all(custom.map(async (provider) => (await listOpenAiLocalModels(provider.baseUrl, { fetchImpl: deadline.fetchImpl, timeoutMs })).map((id) => customRow(provider, id)))),
    ]);
    return { ...listed, ...on, models: [...listed.models, ...customRows.flat()] };
  } finally {
    deadline.end();
  }
}

/**
 * The local model a failure or quota card offers from the gateway's probe alone: config.localModel under the
 * enabled Ollama-API provider, as a concrete ref, when the probe (`localInfo`) says it can use tools. The TUI
 * falls back to it when its listing has no row for the model; the web session, which lists nothing itself, uses it only.
 */
export function probedLocalChoice(runtime: LocalRuntime, localInfo: { readonly capabilities: readonly string[] } | undefined): string | undefined {
  const configured = runtime.config.localModel;
  if (configured === undefined || !isLocalOllamaModel(configured) || localInfo?.capabilities.includes("tools") !== true) return undefined;
  const provider = enabledOllamaProvider(runtime);
  return provider === undefined ? undefined : `${provider.id}/${configured}`;
}

export interface LocalPickDeps {
  readonly fetchImpl?: FetchLike;
  readonly owner?: OwnerCheck;
  /** Default: this computer's memory (os.totalmem). */
  readonly totalMemBytes?: number;
  /** The bound for the check (`/api/tags` and the pick's `/api/show`). Default LOCAL_LIST_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /** Default: updateConfig({ localModel }). */
  readonly save?: (model: string) => Promise<unknown>;
}

/**
 * Whether one picked Ollama model may become config.localModel. Only that model is asked about: one
 * `/api/tags` (it must be installed, so a typo is refused) and one `/api/show`, within one deadline. A
 * remote-served, no-tools or too-big model is refused; one whose `/api/show` did not answer in time is
 * accepted (the gateway's own probe decides at the turn). Another user's listener, or an Ollama whose
 * model list does not answer, refuses (an installed model cannot be told from a typo).
 */
async function canRememberLocal(model: string, baseUrl: string, deps: LocalPickDeps): Promise<boolean> {
  const origin = ollamaLoopbackOrigin(baseUrl);
  const host = origin === undefined ? undefined : loopbackHost(origin);
  if (origin === undefined || host === undefined) return false;
  // SC-24: asked before anything is sent to the port.
  const verdict = await (deps.owner ?? listenerOwner)(host, urlPort(new URL(origin)));
  if (verdict === "other") return false;
  const timeoutMs = deps.timeoutMs ?? LOCAL_LIST_TIMEOUT_MS;
  const deadline = withDeadline(deps.fetchImpl, timeoutMs);
  try {
    const status = await listOllamaModels({ origin, timeoutMs, fetchImpl: deadline.fetchImpl, owner: async () => verdict });
    const installed = status.running ? status.models.find((item) => sameModel(item.name, model)) : undefined;
    if (installed === undefined) return false;
    const about = await describeOllamaModel(`${origin}/v1`, installed.name, deadline.fetchImpl);
    if (about.kind === "remote") return false;
    const unusable = unusableOf(installed.sizeBytes, deps.totalMemBytes ?? totalmem(), about);
    return unusable === undefined || unusable.kind === "no-info";
  } finally {
    deadline.end();
  }
}

/**
 * A pick of a local Ollama-API model becomes config.localModel (spec Goal 4, "picking a local model sets
 * it") unless the check refuses it (canRememberLocal): a typo or an unusable model never replaces a working
 * config.localModel (freevibe/local, agent-local and Privado read it). A custom server's model never does.
 * True when the config changed (the gateway must restart).
 */
export async function rememberLocalPick(ref: string, runtime: LocalRuntime, deps: LocalPickDeps = {}): Promise<boolean> {
  const model = ollamaModelOf(ref, runtime);
  const provider = runtime.catalog.providers.find((item) => item.kind === "local" && ref.startsWith(`${item.id}/`));
  if (model === undefined || provider === undefined || !isLocalOllamaModel(model)) return false;
  if (runtime.config.disabledProviders.includes(provider.id) || runtime.otherUserLocal?.has(provider.id) === true) return false;
  const current = runtime.config.localModel;
  if (current !== undefined && sameModel(current, model)) return false;
  if (!(await canRememberLocal(model, provider.baseUrl, deps))) return false;
  await (deps.save ?? ((name: string) => updateConfig({ localModel: name })))(model);
  return true;
}
