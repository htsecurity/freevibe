/**
 * IA local (web spec §8.3, P25): `GET /models/local` lists the Ollama models that run on this computer
 * (local-models.ts: never a `:cloud` or remote-served model; another user's listener lists nothing), and
 * `PUT /models/local` saves an eligible one as `config.localModel` under the config lock, restarts every
 * live project's gateway (D21: now when idle, after the running turn otherwise) and, for the named
 * project, switches to the agent-local route (= /local). It also lists the catalog models to download
 * ("Descargar", local-setup.ts). Context and "Pensar más" are S8's PUT /settings.
 */
import { totalmem } from "node:os";
import { z } from "zod";
import { AGENT_LOCAL_ROUTE } from "../../agent/gateway/agent-routes.js";
import { listLocalModels, type LocalModelRow } from "../../agent/service/local-models.js";
import { readAppState } from "../../app/app-state.js";
import { loadConfig, updateConfig } from "../../lib/config.js";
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

async function listFor(context: RouteContext) {
  return listLocalModels({ ...context.services.localModels, totalMemBytes: totalmem(), catalogLocal: await localCatalog(context) });
}

async function state(context: RouteContext): Promise<void> {
  requireValid(localQuerySchema, Object.fromEntries(context.url.searchParams));
  const [listed, config, app] = await Promise.all([listFor(context), loadConfig(), readAppState()]);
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
  const listed = await listFor(context);
  if (!listed.models.some((model) => model.id === body.model && model.eligible)) throw new PlaneError(409, "refused", COPY.notEligible);
  const hub = context.services.hub;
  const project = body.pid !== undefined ? await viaHub(() => hub.project(body.pid ?? "")) : undefined;
  await updateConfig({ localModel: body.model });
  const busy = hub.liveProjects().some((live) => live.session.service.activity() !== undefined);
  hub.restartAll("local");
  if (project !== undefined) await switchToLocal(project, webClient(context));
  sendOk(context.res, { model: body.model, restart: busy ? "after-turn" : "now" });
}

/**
 * D21: an idle project runs the local route at once; a busy one keeps its model for the running turn and
 * switches once that turn has ended and its gateway has restarted (or failed to: the hub already said so).
 */
async function switchToLocal(project: LiveProject, by: ClientRef): Promise<void> {
  const service = project.session.service;
  const switchModel = (): Promise<unknown> => service.setModel(AGENT_LOCAL_ROUTE, by, { pin: true });
  if (service.activity() === undefined) {
    await switchModel();
    return;
  }
  // A project closed before its turn ended has no session left to switch: nothing to do then.
  void service.restarted().catch(() => undefined).then(switchModel).catch(() => undefined);
}

export const LOCAL_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/models/local", access: "session", handle: state },
  { method: "PUT", path: "/app/api/models/local", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: use },
];
