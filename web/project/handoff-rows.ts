/**
 * The rows of the handoff card a resumed conversation ends with (P17, S6-R2-02): the objective, the files,
 * the last failure and how the last turn ended, in the terminal's words (src/app/views/handoff.ts
 * endedText), never the raw stop code. Invisible characters are spelled out, as on every card. Pure.
 */
import type { MessageKey } from "../i18n-strings.js";
import { revealText } from "./reveal.js";
import type { HandoffWire } from "./wire-tools.js";

type Translate = (key: MessageKey, vars?: Readonly<Record<string, string | number>>) => string;

/** The files the card names (the newest last). */
const SHOWN_FILES = 8;

/** One catalogue key per TurnSummary `stoppedBy` value. */
const ENDED: Readonly<Record<string, MessageKey>> = {
  done: "handoffEndDone",
  user: "handoffEndUser",
  error: "handoffEndError",
  "step-cap": "handoffEndStepCap",
  quota: "handoffEndQuota",
  requests: "handoffEndRequests",
  deadline: "handoffEndDeadline",
  stuck: "handoffEndStuck",
  "sandbox-lost": "handoffEndSandboxLost",
  budget: "handoffEndBudget",
};

/** How the turn ended in words; a code this page does not know yet is shown spelled out. */
function endedWords(ended: string, t: Translate): string {
  const key = Object.hasOwn(ENDED, ended) ? ENDED[ended] : undefined;
  return key !== undefined ? t(key) : revealText(ended);
}

export function handoffRows(handoff: HandoffWire, t: Translate): readonly string[] {
  const rows = [
    handoff.objective !== "" ? t("handoffObjective", { o: revealText(handoff.objective) }) : undefined,
    handoff.files.length > 0 ? t("handoffFiles", { f: handoff.files.slice(-SHOWN_FILES).map(revealText).join(", ") }) : undefined,
    handoff.failing !== undefined ? t("handoffFailing", { c: revealText(handoff.failing.command), e: revealText(handoff.failing.error) }) : undefined,
    t("handoffEnded", { e: endedWords(handoff.ended, t) }),
  ];
  return rows.filter((row): row is string => row !== undefined);
}
