/**
 * `/goal` and `/maxcost` parsing.
 *
 * One line can carry both: `/goal refactor the auth flow /maxcost 20`. The budget token is also
 * accepted bare (`maxcost 20`, `maxcost=20`, `presupuesto 20$`) so it can be typed on its own.
 * Everything left after removing the budget token is the goal text, untouched.
 */

export interface Objective {
  readonly goal?: string;
  readonly budgetUsd?: number;
}

export interface ParseResult {
  readonly objective: Objective;
  readonly error?: string;
}

const BUDGET_WORD = String.raw`(?:\/?(?:maxcost|max-cost|max_cost|budget|presupuesto|tope))`;
const BUDGET_RE = new RegExp(String.raw`(?:^|\s)${BUDGET_WORD}\s*(?:=|:)?\s*(\d+(?:[.,]\d{1,6})?)\s*(?:[$€]|usd|eur|d[oó]lares|euros)?(?=\s|$)`, "iu");

/** `/maxcost <n>`: the whole argument is the ceiling, with or without a currency symbol. */
export function parseBudgetOnly(raw: string): number | undefined {
  const match = /^[$€]?\s*(\d+(?:[.,]\d{1,6})?)\s*(?:[$€]|usd|eur|d[oó]lares|euros)?$/iu.exec(raw.trim());
  if (!match?.[1]) return undefined;
  const value = Number(match[1].replace(",", "."));
  return Number.isFinite(value) && value >= 0 && value <= 10_000 ? value : undefined;
}

export type MaxcostArg =
  | { readonly kind: "show" }
  | { readonly kind: "clear" }
  | { readonly kind: "set"; readonly usd: number }
  | { readonly kind: "error" };

/** `/maxcost off`: words that remove the ceiling. A literal 0 does not: it means free models only. */
const CLEAR_BUDGET_WORDS: ReadonlySet<string> = new Set(["off", "quitar", "ninguno", "no", "sin", "none", "clear"]);
/** `/goal borrar`: words that clear the saved goal. */
const CLEAR_GOAL_WORDS: ReadonlySet<string> = new Set(["borrar", "off", "clear", "quitar"]);

/** `/maxcost <arg>`: empty shows the ceiling, a clear word removes it, a number sets it (0: free models only). */
export function parseMaxcostArg(raw: string): MaxcostArg {
  const text = raw.trim().toLowerCase();
  if (text === "") return { kind: "show" };
  if (CLEAR_BUDGET_WORDS.has(text)) return { kind: "clear" };
  const usd = parseBudgetOnly(text);
  return usd === undefined ? { kind: "error" } : { kind: "set", usd };
}

/** True when the whole `/goal` argument is a clear word (`/goal borrar`). */
export function isGoalClear(raw: string): boolean {
  return CLEAR_GOAL_WORDS.has(raw.trim().toLowerCase());
}

export function parseObjective(raw: string): ParseResult {
  let text = raw.trim();
  let budgetUsd: number | undefined;

  const match = BUDGET_RE.exec(text);
  if (match) {
    const value = Number((match[1] ?? "").replace(",", "."));
    if (!Number.isFinite(value) || value < 0 || value > 10_000) {
      return { objective: {}, error: "budget" };
    }
    budgetUsd = value;
    text = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`;
  }

  // A lone `20$` / `20 €` with no budget word still means a ceiling.
  if (budgetUsd === undefined) {
    const money = /^(?:[$€]\s*(\d+(?:[.,]\d{1,6})?)|(\d+(?:[.,]\d{1,6})?)\s*(?:[$€]|usd|eur|d[oó]lares|euros))$/iu.exec(text);
    if (money) {
      const value = Number((money[1] ?? money[2] ?? "").replace(",", "."));
      if (Number.isFinite(value) && value >= 0 && value <= 10_000) return { objective: { budgetUsd: value } };
    }
  }

  const goal = text.replace(/\s+/gu, " ").trim();
  return {
    objective: {
      ...(goal !== "" && goal !== "goal" ? { goal } : {}),
      ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    },
  };
}
