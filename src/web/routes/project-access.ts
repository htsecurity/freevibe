/**
 * Shared by the project routes: the hub's refusals as envelope errors (§2.1 status codes; 423 carries
 * `heldBy`), the project of a `:pid` route (unparked on a visit, §1.7), and the client reference of the
 * app session that asks.
 */
import type { ClientRef } from "../../agent/service/prompt-broker.js";
import { HubError, type HubFailure } from "../hub.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError } from "../pipeline.js";
import type { ApiErrorCode, WireLocalized } from "../protocol.js";
import type { RouteContext } from "./types.js";

const COPY: Readonly<Record<HubFailure, WireLocalized>> = {
  "not-found": { es: "No encuentro ese proyecto o esa carpeta.", en: "That project or folder was not found." },
  locked: {
    es: "Otro programa de freevibe (la terminal) está trabajando en esta carpeta o en una relacionada.",
    en: "Another freevibe program (the terminal) is working in this folder or a related one.",
  },
  limit: { es: "Hay 3 proyectos trabajando. Espera a que termine uno o detenlo.", en: "3 projects are working. Wait for one to finish or stop it." },
  cancelled: { es: "Se ha cancelado la apertura de la carpeta.", en: "Opening the folder was cancelled." },
  refused: { es: "No se puede abrir esa carpeta.", en: "That folder cannot be opened." },
  failed: { es: "No se ha podido abrir el proyecto. Revisa el registro.", en: "The project could not be opened. Check the log." },
  closed: { es: "freevibe se está apagando.", en: "freevibe is shutting down." },
};

const STATUS: Readonly<Record<HubFailure, readonly [number, ApiErrorCode]>> = {
  "not-found": [404, "not-found"],
  locked: [423, "project-locked"],
  limit: [409, "limit"],
  cancelled: [409, "cancelled"],
  refused: [409, "refused"],
  failed: [500, "internal"],
  closed: [409, "busy"],
};

export function hubRefusal(error: HubError): PlaneError {
  const [status, code] = STATUS[error.code];
  return new PlaneError(status, code, COPY[error.code], undefined, error.heldBy);
}

/** Runs `work`, turning a HubError into its envelope error. */
export async function viaHub<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    throw error instanceof HubError ? hubRefusal(error) : error;
  }
}

export const pidOfRoute = (context: RouteContext): string => context.params[0] ?? "";

/** The project of a `:pid` route, unparked when it is parked (a visit, §1.7). */
export function visitProject(context: RouteContext): Promise<LiveProject> {
  return viaHub(() => context.services.hub.project(pidOfRoute(context)));
}

/** The live project of a `:pid` route; a parked or unknown one is 404 (streams never unpark). */
export function liveProject(context: RouteContext): LiveProject {
  const project = context.services.hub.live(pidOfRoute(context));
  if (project === undefined) throw hubRefusal(new HubError("not-found"));
  return project;
}

export function webClient(context: RouteContext): ClientRef {
  return { id: context.session?.key ?? "", kind: "web" };
}
