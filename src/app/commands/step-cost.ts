/**
 * `/ajustes coste`: the step cost, USD one request to a premium model may cost (premium cost fix item 4).
 * The session window of a premium model is sized from it (session-window.ts premiumWindow).
 */
import { z } from "zod";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { DEFAULT_MAX_STEP_USD } from "../../agent/session-window.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { Screen } from "../../tui/screen.js";
import { MAX_STEP_USD, MIN_STEP_USD, updateAppState, type AppState } from "../app-state.js";
import { label } from "../views/format.js";

const usd = (amount: number): SafeText => label(formatUsd(amount), 16);

/** What the setting needs from the app (AppController has it). */
export interface StepCostApp {
  state: AppState;
  readonly screen: Pick<Screen, "readLine">;
  commit(...lines: readonly SafeText[]): void;
}

/** Digits with at most 2 decimals after `.` or `,`: no hex, binary, exponent or bare-dot forms. */
const PLAIN_AMOUNT = /^\d+(?:[.,]\d{1,2})?$/u;
/** One currency sign, before or after the amount (`$2`, `2 $`, `0,50 €`): one match, so a second sign stays and fails. */
const CURRENCY_SIGN = /^[$€]\s*(.*)$|^(.*?)\s*[$€]$/u;

function withoutSign(text: string): string {
  const match = CURRENCY_SIGN.exec(text);
  return match === null ? text : (match[1] ?? match[2] ?? "");
}

const stepCostSchema = z.string().regex(PLAIN_AMOUNT).transform((text) => Number(text.replace(",", "."))).pipe(z.number().finite().min(MIN_STEP_USD).max(MAX_STEP_USD));

/** A step cost typed by the user (`0,50`, `1.5`, `$2`, `2 €`), or undefined when it is not a plain amount in range. */
export function parseStepCost(text: string): number | undefined {
  const parsed = stepCostSchema.safeParse(withoutSign(text.trim()));
  return parsed.success ? parsed.data : undefined;
}

/** Shows the current value and saves a new one (from `arg`, else asked for). */
export async function stepCostSetting(app: StepCostApp, arg: string): Promise<void> {
  const current = usd(app.state.maxStepUsd ?? DEFAULT_MAX_STEP_USD);
  const typed = arg || await app.screen.readLine(uiFormat(
    { en: "USD a premium-model request may cost (now {c}). freevibe sends less context to stay under it:", es: "Dólares que puede costar una petición a un modelo premium (ahora {c}). freevibe envía menos contexto para no pasarse:" },
    { c: current },
  ));
  if (!typed) return;
  const value = parseStepCost(typed);
  if (value === undefined) {
    app.commit(uiFormat({ en: "Enter an amount between {min} and {max}, e.g. 0.50.", es: "Introduce una cantidad entre {min} y {max}, por ejemplo 0,50." }, { min: usd(MIN_STEP_USD), max: usd(MAX_STEP_USD) }));
    return;
  }
  app.state = await updateAppState((state) => ({ ...state, maxStepUsd: value }));
  app.commit(uiFormat({
    en: "Premium requests now aim at about {c} each with the cache; those that trim old messages or summarize cost more.",
    es: "Cada petición a un modelo premium apunta ahora a unos {c} con la caché; las que recortan mensajes antiguos o resumen cuestan más.",
  }, { c: usd(value) }));
}

export const STEP_COST_LABEL = ui({ en: "Cost per premium request", es: "Coste por petición premium" });
