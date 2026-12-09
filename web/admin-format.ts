/**
 * Text of the S8 pages that is built from server facts, pure so it can be tested in both languages:
 * the saved-key note with its latency and OpenRouter credit (§9.2 step 4, the TUI's savedLines /
 * creditLines) and Probar verdicts. Usage meters live in usage-format.ts (S8-R2-01).
 */
import type { ConsentSwitchWire, KeyCreditWire, KeySaved } from "../src/web/protocol-admin.js";
import type { MessageKey } from "./i18n-strings.js";

export type Translate = (key: MessageKey, vars?: Readonly<Record<string, string | number>>) => string;

const VERDICT_KEYS: Readonly<Record<string, MessageKey>> = {
  ok: "verdictOk", rejected: "verdictRejected", unreachable: "verdictUnreachable", error: "verdictError", rate_limited: "verdictLimited",
};

/** §9.5: ok, limitado, rechazada, error (an unknown verdict reads as an error). */
export function verdictKey(verdict: string): MessageKey {
  return VERDICT_KEYS[verdict] ?? "verdictError";
}

function usd(amount: number): string {
  if (amount <= 0) return "$0.00";
  return amount < 0.01 ? "<$0.01" : `$${amount.toFixed(2)}`;
}

function balanceText(credit: KeyCreditWire, t: Translate): string | undefined {
  if (typeof credit.remainingUsd === "number" && typeof credit.limitUsd === "number") return t("creditBalance", { r: usd(credit.remainingUsd), l: usd(credit.limitUsd) });
  return credit.limitUsd === null ? t("creditNoLimit") : undefined;
}

/** OpenRouter's key credit, as the TUI's creditLines says it. */
export function creditTexts(credit: KeyCreditWire, t: Translate): readonly string[] {
  const spent = credit.usageUsd !== undefined ? usd(credit.usageUsd) : undefined;
  const balance = balanceText(credit, t);
  const withSpent = balance !== undefined && spent !== undefined ? t("creditSpentAfter", { b: balance, s: spent }) : balance;
  const first = withSpent ?? (spent !== undefined ? t("creditSpent", { s: spent }) : undefined);
  return [...(first !== undefined ? [first] : []), ...(credit.isFreeTier === true ? [t("creditFreeTier")] : [])];
}

const sentence = (text: string): string => (/[.!?]$/u.test(text) ? text : `${text}.`);

/** §8.4 step 5 (J2): what the model switch bound to the dialog's consentId did. */
const CONSENT_KEYS: Readonly<Record<ConsentSwitchWire, MessageKey>> = {
  switched: "keyConsentSwitched", expired: "keyConsentExpired", unavailable: "keyConsentUnavailable",
};

/** The note after a saved key: verified with its latency and credit, accepted but unproven, or unreachable. */
export function savedKeyText(name: string, saved: KeySaved, t: Translate): string {
  const head = saved.verdict === "ok" && saved.proven
    ? [t("keySavedVerified", { p: name, ms: saved.ms }), ...(saved.credit !== undefined ? creditTexts(saved.credit, t).map(sentence) : [])]
    : [saved.verdict === "ok" ? t("keySavedOpenList", { p: name }) : t("keyDialogSavedUnproven", { p: name })];
  return [...head, ...(saved.consent !== undefined ? [t(CONSENT_KEYS[saved.consent])] : []), ...(saved.restart === "after-turn" ? [t("keySavedLater")] : [])].join(" ");
}
