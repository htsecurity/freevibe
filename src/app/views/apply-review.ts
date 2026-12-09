import { entryReasons, SANDBOX_APPLY_COPY } from "../../agent/service/cards-sandbox.js";
import type { ApplyGroup, ApplyReviewEntry } from "../../agent/sandbox/review/apply-review.js";
import { fill, type Localized } from "../../agent/service/card-spec.js";
import type { ApplyReviewDetail } from "../../agent/service/sandbox-apply.js";
import { joinSafe, ui, type SafeText } from "../../lib/safe-text.js";
import { revealInvisible } from "../../lib/sanitize.js";
import { cardText, localized } from "./format.js";

/**
 * The TUI's lines for the sandbox apply review (web spec §7.5 step 3, F5), printed above the
 * `confirm/sandbox-apply` card: every blocked and flagged file with the classifier's reasons and its
 * risky lines, the first code files and media files (each with how many more), then the deletions (J0). Paths and risky lines are
 * the copy's text (untrusted): every invisible or control character is spelled out.
 */

/** Code and media files listed before "…and n more" (each group). */
export const REVIEW_NORMAL_PREVIEW = 40;
const PREVIEWED: ReadonlySet<ApplyGroup> = new Set<ApplyGroup>(["code", "media"]);

const KIND_MARK: Readonly<Record<ApplyReviewEntry["kind"], () => SafeText>> = {
  added: () => ui({ en: "+", es: "+" }),
  modified: () => ui({ en: "~", es: "~" }),
  deleted: () => ui({ en: "-", es: "-" }),
};

const HEADERS: Readonly<Record<ApplyGroup, Localized>> = {
  blocked: SANDBOX_APPLY_COPY.blocked,
  flagged: SANDBOX_APPLY_COPY.flagged,
  code: SANDBOX_APPLY_COPY.code,
  media: SANDBOX_APPLY_COPY.media,
  deleted: SANDBOX_APPLY_COPY.deleted,
};

function entryLine(entry: ApplyReviewEntry): SafeText {
  const reasons = entryReasons(entry).map((reason) => localized(reason));
  const head = joinSafe([ui({ en: "  ", es: "  " }), KIND_MARK[entry.kind](), ui({ en: " ", es: " " }), revealInvisible(entry.path)]);
  return reasons.length === 0 ? head : joinSafe([head, ui({ en: " — ", es: " — " }), joinSafe(reasons, ui({ en: "; ", es: "; " }))]);
}

const riskyLine = (line: string): SafeText => joinSafe([ui({ en: "      › ", es: "      › " }), revealInvisible(line)]);

function groupLines(entries: readonly ApplyReviewEntry[], group: ApplyGroup): SafeText[] {
  const members = entries.filter((entry) => entry.group === group);
  if (members.length === 0) return [];
  const header = cardText(fill(HEADERS[group], { n: members.length }));
  const shown = PREVIEWED.has(group) ? members.slice(0, REVIEW_NORMAL_PREVIEW) : members;
  const more = members.length - shown.length;
  return [
    header,
    ...shown.flatMap((entry) => [entryLine(entry), ...entry.riskyLines.map(riskyLine)]),
    ...(more > 0 ? [cardText(fill(SANDBOX_APPLY_COPY.moreNormal, { n: more }))] : []),
  ];
}

/** The review above the card: blocked, flagged (with risky lines), code and media (first 40 each), deleted. */
export function applyReviewLines(detail: ApplyReviewDetail): SafeText[] {
  return (["blocked", "flagged", "code", "media", "deleted"] as const).flatMap((group) => groupLines(detail.entries, group));
}
