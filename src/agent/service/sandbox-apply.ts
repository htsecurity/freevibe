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
import { isApplicable, NO_PROJECT_RUNS, reviewSandbox, reviewSandboxChanges, type ApplyReviewEntry, type ProjectRuns } from "../sandbox/review/apply-review.js";
import type { ApplySkipReason, QuietSandboxCopy } from "../sandbox/manager.js";
import { fill, same, type Localized } from "./card-spec.js";
import { revealInvisible } from "../../lib/sanitize.js";
import { APPLY_VALUES, applyCounts, applyRunLines, codeHeld, entryReasons, offeredGroups, runsOnItsOwn, sandboxApplyReviewCard, SANDBOX_APPLY_COPY, type ApplyCounts } from "./cards-sandbox.js";
import { MAX_SELECTION, type OpenPrompt, type PromptResolution, type PromptScope } from "./prompt-broker.js";
import type { ApplyOutcome } from "./sandbox-control.js";

/** What `confirm/sandbox-apply` carries in its detail (paths and risky lines are untrusted: shown revealed). */
/** An entry as the card shows it: the classifier's reasons in both languages beside its codes. */
export type ApplyReviewItem = ApplyReviewEntry & { readonly reasons: readonly Localized[] };

export interface ApplyReviewDetail {
  readonly entries: readonly ApplyReviewItem[];
  readonly counts: ApplyCounts;
  /** Per-file selection is offered (at most MAX_SELECTION entries, §7.5 step 3). */
  readonly selectable: boolean;
  /** J29: a hook source is unreadable, so code starts unticked and only "apply-code" (or "apply-flagged") writes it. */
  readonly codeHeld: boolean;
  /** The card's lines under the code header (J0 §4.2), paths revealed as the wire sends them; empty without code. */
  readonly runLines: readonly Localized[];
}

export interface ApplyReport {
  readonly applied: number;
  readonly skipped: readonly { readonly path: string; readonly reason: Localized }[];
  /** Files of the chosen option's groups the selection left out (shown, not ticked). */
  readonly unticked: number;
  /** At least one code or flagged entry was written (J0 §4.6: the "review before your next commit" line). */
  readonly wroteRunnable?: boolean;
}

export type ApplyReviewOutcome =
  | { readonly status: "awaiting-consent"; readonly promptId: string; readonly done: Promise<ApplyReport | undefined> }
  | { readonly status: "empty" }
  | { readonly status: "not-open" }
  | { readonly status: "refused"; readonly reason: "busy" | "closed" }
  /** The copy could not be confirmed quiet (a command still runs in the VM): nothing was read. */
  | { readonly status: "sandbox-busy" };

export interface SandboxApplyDeps {
  readonly root: string;
  readonly scope: PromptScope;
  /** The open copy, or undefined on the host. */
  readonly copy: () => QuietSandboxCopy | undefined;
  readonly busy: () => boolean;
  readonly closed: () => boolean;
  readonly open: (request: OpenPrompt) => { readonly id: string; readonly resolution: Promise<PromptResolution> };
  /** The idle-only, noting write (sandbox-control.ts apply). */
  readonly apply: (copy: QuietSandboxCopy, review: { readonly expected: ReadonlyMap<string, string>; readonly onlyPaths: readonly string[] }) => Promise<ApplyOutcome>;
  readonly info: (tone: "ok" | "warn" | "error", text: Localized) => void;
  /** A shown path for an info line: its bidi characters spelled ⟨U+…⟩ before the wire strips them (S9a-R2-04). */
  readonly reveal?: (text: string) => string;
  /** Seam: the review. */
  readonly review?: typeof reviewSandboxChanges;
  /** Seam: the review with the card's facts (J0 §4.2); wraps `review` with no facts when only that is given. */
  readonly reviewWithRuns?: typeof reviewSandbox;
}

const SKIP_REASONS: Readonly<Record<ApplySkipReason, Localized>> = {
  deleted: SANDBOX_APPLY_COPY.deletedSkip,
  denied: SANDBOX_APPLY_COPY.denied,
  unreadable: SANDBOX_APPLY_COPY.unreadable,
  "changed-after-review": SANDBOX_APPLY_COPY.changedAfter,
  "real-path-symlink": BLOCK_LABELS["real-path-symlink"],
  "special-file": BLOCK_LABELS["special-file"],
  "invalid-path": SANDBOX_APPLY_COPY.invalidPath,
};

/** The applicable entries of the answer's option (cards-sandbox.ts offeredGroups; J29 holds code while a source is unreadable). */
function offeredEntries(entries: readonly ApplyReviewEntry[], value: string, runs: ProjectRuns): readonly ApplyReviewEntry[] {
  const groups = offeredGroups(value, codeHeld(runs));
  return entries.filter((entry) => isApplicable(entry) && groups.includes(entry.group));
}

