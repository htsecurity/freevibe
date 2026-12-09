/**
 * Applying the sandbox copy to the project (web spec §7.5, F1, F2, F5), for both clients:
 *  1. idle only: refused while an activity runs, and checked again when the answer comes;
 *  2. the review (apply-review.ts) runs inside the copy's quiescence hold;
 *  3. `confirm/sandbox-apply` opens with the review in its detail; the prompt is bound to the exact list it
 *     showed, and a selection may name only applicable entries (the broker refuses a forged index, 422);
 *  4. on a confirming answer the final selection is classified again (its merged tree differs), an entry
 *     that became blocked is skipped, and the write is checked against the hashes shown (a file changed
 *     after the review is skipped);
 *  5. the ChangeTracker is noted before the first write and in a `finally` (applySandboxCopy, F2);
 *  6. the outcome reaches every client as `info` lines: "Aplicados: a · omitidos: s", then one per skip and
 *     one for the files of the chosen option the user left unticked (they count as skipped, S9a-R1-03).
 */
import { BLOCK_LABELS } from "../sandbox/review/flags.js";
import { isApplicable, NO_PROJECT_RUNS, reviewSandbox, reviewSandboxChanges } from "../sandbox/review/apply-review.js";
import { fill, same } from "./card-spec.js";
import { revealInvisible } from "../../lib/sanitize.js";
import { APPLY_VALUES, applyCounts, applyRunLines, codeHeld, entryReasons, offeredGroups, runsOnItsOwn, sandboxApplyReviewCard, SANDBOX_APPLY_COPY } from "./cards-sandbox.js";
import { MAX_SELECTION } from "./prompt-broker.js";
const SKIP_REASONS = {
    deleted: SANDBOX_APPLY_COPY.deletedSkip,
    denied: SANDBOX_APPLY_COPY.denied,
    unreadable: SANDBOX_APPLY_COPY.unreadable,
    "changed-after-review": SANDBOX_APPLY_COPY.changedAfter,
    "real-path-symlink": BLOCK_LABELS["real-path-symlink"],
    "special-file": BLOCK_LABELS["special-file"],
    "invalid-path": SANDBOX_APPLY_COPY.invalidPath,
};
/** The applicable entries of the answer's option (cards-sandbox.ts offeredGroups; J29 holds code while a source is unreadable). */
function offeredEntries(entries, value, runs) {
    const groups = offeredGroups(value, codeHeld(runs));
    return entries.filter((entry) => isApplicable(entry) && groups.includes(entry.group));
}
/** The indices the answer applies: its option's groups, narrowed to the selection when one came. */
export function chosenEntries(entries, resolution, runs) {
    const picked = resolution.selection === undefined ? undefined : new Set(resolution.selection);
    return offeredEntries(entries, resolution.value, runs).filter((entry) => picked === undefined || picked.has(entry.index));
}
export function createSandboxApply(deps) {
    const review = deps.review ?? reviewSandboxChanges;
    const injected = deps.review;
    const reviewWithRuns = deps.reviewWithRuns
        ?? (injected !== undefined ? async (root, copyRoot, options) => ({ entries: await injected(root, copyRoot, options), runs: NO_PROJECT_RUNS }) : reviewSandbox);
    const reveal = deps.reveal ?? ((text) => text);
    /** A project path on the card: the wire's reveal when the service gives one, else spelled out (never raw). */
    const revealPath = deps.reveal ?? revealInvisible;
    const report = (result, runs) => {
        const skipped = result.skipped.length + result.unticked;
        deps.info(skipped > 0 ? "warn" : "ok", fill(SANDBOX_APPLY_COPY.applied, { a: result.applied, s: skipped }));
        if (result.wroteRunnable === true && runsOnItsOwn(runs))
            deps.info("warn", SANDBOX_APPLY_COPY.reviewBeforeCommit);
        for (const skip of result.skipped)
            deps.info("warn", fill(SANDBOX_APPLY_COPY.skipLine, { p: same(reveal(skip.path)), r: skip.reason }));
        // One line for every file left unticked, not one each: a selection may leave out up to 2,000.
        if (result.unticked > 0)
            deps.info("warn", result.unticked === 1 ? SANDBOX_APPLY_COPY.untickedOne : fill(SANDBOX_APPLY_COPY.unticked, { n: result.unticked }));
    };
    /** Step 4–6: classify the final selection again, then the noting write with the shown hashes. */
    const applyChosen = async (copy, chosen, unticked) => {
        if (deps.busy() || deps.closed()) {
            deps.info("error", SANDBOX_APPLY_COPY.busy);
            return undefined;
        }
        if (deps.copy() !== copy) {
            deps.info("error", SANDBOX_APPLY_COPY.gone);
            return undefined;
        }
        if (chosen.length === 0) {
            deps.info("warn", SANDBOX_APPLY_COPY.noFile);
            return undefined;
        }
        const again = await copy.whileQuiescent(() => review(deps.root, copy.root, { only: new Set(chosen.map((entry) => entry.path)) }));
        if (!again.ok) {
            deps.info("error", SANDBOX_APPLY_COPY.busy);
            return undefined;
        }
        const nowBlocked = new Map(again.value.filter((entry) => entry.group === "blocked").map((entry) => [entry.path, entry]));
        const writable = chosen.filter((entry) => !nowBlocked.has(entry.path));
        const expected = new Map(writable.flatMap((entry) => (entry.sha256 !== undefined ? [[entry.path, entry.sha256]] : [])));
        const blockedSkips = [...nowBlocked.values()].map((entry) => ({ path: entry.path, reason: entry.block !== undefined ? BLOCK_LABELS[entry.block] : SANDBOX_APPLY_COPY.denied }));
        if (writable.length === 0)
            return { applied: 0, skipped: blockedSkips, unticked };
        const result = await deps.apply(copy, { expected, onlyPaths: writable.map((entry) => entry.path) });
        if ("refused" in result || "busy" in result) {
            deps.info("error", SANDBOX_APPLY_COPY.busy);
            return undefined;
        }
        const written = new Set(result.applied);
        const wroteRunnable = writable.some((entry) => written.has(entry.path) && (entry.group === "code" || entry.group === "flagged"));
        return { applied: result.applied.length, skipped: [...blockedSkips, ...result.skips.map((skip) => ({ path: skip.path, reason: SKIP_REASONS[skip.reason] }))], unticked, wroteRunnable };
    };
    return {
        /** Steps 1–3: the review and its card; `done` settles once the answer was handled. */
        async review() {
            if (deps.closed())
                return { status: "refused", reason: "closed" };
            if (deps.busy())
                return { status: "refused", reason: "busy" };
            const copy = deps.copy();
            if (copy === undefined)
                return { status: "not-open" };
            const held = await copy.whileQuiescent(() => reviewWithRuns(deps.root, copy.root));
            if (!held.ok)
                return { status: "sandbox-busy" };
            const { entries, runs } = held.value;
            if (entries.length === 0)
                return { status: "empty" };
            const counts = applyCounts(entries);
            const selectable = entries.length <= MAX_SELECTION;
            const runLines = counts.code > 0 ? applyRunLines(runs, revealPath) : [];
            const detail = { entries: entries.map((entry) => ({ ...entry, reasons: entryReasons(entry) })), counts, selectable, codeHeld: codeHeld(runs), runLines };
            const opened = deps.open({
                kind: "confirm/sandbox-apply", scope: deps.scope, lifetime: "ui", card: sandboxApplyReviewCard(counts, runs, revealPath), detail: { applyReview: detail },
                ...(selectable ? { selectable: entries.filter(isApplicable).map((entry) => entry.index) } : {}),
            });
            const done = opened.resolution.then(async (resolution) => {
                if (resolution.by !== "client" || resolution.value === APPLY_VALUES.cancel)
                    return undefined;
                const chosen = chosenEntries(entries, resolution, runs);
                const result = await applyChosen(copy, chosen, offeredEntries(entries, resolution.value, runs).length - chosen.length);
                if (result !== undefined)
                    report(result, runs);
                return result;
            }).catch((error) => {
                deps.info("error", fill(SANDBOX_APPLY_COPY.skipLine, { p: same("apply"), r: same(error instanceof Error ? error.message : String(error)) }));
                return undefined;
            });
            return { status: "awaiting-consent", promptId: opened.id, done };
        },
    };
}
