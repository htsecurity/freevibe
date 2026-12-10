/** The rows of /ajustes: every saved preference with the value it has now, so one screen shows it all. */
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { DEFAULT_STEP_CAP } from "../../agent/guards.js";
import { getLang } from "../../lib/lang.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { safeLabel } from "../../lib/sanitize.js";
import type { ChoiceOption } from "../../tui/screen.js";
import type { AppState } from "../app-state.js";
import { modeLabel } from "../views/footer.js";
import { effortLabel } from "../views/stats-panel.js";
import { STEP_COST_LABEL } from "./step-cost.js";
import { THEME_TITLE, themeLabel } from "./theme.js";

export type SettingKey = "mode" | "effort" | "steps" | "budget" | "cost" | "advisor" | "subtasks" | "net" | "context" | "thinking" | "ui" | "theme" | "shell" | "lang";

const VALUE_MAX = 60;
const onOff = (on: boolean): SafeText => (on ? ui({ en: "On", es: "Activado" }) : ui({ en: "Off", es: "Desactivado" }));
const automatic = (): SafeText => ui({ en: "Automatic", es: "Automático" });

function interfaceLabel(value: AppState["ui"]): SafeText {
  if (value === "plain") return ui({ en: "Simple text", es: "Texto simple" });
  return value === "rich" ? ui({ en: "Rich", es: "Completo" }) : ui({ en: "Automatic", es: "Automático" });
}

/** Where the preferences are saved, shown above the rows. */
export function settingsSavedLine(): SafeText {
  return ui({ en: "Saved in ~/.freevibe/app.json. Each row shows its value now.", es: "Se guarda en ~/.freevibe/app.json. Cada fila muestra su valor actual." });
}

/** One row per preference, each with its current value as the dim second line. */
export function settingsRows(state: AppState): readonly ChoiceOption<SettingKey>[] {
  return [
    { label: ui({ en: "Default mode", es: "Modo por defecto" }), value: "mode", detail: modeLabel(state.mode) },
    { label: ui({ en: "Effort", es: "Esfuerzo" }), value: "effort", detail: effortLabel(state.effort) },
    {
      label: ui({ en: "Step limit", es: "Límite de pasos" }), value: "steps",
      detail: state.stepCap === undefined ? uiFormat({ en: "{n} (default)", es: "{n} (por defecto)" }, { n: DEFAULT_STEP_CAP }) : uiFormat({ en: "{n}", es: "{n}" }, { n: state.stepCap }),
    },
    {
      label: ui({ en: "Spend cap", es: "Tope de gasto" }), value: "budget",
      detail: state.budgetUsd === undefined ? ui({ en: "None", es: "Sin tope" }) : safeLabel(formatUsd(state.budgetUsd), VALUE_MAX),
    },
    {
      label: STEP_COST_LABEL, value: "cost",
      detail: state.maxStepUsd === undefined ? ui({ en: "$0.50 (default)", es: "$0.50 (por defecto)" }) : safeLabel(formatUsd(state.maxStepUsd), VALUE_MAX),
    },
    { label: ui({ en: "Advisor", es: "Asesor" }), value: "advisor", detail: onOff(state.autoAdvisor) },
    { label: ui({ en: "Subtasks", es: "Subtareas" }), value: "subtasks", detail: onOff(state.autoSubtasks) },
    {
      label: ui({ en: "Sandbox network", es: "Red del sandbox" }), value: "net",
      detail: state.sandboxNetwork === "offline" ? ui({ en: "Offline", es: "Sin conexión" }) : ui({ en: "Online", es: "Con conexión" }),
    },
    {
      label: ui({ en: "Local context", es: "Contexto local" }), value: "context",
      detail: state.localNumCtx === undefined ? automatic() : uiFormat({ en: "{n} tokens", es: "{n} tokens" }, { n: state.localNumCtx }),
    },
    { label: ui({ en: "Local thinking", es: "Pensamiento local" }), value: "thinking", detail: onOff(state.thinking) },
    { label: ui({ en: "Screen mode (rich or simple text)", es: "Modo de pantalla (completo o texto simple)" }), value: "ui", detail: interfaceLabel(state.ui) },
    { label: ui(THEME_TITLE), value: "theme", detail: themeLabel(state.theme ?? "auto") },
    { label: ui({ en: "Shell executable", es: "Ejecutable de la shell" }), value: "shell", detail: state.shell === undefined ? automatic() : safeLabel(state.shell, VALUE_MAX) },
    { label: ui({ en: "Language", es: "Idioma" }), value: "lang", detail: getLang() === "es" ? ui({ en: "Español", es: "Español" }) : ui({ en: "English", es: "English" }) },
  ];
}
