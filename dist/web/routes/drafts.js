/** Only the local desktop plane opts into this route. No project, session path,
 * recipient, instructions, or permission can be selected in the request body. */
import { z } from "zod";
import { sessionIdSchema } from "../../agent/session-store.js";
import { readAppState } from "../../app/app-state.js";
import { requireValid, sendOk } from "../pipeline.js";
import { isParallelRoot } from "../project/parallel-guard.js";
import { consumeCopyDraft, localDraft } from "../project/drafts.js";
import { hasSubmission } from "../project/parallel-lifecycle.js";
import { projectPath } from "../schemas.js";
import { liveProject } from "./project-access.js";
const slot = { sessionId: sessionIdSchema, assignment: z.literal(true).optional() };
const draftBody = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("load"), sessionId: sessionIdSchema }),
    z.strictObject({ action: z.literal("retry"), ...slot }),
    z.strictObject({ action: z.literal("forget"), ...slot }),
    z.strictObject({ action: z.literal("save"), ...slot, text: z.string().max(24576) }),
]);
const submitted = new WeakSet();
function scopeFor(project, id) {
    // On first use the writer is lazy; a restart creates a different id until the
    // first ordinary message. A user-created second empty chat is always separate.
    return project.openingId === id && !submitted.has(project) && !project.session.resumed() &&
        !project.session.transcript().some(item => item.kind === "user") ? "opening" : "chat:" + id;
}
function access(c, p, id, scope) {
    const owner = c.session?.key;
    return { root: p.root, scope,
        live: () => !!owner && c.services.auth.hasLiveSession(owner) && c.services.hub.live(p.pid) === p && p.session.sessionId() === id,
        redact: text => p.session.redact(c.services.redact(text)) };
}
async function draft(c) {
    const operation = requireValid(draftBody, c.body);
    const p = liveProject(c);
    const skipped = () => sendOk(c.res, { state: "memory" });
    if (!c.services.desktopDrafts || p.chatOnly || p.session.sessionId() !== operation.sessionId)
        return skipped();
    // A refresh during a copy's account check must never show an in-flight
    // backup as an invitation to send the same task a second time.
    if (operation.action === "load" && hasSubmission(p.session))
        return sendOk(c.res, { state: "empty" });
    const id = operation.sessionId;
    const copy = isParallelRoot(p.root);
    const assignment = operation.action !== "load" && operation.assignment === true;
    if (assignment && !copy)
        return skipped();
    const state = await readAppState().catch(() => undefined);
    const target = { ...access(c, p, id, scopeFor(p, id)), assignment };
    if (!state?.privacyAck || state.trustedFolders[p.root] !== true || !target.live())
        return skipped();
    // The very first accepted turn changes the empty-writer scope. Retry only
    // a pending, revision-matched erase there, never read or forget new content.
    if (operation.action === "retry" && p.openingId === id && target.scope !== "opening") {
        const opening = await localDraft({ ...target, scope: "opening" }, operation);
        if (opening.state === "memory")
            return skipped();
    }
    const result = await localDraft(target, operation);
    const extra = copy && operation.action === "load" ? await localDraft({ ...target, assignment: true }, operation) : undefined;
    if (!target.live() || scopeFor(p, id) !== target.scope)
        return skipped();
    if (operation.action === "load" && hasSubmission(p.session))
        return sendOk(c.res, { state: "empty" });
    sendOk(c.res, extra?.state === "restored" ? { state: "restored", text: result.state === "restored" ? result.text : "", assignment: extra.text } : result);
}
/** Run only if submission was actually accepted. No wait on an inference, no resend. */
export async function afterAcceptance(c, p, id, text, assignment = false) {
    if (!c.services.desktopDrafts || p.chatOnly || !id || /^[!/]/u.test(text.trimStart()))
        return;
    const scope = p.openingId === id && !submitted.has(p) ? "opening" : "chat:" + id;
    submitted.add(p);
    const target = access(c, p, id, scope);
    if (isParallelRoot(p.root))
        return (await consumeCopyDraft({ ...target, assignment }, id, text)).state === "memory";
    return (await localDraft(target, { action: "consume", text })).state === "memory";
}
export const DRAFT_ROUTES = [
    { method: "POST", path: projectPath("draft"), access: "session", bodyLimit: 65536, handle: draft },
];
