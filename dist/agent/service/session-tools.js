/**
 * The session tools both clients reach through the service (web spec §1.4, S6 amendment of S3): compact,
 * changes and diffs, undo, the last command output, command grants, thoughts, stats, security, loops,
 * the `@` completion, the input history and the welcome facts. The client's session pieces (the undo
 * journal, the grant store, compaction, the stats tracker, the input history file…) are the port; the
 * rules are here:
 *  - nothing that rewrites the session or the project runs while another activity runs (refused `busy`);
 *  - undo is host-only, asks `confirm/undo` and then `confirm/undo-overwrite` when files changed after the
 *    turn (a TUI caller drew both itself and calls applyUndo), is bound to the turn it showed (a turn
 *    starting meanwhile cancels the consent), runs as the one `undo` activity and notes the ChangeTracker
 *    before its first write (F2, project-writes.ts);
 *  - every text read back (output, thoughts, grants) is stripped of terminal sequences and redacted.
 */
import { stripTerminal } from "../../lib/sanitize.js";
import { undoCard, undoOverwriteCard } from "./cards-confirm.js";
import { undoNoted } from "./project-writes.js";
import { thoughtAt } from "./thought-log.js";
/** `/init` (P15): the turn the TUI starts, in the words the model reads (English, like every system text). */
export const INIT_PROMPT = "Create or update AGENTS.md at the root of this project. Inspect this project and describe its build, test commands, and repository conventions. Ask before changing files when the mode requires it.";
/** The loop detector's kinds (`/loops`, P34): always on. */
export const LOOP_DETECTORS = ["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"];
/** The binding action of the undo consents (a turn starting retargets it away). */
export const UNDO_ACTION = "undo";
const tokensOf = (port) => port?.historyTokens?.() ?? 0;
export function createSessionTools(deps) {
    const { port, record } = deps;
    const clean = (text) => deps.redact(stripTerminal(text));
    const busy = () => deps.activity() !== undefined;
    const host = () => port !== undefined && !port.chatOnly && port.executor() === "host";
    const run = (kind, work) => port?.runActivity !== undefined ? port.runActivity(kind, work) : deps.runActivity(kind, work);
    const applyUndo = async (turnId, overwriteChanged) => {
        const journal = port?.journal?.();
        if (journal === undefined || !host())
            return { restored: [], skipped: [] };
        const outcome = await run("undo", () => undoNoted({ journal, planId: turnId, overwriteChanged, changes: deps.changes }));
        record.forget(outcome.restored);
        return outcome;
    };
    /** The confirmed, still current plan for `turnId`, or undefined. */
    const currentPlan = async (turnId) => {
        const plan = await port?.journal?.()?.plan();
        return plan !== undefined && plan.id === turnId ? plan : undefined;
    };
    const confirmed = (resolution, turnId) => resolution.by === "client" && resolution.value === "yes" && resolution.binding?.action === UNDO_ACTION && resolution.binding.target === turnId;
    const askOverwrite = async (plan) => {
        if (!plan.files.some((file) => file.state === "changed"))
            return false;
        const opened = deps.open({
            kind: "confirm/undo-overwrite", scope: deps.scope, lifetime: "ui", card: undoOverwriteCard(),
            detail: { undo: { turnId: plan.id, files: plan.files.filter((file) => file.state === "changed").map((file) => ({ ...file, rel: clean(file.rel) })) } },
            binding: { action: UNDO_ACTION, target: plan.id },
        });
        const answer = await opened.resolution;
        // As the TUI: "no" (or Esc) undoes the rest and keeps the files that changed again; a turn starting cancels it all.
        if (answer.by !== "client")
            return undefined;
        return confirmed(answer, plan.id);
    };
    /** The user said yes, so a confirmed undo that cannot run says why instead of closing in silence (polish F1). */
    const runConfirmed = async (turnId) => {
        if (deps.closed())
            return;
        if (busy())
            return deps.notUndone("busy");
        const plan = await currentPlan(turnId);
        if (plan === undefined)
            return deps.notUndone("stale");
        const overwrite = await askOverwrite(plan);
        if (overwrite === undefined || deps.closed())
            return;
        if (busy())
            return deps.notUndone("busy");
        if ((await currentPlan(turnId)) === undefined)
            return deps.notUndone("stale");
        deps.undone(await applyUndo(turnId, overwrite));
    };
    return {
        async compact() {
            if (deps.closed())
                return { status: "refused", code: "closed" };
            if (port?.compact === undefined)
                return { status: "refused", code: "no-session" };
            if (busy())
                return { status: "refused", code: "busy" };
            const compact = port.compact.bind(port);
            const beforeTokens = tokensOf(port);
            const ok = await run("compact", (signal) => compact(signal));
            return ok ? { status: "compacted", beforeTokens, afterTokens: tokensOf(port) } : { status: "failed" };
        },
        context() {
            const usedTokens = tokensOf(port);
            const window = port?.contextWindow?.();
            const percent = window !== undefined && window > 0 ? Math.min(100, Math.round((usedTokens / window) * 100)) : undefined;
            return { usedTokens, ...(window !== undefined ? { window } : {}), ...(percent !== undefined ? { percent } : {}), compactable: usedTokens > 0 && !busy() && port?.compact !== undefined };
        },
        changedFiles: () => record.changes().map((file) => ({ ...file, path: clean(file.path) })),
        diffAt: (index) => record.diffAt(index),
        diff: (path) => record.diffOf(path),
        output() {
            const text = record.output();
            return text === undefined ? undefined : clean(text);
        },
        noteOutput: (text) => record.noteOutput(text),
        async undoPlan() {
            if (port === undefined || port.chatOnly)
                return { status: "unavailable", reason: "chat-only" };
            if (port.executor() === "sandbox")
                return { status: "unavailable", reason: "sandbox" };
            const plan = await port.journal?.()?.plan();
            return plan === undefined ? { status: "unavailable", reason: "none" } : { status: "plan", plan };
        },
        async undo(turnId) {
            if (deps.closed())
                return { status: "refused", code: "closed" };
            if (!host())
                return { status: "refused", code: "unavailable" };
            if (busy())
                return { status: "refused", code: "busy" };
            const plan = await currentPlan(turnId);
            if (plan === undefined)
                return { status: "refused", code: "stale" };
            const opened = deps.open({
                kind: "confirm/undo", scope: deps.scope, lifetime: "ui", card: undoCard(),
                detail: { undo: { turnId, files: plan.files.map((file) => ({ ...file, rel: clean(file.rel) })) } },
                binding: { action: UNDO_ACTION, target: turnId },
            });
            void opened.resolution.then((resolution) => (confirmed(resolution, turnId) ? runConfirmed(turnId) : undefined)).catch((error) => deps.failed(error));
            return { status: "awaiting-consent", promptId: opened.id };
        },
        applyUndo,
        grants: () => (port?.grants?.()?.list() ?? []).map(clean),
        revokeGrant(command) {
            const grants = port?.grants?.();
            const raw = grants?.list().find((item) => item === command || clean(item) === command);
            if (grants === undefined || raw === undefined)
                return false;
            grants.revoke(raw);
            return true;
        },
        thoughts(n = 1) {
            const found = thoughtAt(port?.thoughts?.() ?? record.thoughts(), n);
            return found === undefined ? undefined : { index: found.index, total: found.total, text: clean(found.thought.text), chars: found.thought.chars, ms: found.thought.ms };
        },
        stats: () => port?.stats?.(),
        security: () => port?.security?.() ?? { kind: "host" },
        loops: () => ({ detectors: LOOP_DETECTORS, autoAdvisor: false, ...(port?.loops?.() ?? {}) }),
        completeFile: (text, cursor) => (port === undefined || port.chatOnly ? undefined : port.completeFile?.(text, cursor)),
        inputHistory: async () => (port?.inputHistory === undefined ? [] : [...(await port.inputHistory())].map(clean)),
    };
}
