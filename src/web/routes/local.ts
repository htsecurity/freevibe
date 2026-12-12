/**
 * IA local (web spec §8.3, P25; spec 2026-12-11 Goal 4): `GET /models/local` lists every local model the
 * TUI lists (local-models.ts listAllLocalModels: the Ollama models that run on this computer, each unusable
 * one with its reason, never a `:cloud` or remote-served model, another user's listener lists nothing; then
 * every custom OpenAI-compatible local server's models). `PUT /models/local` saves an eligible Ollama model
 * as `config.localModel` under the config lock (a custom server's model never: it is not an Ollama model),
 * restarts every live project's gateway (D21: now when idle, after the running turn otherwise) and, for the
 * named project, switches to it: with the model team off the concrete model, pinned to the project (= /local);
 * with it on the agent-local route. It also lists the catalog models to download ("Descargar",
 * local-setup.ts). Context and "Pensar más" are S8's PUT /settings.
 */
import { totalmem } from "node:os";
import { z } from "zod";
import { AGENT_LOCAL_ROUTE } from "../../agent/gateway/agent-routes.js";
import { teamOn } from "../../agent/orchestrator/model-team.js";
import { listAllLocalModels, listLocalModels, type LocalModelRow, type LocalServers } from "../../agent/service/local-models.js";
import { readAppState } from "../../app/app-state.js";
import { loadConfig, updateConfig } from "../../lib/config.js";
import { loadRuntime, type Runtime } from "../../lib/runtime.js";
import { enabledOllamaProvider } from "../../providers/local-api.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { WireLocalized } from "../protocol.js";
import { pidSchema } from "../schemas.js";
import type { ClientRef } from "../../agent/service/prompt-broker.js";
import type { LiveProject } from "../live-project.js";
import type { PullState } from "../local-pull.js";
import { downloadsFor, localCatalog, type LocalDownloadRow } from "./local-setup.js";
import { viaHub, webClient } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  switchFailed: {
    es: "No se pudo cambiar el modelo de este proyecto. Vuelve a elegirlo.",
    en: "Could not switch this project’s model. Select it again.",
  },
  notEligible: {
    es: "Ese modelo no está instalado en tu ordenador, no usa herramientas o no cabe en tu memoria.",
    en: "That model is not installed on your computer, has no tool support or does not fit in your memory.",
  },
} as const satisfies Record<string, WireLocalized>;

const localModelBodySchema = z.object({ model: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u), pid: pidSchema.optional() }).strict();
const localQuerySchema = z.object({}).strict();

export interface LocalStateWire {
  readonly running: boolean;
  readonly otherUser?: true;
  /** Which local servers are on (localServersOf): `none` leaves «En tu ordenador» out of the picker. */
  readonly servers?: LocalServers;
  readonly models: readonly LocalModelRow[];
  readonly current?: string;
  readonly numCtx?: number;
  readonly thinking: boolean;
  /** The context window the running local model uses now, when a project knows it. */
  readonly window?: number;
  /** "Descargar" (local-setup.ts): catalog models not installed yet, and the running or last pull. */
  readonly downloads: readonly LocalDownloadRow[];
  readonly pull?: PullState;
}

/** The named project's runtime, else a live one's (it may hold an updated catalog), else the one on disk. */
async function runtimeFor(context: RouteContext, project?: LiveProject): Promise<Runtime> {
  const live = project ?? context.services.hub.liveProjects()[0];
  if (live !== undefined) return live.gateway.runtime();
  const owner = context.services.localModels.owner;
  return loadRuntime(owner !== undefined ? { owner } : {});
}

/** Every local model the TUI lists: Ollama's, each with its reason when unusable, then the custom servers'. */
async function listAll(context: RouteContext) {
  return listAllLocalModels(await runtimeFor(context), { ...context.services.localModels, totalMemBytes: totalmem() });
}

/** The Ollama models alone: what PUT may save as config.localModel (a custom server's model never is). */
async function listOllama(context: RouteContext, runtime: Runtime) {
  const provider = enabledOllamaProvider(runtime);
  return listLocalModels({
    ...context.services.localModels, totalMemBytes: totalmem(), catalogLocal: await localCatalog(context),
    ...(provider !== undefined ? { baseUrl: provider.baseUrl, providerId: provider.id } : {}),
  });
}

async function state(context: RouteContext): Promise<void> {
  requireValid(localQuerySchema, Object.fromEntries(context.url.searchParams));
  const [listed, config, app] = await Promise.all([listAll(context), loadConfig(), readAppState()]);
  const window = context.services.hub.liveProjects().map((project) => project.gateway.localWindow()).find((value) => value !== undefined);
  const offered = await downloadsFor(context, listed.running && listed.otherUser !== true, listed.models.map((model) => model.id));
  sendOk<LocalStateWire>(context.res, {
    ...listed,
    ...offered,
    ...(config.localModel !== undefined ? { current: config.localModel } : {}),
    ...(app.localNumCtx !== undefined ? { numCtx: app.localNumCtx } : {}),
    thinking: app.thinking,
    ...(window !== undefined ? { window } : {}),
  });
}

async function use(context: RouteContext): Promise<void> {
  const body = requireValid(localModelBodySchema, context.body);
  const hub = context.services.hub;
  const project = body.pid !== undefined ? await viaHub(() => hub.project(body.pid ?? "")) : undefined;
  const listed = await listOllama(context, await runtimeFor(context, project));
  const row = listed.models.find((model) => model.id === body.model && model.eligible);
  if (row === undefined) throw new PlaneError(409, "refused", COPY.notEligible);
  await updateConfig({ localModel: body.model });
  const busy = hub.liveProjects().some((live) => live.session.service.activity() !== undefined);
  hub.restartAll("local");
  // Team off: the concrete model, as /local in the TUI; team on: the local-only route.
  const target = teamOn(await readAppState()) ? AGENT_LOCAL_ROUTE : row.ref;
  if (project !== undefined) await switchToLocal(project, target, webClient(context));
  sendOk(context.res, { model: body.model, restart: busy ? "after-turn" : "now" });
}

/**
 * D21: an idle project runs the local model at once; a busy one keeps its model for the running turn and
 * switches once that turn has ended and its gateway has restarted (or failed to: the hub already said so).
 * A concrete model switches after the restart either way, so the gateway already knows config.localModel.
 */
async function switchToLocal(project: LiveProject, target: string, by: ClientRef): Promise<void> {
  const service = project.session.service;
  const switchModel = async (): Promise<void> => {
    const outcome = await service.setModel(target, by, { pin: true });
    if (outcome.status === "refused" || outcome.status === "needs-key") throw new PlaneError(409, "refused", COPY.switchFailed);
  };
  if (service.activity() === undefined) {
    if (target !== AGENT_LOCAL_ROUTE) await service.restarted().catch(() => undefined);
    await switchModel();
    return;
  }
  // A project closed before its turn ended has no session left to switch: nothing to do then.
  void service.restarted().catch(() => undefined).then(switchModel).catch(() => {
    service.publish({ type: "info", tone: "warn", text: COPY.switchFailed });
  });
}

export const LOCAL_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/models/local", access: "session", handle: state },
  { method: "PUT", path: "/app/api/models/local", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: use },
];
