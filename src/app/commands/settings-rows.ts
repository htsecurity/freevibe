/**
 * The rows of /ajustes: five basics on page 1 and "Avanzado…" with the rest (Equipo de modelos first), each
 * preference with the value it has now (spec 2026-12-11).
 */
import { allowedWithoutTeam, teamOn } from "../../agent/orchestrator/model-team.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { DEFAULT_STEP_CAP } from "../../agent/guards.js";
import { getLang } from "../../lib/lang.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { safeLabel } from "../../lib/sanitize.js";
import type { ChoiceOption } from "../../tui/screen.js";
import type { AppState } from "../app-state.js";
import { modeLabel } from "../views/footer.js";
import { modelName as displayName, unreachable, type ModelFacts } from "../views/format.js";
import { isAgentRoute, routeName } from "../views/model-picker.js";
import { effortLabel } from "../views/stats-panel.js";
import { STEP_COST_LABEL } from "./step-cost.js";
import { THEME_TITLE, themeLabel } from "./theme.js";

export type SettingKey = "model" | "team" | "mode" | "effort" | "steps" | "budget" | "cost" | "advisor" | "subtasks" | "net" | "context" | "thinking" | "ui" | "theme" | "shell" | "lang";

const VALUE_MAX = 60;
/** As long as the welcome's «Usando X» name. */
const MODEL_NAME_MAX = 40;
const onOff = (on: boolean): SafeText => (on ? ui({ en: "On", es: "Activado" }) : ui({ en: "Off", es: "Desactivado" }));
const automatic = (): SafeText => ui({ en: "Automatic", es: "Automático" });

function interfaceLabel(value: AppState["ui"]): SafeText {
  if (value === "plain") return ui({ en: "Simple text", es: "Texto simple" });
  return value === "rich" ? ui({ en: "Rich", es: "Completo" }) : ui({ en: "Automatic", es: "Automático" });
}

/** Page 1 of /ajustes, in this order; "Avanzado…" holds the rest. */
export const BASIC_SETTINGS: readonly SettingKey[] = ["model", "mode", "lang", "theme", "budget"];

/** The value of the page-1 "advanced" row: it opens page 2. */
export const ADVANCED_SETTINGS = "advanced";

/** A team setting with the team off keeps its saved value; its detail says when it applies. */
function teamSetting(state: AppState, on: boolean): SafeText {
  if (teamOn(state)) return onOff(on);
  return joinSafe([onOff(on), ui({ en: "applies with the model team", es: "se aplica con Equipo de modelos" })], ui({ en: " · ", es: " · " }));
}

/**
 * The Modelo row's value: the session's model by the name the welcome's «Usando X» line gives it (the API's display
 * name when known), a route by its name. With the team off a session never runs on a route other than Privado or the
 * local-only one, so a session held on one has no model yet (as /modelo's "actual" row).
 */
export function modelDetail(current: string, team: boolean, facts?: Pick<ModelFacts, "name">): SafeText {
  if (!team && !allowedWithoutTeam(current)) return ui({ en: "No model yet", es: "Sin modelo" });
  return isAgentRoute(current) ? routeName(current) : displayName(current, facts, MODEL_NAME_MAX);
}

function row(state: AppState, key: SettingKey): ChoiceOption<SettingKey> {
  switch (key) {
    // Its value is the session's model, which only the controller knows (index.ts fills it with modelDetail).
    case "model": return { label: ui({ en: "Model", es: "Modelo" }), value: "model" };
    case "mode": return { label: ui({ en: "Mode", es: "Modo" }), value: "mode", detail: modeLabel(state.mode) };
    case "lang": return { label: ui({ en: "Language", es: "Idioma" }), value: "lang", detail: getLang() === "es" ? ui({ en: "Español", es: "Español" }) : ui({ en: "English", es: "English" }) };
    case "theme": return { label: ui(THEME_TITLE), value: "theme", detail: themeLabel(state.theme ?? "auto") };
    case "budget": return {
      label: ui({ en: "Spend cap", es: "Tope de gasto" }), value: "budget",
      detail: state.budgetUsd === undefined ? ui({ en: "None", es: "Sin tope" }) : safeLabel(formatUsd(state.budgetUsd), VALUE_MAX),
    };
    case "team": return { label: ui({ en: "Model team", es: "Equipo de modelos" }), value: "team", detail: onOff(teamOn(state)) };
    case "effort": return { label: ui({ en: "Effort", es: "Esfuerzo" }), value: "effort", detail: effortLabel(state.effort) };
    case "steps": return {
      label: ui({ en: "Step limit", es: "Límite de pasos" }), value: "steps",
      detail: state.stepCap === undefined ? uiFormat({ en: "{n} (default)", es: "{n} (por defecto)" }, { n: DEFAULT_STEP_CAP }) : uiFormat({ en: "{n}", es: "{n}" }, { n: state.stepCap }),
    };
    case "cost": return {
      label: STEP_COST_LABEL, value: "cost",
      detail: state.maxStepUsd === undefined ? ui({ en: "$0.50 (default)", es: "$0.50 (por defecto)" }) : safeLabel(formatUsd(state.maxStepUsd), VALUE_MAX),
    };
    case "advisor": return { label: ui({ en: "Advisor", es: "Asesor" }), value: "advisor", detail: teamSetting(state, state.autoAdvisor) };
    case "subtasks": return { label: ui({ en: "Subtasks", es: "Subtareas" }), value: "subtasks", detail: teamSetting(state, state.autoSubtasks) };
    case "net": return {
      label: ui({ en: "Sandbox network", es: "Red del sandbox" }), value: "net",
      detail: state.sandboxNetwork === "offline" ? ui({ en: "Offline", es: "Sin conexión" }) : ui({ en: "Online", es: "Con conexión" }),
    };
    case "context": return {
      label: ui({ en: "Local context", es: "Contexto local" }), value: "context",
      detail: state.localNumCtx === undefined ? automatic() : uiFormat({ en: "{n} tokens", es: "{n} tokens" }, { n: state.localNumCtx }),
    };
    case "thinking": return { label: ui({ en: "Local thinking", es: "Pensamiento local" }), value: "thinking", detail: onOff(state.thinking) };
    case "ui": return { label: ui({ en: "Screen mode (rich or simple text)", es: "Modo de pantalla (completo o texto simple)" }), value: "ui", detail: interfaceLabel(state.ui) };
    case "shell": return { label: ui({ en: "Shell executable", es: "Ejecutable de la shell" }), value: "shell", detail: state.shell === undefined ? automatic() : safeLabel(state.shell, VALUE_MAX) };
    default: return unreachable(key);
  }
}

/** Page 2 (Avanzado…), Equipo de modelos first: every setting that is not a basic one. */
const ADVANCED_KEYS: readonly SettingKey[] = ["team", "effort", "steps", "cost", "advisor", "subtasks", "net", "context", "thinking", "ui", "shell"];

/** One row per preference, each with its current value as the dim second line; page 1 ends with "Avanzado…". */
export function settingsRows(state: AppState, page: "basic" | "advanced"): readonly ChoiceOption<SettingKey | typeof ADVANCED_SETTINGS>[] {
  if (page === "advanced") return ADVANCED_KEYS.map((key) => row(state, key));
  return [...BASIC_SETTINGS.map((key) => row(state, key)), { label: ui({ en: "Advanced…", es: "Avanzado…" }), value: ADVANCED_SETTINGS }];
}
