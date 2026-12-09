import { HubError } from "../hub.js";
import { PlaneError } from "../pipeline.js";
const COPY = {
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
const STATUS = {
    "not-found": [404, "not-found"],
    locked: [423, "project-locked"],
    limit: [409, "limit"],
    cancelled: [409, "cancelled"],
    refused: [409, "refused"],
    failed: [500, "internal"],
    closed: [409, "busy"],
};
export function hubRefusal(error) {
    const [status, code] = STATUS[error.code];
    return new PlaneError(status, code, COPY[error.code], undefined, error.heldBy);
}
/** Runs `work`, turning a HubError into its envelope error. */
export async function viaHub(work) {
    try {
        return await work();
    }
    catch (error) {
        throw error instanceof HubError ? hubRefusal(error) : error;
    }
}
export const pidOfRoute = (context) => context.params[0] ?? "";
/** The project of a `:pid` route, unparked when it is parked (a visit, §1.7). */
export function visitProject(context) {
    return viaHub(() => context.services.hub.project(pidOfRoute(context)));
}
/** The live project of a `:pid` route; a parked or unknown one is 404 (streams never unpark). */
export function liveProject(context) {
    const project = context.services.hub.live(pidOfRoute(context));
    if (project === undefined)
        throw hubRefusal(new HubError("not-found"));
    return project;
}
export function webClient(context) {
    return { id: context.session?.key ?? "", kind: "web" };
}
