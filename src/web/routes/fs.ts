/**
 * Choosing a folder (web spec §6.1, SC-11, T-SEC-PATH): the native dialog (single-flight), the in-page
 * explorer by opaque tokens, and "Crear carpeta nueva" (`createProjectFolder`, only `~/proyectos/<name>`).
 * A path only ever comes back in a response body; browse requests carry tokens, never paths.
 */
import { createProjectFolder } from "../../app/trust.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { FsBrowseResponse, FsPickResponse, NewProjectResponse } from "../protocol.js";
import { fsBrowseQuerySchema, newProjectFolderBodySchema } from "../schemas.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  notFound: { es: "Esa carpeta ya no está en la lista; vuelve a abrir Explorar.", en: "That folder is no longer listed; open Explore again." },
  exists: { es: "No se ha podido crear la carpeta (¿ya existe?). Elige otro nombre.", en: "The folder could not be created (does it exist?). Choose another name." },
} as const;

async function pick({ res, services }: RouteContext): Promise<void> {
  const features = await services.features();
  if (!features.nativePicker) {
    sendOk<FsPickResponse>(res, { unavailable: true });
    return;
  }
  sendOk<FsPickResponse>(res, await services.picker.pick(services.lang()));
}

async function browse({ res, url, services }: RouteContext): Promise<void> {
  const query = requireValid(fsBrowseQuerySchema, Object.fromEntries(url.searchParams));
  const listing = await services.hub.browser.list(query.token, query.hidden === "1");
  if (listing === undefined) throw new PlaneError(404, "not-found", COPY.notFound);
  sendOk<FsBrowseResponse>(res, listing);
}

async function newProject({ res, body, services }: RouteContext): Promise<void> {
  const { name } = requireValid(newProjectFolderBodySchema, body);
  const path = await createProjectFolder(name).catch(() => {
    throw new PlaneError(409, "refused", COPY.exists);
  });
  await services.audit.write("fs.new-project", {});
  sendOk<NewProjectResponse>(res, { path });
}

export const FS_ROUTES: readonly RouteSpec[] = [
  { method: "POST", path: "/app/api/fs/pick", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: pick },
  { method: "GET", path: "/app/api/fs/browse", access: "session", handle: browse },
  { method: "POST", path: "/app/api/fs/new-project", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: newProject },
];
