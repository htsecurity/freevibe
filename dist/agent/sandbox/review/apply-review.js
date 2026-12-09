/**
 * The sandbox apply review (web spec §7.5 step 2, F5): gathers the facts the tested classifier
 * (flags.ts classifyChanges) needs for every change of the copy against the real project, and returns
 * one ApplyReviewEntry per change, grouped (J0) as blocked (never applicable), flagged (any raise: unchecked
 * by default, with risky lines), code (everything else that is not media: it can run on your computer),
 * media (a real image, font or audio/video file, decided from the entry alone, flags-media.ts) and deleted
 * (listed, never applied). Project input can only raise an entry into flagged; nothing it reads makes an
 * entry media. Both clients use it: the web's `confirm/sandbox-apply` card and the TUI's /sandbox aplicar.
 *
 * The change list is the apply's own diff (manager.ts diffSandboxWorkspace), so the review covers exactly
 * what apply can write. Each copy file is read once, without following a link; its sha256 is the one the
 * card shows and the apply checks again just before writing. Call it inside the copy's quiescence hold.
 *
 * Fail closed: when the real project's facts are incomplete (review-facts.ts `complete`) or the copy's
 * baseline can't be trusted (review-baseline.ts), every change is blocked `review-incomplete`; the review
 * never throws for either. Ignore rules are the union of the baseline and the current ones, and a change
 * at an ignored path is never applicable (see `classify`).
 */
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { readTreeFileNoFollow } from "../copy-read.js";
import { diffSandboxWorkspace } from "../manager.js";
import { canonicalKey } from "../canonical.js";
import { classifyChanges, REVIEW_FILE_MAX_BYTES } from "./flags.js";
import { reviewBaseline } from "./review-baseline.js";
import { realProjectFacts, realTargetOf } from "./review-facts.js";
import { projectRuns } from "./review-runs.js";
export { NO_PROJECT_RUNS } from "./review-runs.js";
/** The groups an apply may write, in card order. */
export const APPLICABLE_GROUPS = ["flagged", "code", "media"];
const sha256Of = (data) => createHash("sha256").update(data).digest("hex");
async function modeOf(root, rel) {
    const info = await lstat(path.join(root, ...rel.split("/"))).catch(() => undefined);
    return info === undefined ? null : info.mode;
}
async function gather(realRoot, realCopy, diff) {
    const read = (root) => readTreeFileNoFollow(root, diff.path, { maxBytes: REVIEW_FILE_MAX_BYTES });
    const deleted = diff.kind === "deleted";
    const [content, baseContent, copyMode, baseMode, real] = await Promise.all([
        deleted ? Promise.resolve(undefined) : read(realCopy),
        diff.kind === "added" ? Promise.resolve(undefined) : read(realRoot),
        deleted ? Promise.resolve(null) : modeOf(realCopy, diff.path),
        diff.kind === "added" ? Promise.resolve(null) : modeOf(realRoot, diff.path),
        realTargetOf(realRoot, diff.path),
    ]);
    const change = {
        path: diff.path,
        kind: diff.kind,
        copyType: deleted ? null : "file",
        sizeInCopy: deleted ? 0 : diff.bytes,
        copyMode,
        baseMode,
        real,
        // Absent content fails closed in the classifier (`too-large`).
        ...(content !== undefined ? { content } : {}),
        ...(baseContent !== undefined ? { baseContent } : {}),
    };
    return { change, diff, ...(content !== undefined ? { sha256: sha256Of(content) } : {}) };
}
/** An entry's group from its classifier verdict: block > any flag > media > code (J0 I2). Pure. */
export function applyGroupOf(kind, verdict) {
    if (kind === "deleted")
        return "deleted";
    if (verdict.block !== undefined)
        return "blocked";
    if (verdict.flags.length > 0)
        return "flagged";
    return verdict.media ? "media" : "code";
}
function entryOf(index, gathered, verdict) {
    const { diff } = gathered;
    return {
        index,
        path: diff.path,
        kind: diff.kind,
        bytes: diff.bytes,
        ...(gathered.sha256 !== undefined ? { sha256: gathered.sha256 } : {}),
        group: applyGroupOf(diff.kind, verdict),
        ...(verdict.block !== undefined ? { block: verdict.block } : {}),
        ...(verdict.collidesWith !== undefined ? { collidesWith: verdict.collidesWith } : {}),
        flags: verdict.flags,
        riskyLines: verdict.riskyLines,
    };
}
/**
 * Classifies gathered changes against the real project (one verdict each, in order). Ignore rules are the
 * union of the baseline and the current ones (FlagContext.isIgnored). A `modified` change at an ignored
 * path goes to the classifier as `added`: either copy-in never copied it (the AI wrote over a real ignored
 * file, `excluded-path` since its real target exists) or the walk no longer enters its folder, so its
 * facts are not all known. Either way it is blocked; the entry keeps its diff kind.
 */
function classify(gathered, facts, baseline, platform) {
    const fold = platform ?? process.platform;
    const isIgnored = (rel) => facts.isIgnored(rel) || (baseline.kind === "rules" && baseline.isIgnored(rel));
    const atIgnoredPath = (change) => change.kind === "modified" && (isIgnored(change.path) || isIgnored(canonicalKey(change.path, fold)));
    return classifyChanges(gathered.map((item) => (atIgnoredPath(item.change) ? { ...item.change, kind: "added" } : item.change)), {
        realListing: facts.listing,
        isIgnored,
        realFiles: facts.files,
        incomplete: !facts.complete || baseline.kind === "untrusted",
        ...(platform !== undefined ? { platform } : {}),
    });
}
/** Every change of the copy against the project, classified and grouped (§7.5 step 2), with the card's facts. */
export async function reviewSandbox(projectRoot, copyRoot, options = {}) {
    const [realRoot, realCopy] = await Promise.all([realpath(projectRoot), realpath(copyRoot)]);
    const diffs = (await diffSandboxWorkspace(realRoot, realCopy)).filter((diff) => options.only === undefined || options.only.has(diff.path));
    const [facts, baseline, gathered] = await Promise.all([
        realProjectFacts(realRoot, options.listingCap !== undefined ? { maxEntries: options.listingCap } : {}),
        reviewBaseline(realRoot, realCopy),
        Promise.all(diffs.map((diff) => gather(realRoot, realCopy, diff))),
    ]);
    const verdicts = classify(gathered, facts, baseline, options.platform);
    const entries = gathered.map((item, index) => {
        const verdict = verdicts[index];
        if (verdict === undefined)
            throw new Error("classifyChanges returned fewer verdicts than changes.");
        return entryOf(index, item, verdict);
    });
    return { entries, runs: projectRuns(facts.files, options.platform) };
}
/** Every change of the copy against the project, classified and grouped (§7.5 step 2). */
export async function reviewSandboxChanges(projectRoot, copyRoot, options = {}) {
    return (await reviewSandbox(projectRoot, copyRoot, options)).entries;
}
/** An entry the apply may write: not blocked, not deleted, and read (so it has a hash to check again). */
export const isApplicable = (entry) => APPLICABLE_GROUPS.includes(entry.group) && entry.sha256 !== undefined;
