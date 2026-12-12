/**
 * How a client builds an agent session (web spec §1.2 session-factory.ts). Two layers:
 *  - buildAgentSession: what `-p` (runHeadless) and the app share: sessionSetup, the fallback chain's
 *    late-bound session model, the options that read the created session, and createAgentSession. Each
 *    caller passes its own options explicitly; nothing is added for it (tests/service-session-factory-pin).
 *  - openAgentSession: the app's rules (AppController.open until S3): the mode rule, the model rule, the
 *    deny context and undo journal (host only), the session writer and the sticky session id.
 * The callers keep what is theirs: the TUI's gateway refresh and grants, headless's own host and caps.
 */
import { createDenyContext } from "../fs/deny.js";
import { allowedWithoutTeam } from "../orchestrator/model-team.js";
import { createAgentSession, DEFAULT_MODEL } from "../loop.js";
import { sessionSetup } from "../session-setup.js";
import { stickySessionId } from "../sticky-session.js";
import { createUndoJournal } from "../undo.js";
export async function buildAgentSession(input, create = createAgentSession) {
    // Read during turns, after `created` exists (a read before would throw, never return a stale model).
    const session = () => created;
    const { fallback, ...deps } = input.setup;
    const setup = sessionSetup({ ...deps, ...(fallback === undefined ? {} : { fallback: { ...fallback, sessionModel: () => session().model() } }) });
    const created = await create({ ...setup, ...input.options, ...(input.late?.(session) ?? {}) });
    return created;
}
/**
 * The app's mode rule: Full ends with its session unless grants are kept; then previous, explicit, sandbox
 * auto-edit, saved. Accept all ends with its session too, and is host-only: a reopen into the sandbox
 * (entering it) opens in Ask (spec 2026-12-11).
 */
export function openingModeFor(input) {
    const ended = (input.previous === "full" || input.previous === "accept-all") && !input.preserveGrants;
    const leftHost = input.previous === "accept-all" && input.sandbox;
    const prior = ended || leftHost ? "ask" : input.previous;
    return prior ?? input.explicit ?? (input.sandbox ? "auto-edit" : input.saved);
}
/**
 * The app's model rule: previous, explicit, the project's pin, the coder role, DEFAULT_MODEL. With the team
 * off the first three count only when allowed without the team (no agent route but Privado and the local
 * route: after turning the team off on freevibe/agent the reopened session must not stay on it, and a local
 * pin is never traded for a cloud model), and `coder` is the start model.
 */
export function sessionModelFor(input) {
    if (input.team)
        return input.previous ?? input.explicit ?? input.projectModel ?? input.coder ?? DEFAULT_MODEL;
    const chosen = [input.previous, input.explicit, input.projectModel].find((ref) => ref !== undefined && allowedWithoutTeam(ref));
    return chosen ?? input.coder ?? DEFAULT_MODEL;
}
/** `-p`: a sandbox run takes its mode (auto-edit by default); on the host only plan, else ask. */
export function headlessSessionMode(executor, mode) {
    if (executor === "sandbox")
        return mode ?? "auto-edit";
    return mode === "plan" ? "plan" : "ask";
}
/** The app's session: deny context and journal on the host, the writer, the sticky id, then buildAgentSession. */
export async function openAgentSession(context, args) {
    const { executor } = context;
    const deny = context.chatOnly ? undefined : await createDenyContext(executor.root);
    const journal = deny && executor.kind === "host" ? createUndoJournal({ root: executor.root, deny }) : undefined;
    const writer = context.chatOnly ? undefined : args.writer ?? context.startWriter();
    const session = await buildAgentSession({
        setup: context.setup,
        options: { ...context.options, executor, history: args.history, writer, undo: journal, sessionId: stickySessionId(writer) },
        ...(context.late !== undefined ? { late: context.late } : {}),
    });
    return { session, journal, writer };
}
