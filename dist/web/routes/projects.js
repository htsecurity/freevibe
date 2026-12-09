/**
 * Projects (web spec §2.3, §6.2): the list (recents, live and parked projects), the gate
 * (`POST /projects/open`: `open {pid}` at once, or `awaiting-consent {promptId}` while a hub card waits;
 * 423 `heldBy` while another freevibe agent holds a related folder; 409 `limit`), closing a project and
 * removing a recent. Paths only travel in request bodies, never in URLs.
 */
import { PlaneError, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { openProjectBodySchema, PROJECT_PATH, projectPath } from "../schemas.js";
import { requireValid } from "../pipeline.js";
import { pidOfRoute, viaHub } from "./project-access.js";
const NOT_FOUND = { es: "No encuentro ese proyecto.", en: "That project was not found." };
async function list({ res, services }) {
    sendOk(res, await services.hub.projects());
}
async function open({ res, body, services }) {
    const input = requireValid(openProjectBodySchema, body);
    const request = {
        ...("path" in input ? { path: input.path } : "pid" in input ? { pid: input.pid } : { browseToken: input.browseToken }),
        ...(input.chatOnly === true ? { chatOnly: true } : {}),
        ...(input.continueLast === true ? { continueLast: true } : {}),
        ...(input.chain !== undefined ? { chain: input.chain } : {}),
        ...(input.sandbox === true && input.chatOnly !== true ? { sandbox: true } : {}),
    };
    const answer = await viaHub(() => services.hub.open(request)).catch(async (error) => {
        if (error instanceof PlaneError)
            await services.audit.write("project.open", { status: error.code });
        throw error;
    });
    await services.audit.write("project.open", { status: answer.status });
    sendOk(res, answer);
}
async function close(context) {
    const closed = await context.services.hub.closeProject(pidOfRoute(context));
    if (!closed)
        throw new PlaneError(404, "not-found", NOT_FOUND);
    await context.services.audit.write("project.close", {});
    sendOk(context.res, { closed: true });
}
async function removeRecent(context) {
    const removed = await context.services.hub.removeRecent(pidOfRoute(context));
    if (!removed)
        throw new PlaneError(404, "not-found", NOT_FOUND);
    sendOk(context.res, { removed: true });
}
export const PROJECT_ROUTES = [
    { method: "GET", path: "/app/api/projects", access: "session", handle: list },
    { method: "POST", path: "/app/api/projects/open", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: open },
    { method: "DELETE", path: PROJECT_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: close },
    { method: "DELETE", path: projectPath("recent"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: removeRecent },
];
