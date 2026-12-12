import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import type { PrivacyClass } from "../../usage/types.js";
import { AGENT_ROUTES, isAgentRoute, type AgentRoute } from "../../agent/gateway/agent-routes.js";
import { count, dotted, label, MAX_MODEL, privacyBadge, unreachable, type ViewContext } from "./format.js";

/**
 * `/modelo` in a plain terminal (spec §9, §2.3; 2026-12-11): the agent routes first when the model team
 * is on, then `provider/model` rows from ready providers and the usable local models, tools-tagged first,
 * others marked `herramientas sin confirmar`. Each row shows privacy, key state and the last latency.
 */

export { AGENT_ROUTES, isAgentRoute, type AgentRoute } from "../../agent/gateway/agent-routes.js";

/** The name a person sees for a route (welcome header, footer before the first answer). */
export function routeName(route: AgentRoute): SafeText {
  switch (route) {
    case "freevibe/agent":
      return ui({ en: "automatic", es: "automático" });
    case "freevibe/agent-fast":
      return ui({ en: "fast", es: "rápido" });
    case "freevibe/agent-reasoning":
      return ui({ en: "reasoning", es: "razonamiento" });
    case "freevibe/agent-private":
      return ui({ en: "Private", es: "Privado" });
    case "freevibe/agent-local":
      return ui({ en: "local only", es: "solo local" });
    default:
      return unreachable(route);
  }
}

/** A route's name, or the `provider/model` id the user pinned. */
export function modelName(model: string): SafeText {
  return isAgentRoute(model) ? routeName(model) : label(model, MAX_MODEL);
}

function routeDetail(route: AgentRoute): SafeText {
  switch (route) {
    case "freevibe/agent":
      return ui({ en: "recommended: the best free model that is ready, with automatic fallback", es: "recomendado: el mejor modelo gratis que esté listo, y cambia solo si falla" });
    case "freevibe/agent-fast":
      return ui({ en: "fast answers first", es: "primero respuestas rápidas" });
    case "freevibe/agent-reasoning":
      return ui({ en: "models that reason more (slower)", es: "modelos que razonan más (más lentos)" });
    case "freevibe/agent-private":
      return ui({ en: "your local model and providers that don't train on your data", es: "tu modelo local y proveedores que no entrenan con tus datos" });
    case "freevibe/agent-local":
      return ui({ en: "only Ollama on this computer", es: "solo Ollama en este ordenador" });
    default:
      return unreachable(route);
  }
}

export interface PickerModel {
  readonly provider: string;
  readonly model: string;
  /** The catalog tags it with `tools`. */
  readonly tools: boolean;
  readonly privacy: PrivacyClass;
  /** "key" a key is set; "keyless" works without one; "local" on this computer. */
  readonly keyState: "key" | "keyless" | "local";
  readonly lastLatencyMs?: number;
}

export interface ModelPickerInput {
  /** The current choice (a route alias or provider/model). */
  readonly current: string;
  readonly models: readonly PickerModel[];
  /**
   * The routes to list (spec 2026-12-11): with the model team on, the routes that can run (Solo local only
   * when its local model can be used); with it off none, except the current one. Default: every route.
   */
  readonly routes?: readonly AgentRoute[];
}

function keyText(state: PickerModel["keyState"]): SafeText {
  switch (state) {
    case "key":
      return ui({ en: "your key", es: "tu clave" });
    case "keyless":
      return ui({ en: "no key needed", es: "sin clave" });
    case "local":
      return ui({ en: "on your computer", es: "en tu ordenador" });
    default:
      return unreachable(state);
  }
}

function modelOption(item: PickerModel, ctx: ViewContext): ChoiceOption<string> {
  const id = `${item.provider}/${item.model}`;
  const latency = item.lastLatencyMs !== undefined ? uiFormat({ en: "last {n} ms", es: "última {n} ms" }, { n: count(item.lastLatencyMs) }) : undefined;
  const tools = item.tools ? undefined : ctx.theme.style.yellow(ui({ en: "tools unconfirmed", es: "herramientas sin confirmar" }));
  return { label: label(id, MAX_MODEL), value: id, detail: dotted([privacyBadge(item.privacy, ctx.theme), keyText(item.keyState), latency, tools]) };
}

export function modelPickerPrompt(input: ModelPickerInput, ctx: ViewContext): ChoicePrompt<string | undefined> {
  const current = ui({ en: " (current)", es: " (actual)" });
  const routes = (input.routes ?? AGENT_ROUTES).map((route): ChoiceOption<string | undefined> => ({
    label: route === input.current ? joinSafe([routeName(route), current]) : routeName(route),
    value: route,
    detail: routeDetail(route),
  }));
  const sorted = [...input.models].sort((a, b) => Number(b.tools) - Number(a.tools));
  const models = sorted.map((item): ChoiceOption<string | undefined> => {
    const option = modelOption(item, ctx);
    return option.value === input.current ? { ...option, label: joinSafe([option.label, current]) } : option;
  });
  const all = [...routes, ...models];
  const index = all.findIndex((option) => option.value === input.current);
  return {
    title: ui({ en: "Model", es: "Modelo" }),
    body: [ui({ en: "Saved for this project.", es: "Se guarda para este proyecto." })],
    options: all,
    initialIndex: Math.max(0, index),
    cancelValue: undefined,
    tone: "normal",
    hint: ui({ en: "↑↓ Enter · Esc = keep the current one", es: "↑↓ Enter · Esc = dejar el actual" }),
  };
}