/** The indices the answer applies: its option's groups, narrowed to the selection when one came. */
export function chosenEntries(entries: readonly ApplyReviewEntry[], resolution: Pick<PromptResolution, "value" | "selection">, runs: ProjectRuns): readonly ApplyReviewEntry[] {
  const picked = resolution.selection === undefined ? undefined : new Set(resolution.selection);
  return offeredEntries(entries, resolution.value, runs).filter((entry) => picked === undefined || picked.has(entry.index));
}

export function createSandboxApply(deps: SandboxApplyDeps) {
  const review = deps.review ?? reviewSandboxChanges;
  const injected = deps.review;
  const reviewWithRuns: typeof reviewSandbox = deps.reviewWithRuns
    ?? (injected !== undefined ? async (root, copyRoot, options) => ({ entries: await injected(root, copyRoot, options), runs: NO_PROJECT_RUNS }) : reviewSandbox);
  const reveal = deps.reveal ?? ((text: string): string => text);
  /** A project path on the card: the wire's reveal when the service gives one, else spelled out (never raw). */
  const revealPath = deps.reveal ?? revealInvisible;

  const report = (result: ApplyReport, runs: ProjectRuns): void => {
    const skipped = result.skipped.length + result.unticked;
    deps.info(skipped > 0 ? "warn" : "ok", fill(SANDBOX_APPLY_COPY.applied, { a: result.applied, s: skipped }));
    if (result.wroteRunnable === true && runsOnItsOwn(runs)) deps.info("warn", SANDBOX_APPLY_COPY.reviewBeforeCommit);
    for (const skip of result.skipped) deps.info("warn", fill(SANDBOX_APPLY_COPY.skipLine, { p: same(reveal(skip.path)), r: skip.reason }));
    // One line for every file left unticked, not one each: a selection may leave out up to 2,000.
    if (result.unticked > 0) deps.info("warn", result.unticked === 1 ? SANDBOX_APPLY_COPY.untickedOne : fill(SANDBOX_APPLY_COPY.unticked, { n: result.unticked }));
  };

  /** Step 4–6: classify the final selection again, then the noting write with the shown hashes. */
  const applyChosen = async (copy: QuietSandboxCopy, chosen: readonly ApplyReviewEntry[], unticked: number): Promise<ApplyReport | undefined> => {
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
    const nowBlocked = new Map(again.value.filter((entry) => entry.group === "blocked").map((entry) => [entry.path, entry] as const));
    const writable = chosen.filter((entry) => !nowBlocked.has(entry.path));
    const expected = new Map(writable.flatMap((entry): [string, string][] => (entry.sha256 !== undefined ? [[entry.path, entry.sha256]] : [])));
    const blockedSkips = [...nowBlocked.values()].map((entry) => ({ path: entry.path, reason: entry.block !== undefined ? BLOCK_LABELS[entry.block] : SANDBOX_APPLY_COPY.denied }));
    if (writable.length === 0) return { applied: 0, skipped: blockedSkips, unticked };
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
    async review(): Promise<ApplyReviewOutcome> {
      if (deps.closed()) return { status: "refused", reason: "closed" };
      if (deps.busy()) return { status: "refused", reason: "busy" };
      const copy = deps.copy();
      if (copy === undefined) return { status: "not-open" };
      const held = await copy.whileQuiescent(() => reviewWithRuns(deps.root, copy.root));
      if (!held.ok) return { status: "sandbox-busy" };
      const { entries, runs } = held.value;
      if (entries.length === 0) return { status: "empty" };
      const counts = applyCounts(entries);
      const selectable = entries.length <= MAX_SELECTION;
      const runLines = counts.code > 0 ? applyRunLines(runs, revealPath) : [];
      const detail: ApplyReviewDetail = { entries: entries.map((entry) => ({ ...entry, reasons: entryReasons(entry) })), counts, selectable, codeHeld: codeHeld(runs), runLines };
      const opened = deps.open({
        kind: "confirm/sandbox-apply", scope: deps.scope, lifetime: "ui", card: sandboxApplyReviewCard(counts, runs, revealPath), detail: { applyReview: detail },
        ...(selectable ? { selectable: entries.filter(isApplicable).map((entry) => entry.index) } : {}),
      });
      const done = opened.resolution.then(async (resolution) => {
        if (resolution.by !== "client" || resolution.value === APPLY_VALUES.cancel) return undefined;
        const chosen = chosenEntries(entries, resolution, runs);
        const result = await applyChosen(copy, chosen, offeredEntries(entries, resolution.value, runs).length - chosen.length);
        if (result !== undefined) report(result, runs);
        return result;
      }).catch((error: unknown) => {
        deps.info("error", fill(SANDBOX_APPLY_COPY.skipLine, { p: same("apply"), r: same(error instanceof Error ? error.message : String(error)) }));
        return undefined;
      });
      return { status: "awaiting-consent", promptId: opened.id, done };
    },
  };
}

export type SandboxApply = ReturnType<typeof createSandboxApply>;
