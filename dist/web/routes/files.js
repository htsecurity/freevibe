/**
 * The composer's `@` completion (web spec §2.4 `POST /projects/:pid/files`, P02): the TUI's completeFile on
 * the project's root, so the web lists exactly what the terminal lists (confined to the project, symlinks
 * checked, protected names marked). The text rides in the body (F13) and is neither logged nor audited.
 * A chat-only workspace has no files: 409.
 */
import { completeFile } from "../../app/slash.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
import { fileCompleteBodySchema, projectPath } from "../schemas.js";
import { liveProject } from "./project-access.js";
const NO_FILES = { es: "El modo solo chat no tiene acceso a archivos.", en: "Chat-only mode has no access to files." };
/** `@"a b/"` or `@docs/` → the entry as the user reads it. */
const labelOf = (insert) => insert.replace(/^@"?/u, "").replace(/"$/u, "");
async function files(context) {
    const body = requireValid(fileCompleteBodySchema, context.body);
    const project = liveProject(context);
    if (project.chatOnly)
        throw new PlaneError(409, "refused", NO_FILES);
    const found = completeFile(project.root, body.text, body.cursor);
    const redact = (text) => project.session.redact(text);
    const answer = found === undefined
        ? { replace: { from: body.cursor, to: body.cursor }, items: [] }
        : {
            replace: { from: found.start, to: found.end },
            items: found.candidates.map((candidate) => ({ label: redact(labelOf(candidate.insert)), value: redact(candidate.insert), protected: candidate.protected === true })),
        };
    sendOk(context.res, answer);
}
export const FILE_ROUTES = [
    { method: "POST", path: projectPath("files"), access: "session", handle: files },
];
