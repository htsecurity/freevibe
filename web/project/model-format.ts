/**
 * Prices as the model picker and the settings pages show them: `$1,50` in es, `$1.50` in en, "gratis" for
 * a free model and `~` in front of a guessed price; amounts of money (spend, caps, totals) as the TUI prints
 * them. The one USD formatter of the web client. Pure apart from the page language.
 */
import { lang, t } from "../i18n.js";

const CENT = 0.01;

/** `1.50` reads `1,50` in es. */
function decimal(text: string): string {
  return lang() === "es" ? text.replace(".", ",") : text;
}

/** A price per million tokens (`$0,075`): three decimals under $1, so a real price never reads as zero. */
export function usd(value: number): string {
  return `$${decimal(value >= 1 || value === 0 ? value.toFixed(2) : value.toFixed(3))}`;
}

/**
 * Money spent, a cap, a plan's total (S7-R2-10): as the TUI's formatUsd (pricing.ts), `$0,00` for nothing,
 * `<$0,01` below one cent and two decimals otherwise, so a sub-cent spend never reads as zero.
 */
export function spendUsd(value: number): string {
  if (value <= 0) return `$${decimal("0.00")}`;
  if (value < CENT) return `<$${decimal("0.01")}`;
  return `$${decimal(value.toFixed(2))}`;
}

export function priceLabel(free: boolean, inPer1M: number, outPer1M: number, guessed = false): string {
  if (free) return t("pickFreeTag");
  return `${guessed ? "~" : ""}${t("pickPerM", { in: usd(inPer1M), out: usd(outPer1M) })}`;
}
