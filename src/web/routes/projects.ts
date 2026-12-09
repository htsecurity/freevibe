/**
 * Projects (web spec §2.3, §6.2): the list (recents, live and parked projects), the gate
 * (`POST /projects/open`: `open {pid}` at once, or `awaiting-consent {promptId}` while a hub card waits;
 * 423 `heldBy` while another freevibe agent holds a related folder; 409 `limit`), closing a project and
 * removing a recent. Paths only travel in request bodies, never in URLs.
 */
import { PlaneError, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { OpenProjectResponse, ProjectSummary } from "../protocol.js";
import { openProjectBodySchema, PROJECT_PATH, projectPath } from "../schemas.js";
import { requireValid } from "../pipeline.js";
import { pidOfRoute, viaHub } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

const NOT_FOUND = { es: "No encuentro ese proyecto.", en: "That project was not found." } as const;

async function list({ res, services }: RouteContext): Promise<void> {
  sendOk<readonly ProjectSummary[]>(res, await services.hub.projects());
}

async function open({ res, body, services }: RouteContext): Promise<void> {
  const input = requireValid(openProjectBodySchema, body);
  const request = {
    ...("path" in input ? { path: input.path } : "pid" in input ? { pid: input.pid } : { browseToken: input.browseToken }),
    ...(input.chatOnly === true ? { chatOnly: true as const } : {}),
    ...(input.continueLast === true ? { continueLast: true as const } : {}),
    ...(input.chain !== undefined ? { chain: input.chain } : {}),
    ...(input.sandbox === true && input.chatOnly !== true ? { sandbox: true as const } : {}),
  };
  const answer = await viaHub(() => services.hub.open(request)).catch(async (error: unknown) => {
    if (error instanceof PlaneError) await services.audit.write("project.open", { status: error.code });
    throw error;
  });
  await services.audit.write("project.open", { status: answer.status });
  sendOk<OpenProjectResponse>(res, answer);
}

async function close(context: RouteContext): Promise<void> {
  const closed = await context.services.hub.closeProject(pidOfRoute(context));
  if (!closed) throw new PlaneError(404, "not-found", NOT_FOUND);
  await context.services.audit.write("project.close", {});
  sendOk(context.res, { closed: true });
}

async function removeRecent(context: RouteContext): Promise<void> {
  const removed = await context.services.hub.removeRecent(pidOfRoute(context));
  if (!removed) throw new PlaneError(404, "not-found", NOT_FOUND);
  sendOk(context.res, { removed: true });
}

export const PROJECT_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/projects", access: "session", handle: list },
  { method: "POST", path: "/app/api/projects/open", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: open },
  { method: "DELETE", path: PROJECT_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: close },
  { method: "DELETE", path: projectPath("recent"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: removeRecent },
];
