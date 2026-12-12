import { teamOn } from "../../agent/orchestrator/model-team.js";
import type { Provider } from "../../catalog/schema.js";
import type { Runtime } from "../../lib/runtime.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { openUrl as openInBrowser } from "../../lib/term.js";
import { readyProviders } from "../../providers/readiness.js";
import type { ChoiceOption, ChoicePrompt, Screen } from "../../tui/screen.js";
import { wrapText } from "../../tui/wrap.js";
import type { AppController } from "../controller.js";
import { label as safeLabel, localized, type ViewContext } from "../views/format.js";

/**
 * /privacidad: what each ready provider does with what you send (from the catalog's privacy
 * fields) and the ways to opt out: keep everything on Ollama, or open the provider's settings.
 */

/** The part of the app /privacidad uses, so tests can drive it with fakes. */
export type PrivacyApp = Pick<AppController, "commit" | "view" | "chooseModel"> & {
  readonly state: { readonly modelTeam: boolean };
  readonly screen: Pick<Screen, "choose">;
  readonly gateway: Pick<AppController["gateway"], "runtime" | "localInfo">;
};

export interface PrivacyDeps {
  readonly openUrl?: (url: string) => boolean | Promise<boolean>;
  /** Runs the local-model setup (/local) when Ollama has no tools model yet. */
  readonly onLocal: () => Promise<void>;
}

const LOCAL = "local";
const LOCAL_ROUTE = "freevibe/agent-local";
/** Account pages where the opt-out is a switch, not just a policy to read. */
const OPT_OUT_SETTINGS: Readonly<Record<string, string>> = {
  openrouter: "https://openrouter.ai/settings/privacy",
};
/** Catalog source URLs that are about data use rather than prices or limits. */
const DATA_POLICY_URL = /privacy|data-usage|data-use|logging|terms/iu;
const BOX_CHROME = 4;

type Training = Provider["privacy"]["trainsOnFreeTier"];

function verdict(training: Training, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  switch (training) {
    case "no": return style.green(ui({ en: "does not train on your data", es: "no entrena con tus datos" }));
    case "opt-out": return style.yellow(ui({ en: "may use your data · can be turned off", es: "puede usar tus datos · se puede desactivar" }));
    case "yes": return style.red(ui({ en: "uses your data on the free tier", es: "usa tus datos en el plan gratis" }));
    case "unknown": return style.dim(ui({ en: "not confirmed", es: "sin confirmar" }));
  }
}

export interface OptOut {
  /** settings: a switch in the account; policy: the data-use page; docs: only the API docs are known. */
  readonly kind: "settings" | "policy" | "docs";
  readonly url: string;
}

/** Where the user can opt out or read about data use; undefined when nothing needs doing. */
export function optOutFor(provider: Provider): OptOut | undefined {
  if (provider.kind === "local" || provider.privacy.trainsOnFreeTier === "no") return undefined;
  const settings = OPT_OUT_SETTINGS[provider.id];
  if (settings) return { kind: "settings", url: settings };
  const policy = provider.sources.find((url) => DATA_POLICY_URL.test(url));
  return policy ? { kind: "policy", url: policy } : { kind: "docs", url: provider.urls.docs };
}

function providerLines(provider: Provider, ctx: ViewContext): SafeText[] {
  const inner = Math.max(20, ctx.width - BOX_CHROME);
  const title = joinSafe([ctx.theme.style.bold(safeLabel(provider.name, 40)), ui({ en: " · ", es: " · " }), verdict(provider.privacy.trainsOnFreeTier, ctx)]);
  return [...wrapText(title, inner), ...wrapText(ctx.theme.style.dim(localized(provider.privacy.note, 400)), inner)];
}

function optOutOption(provider: Provider, optOut: OptOut): ChoiceOption<string | undefined> {
  const name = safeLabel(provider.name, 40);
  switch (optOut.kind) {
    case "settings": return { label: uiFormat({ en: "Open {p} privacy settings", es: "Abrir la privacidad de {p}" }, { p: name }), value: optOut.url, detail: ui({ en: "turn off providers that train on or keep your data", es: "desactiva los proveedores que entrenan con tus datos o los guardan" }) };
    case "policy": return { label: uiFormat({ en: "Read the {p} data policy", es: "Ver la política de datos de {p}" }, { p: name }), value: optOut.url };
    case "docs": return { label: uiFormat({ en: "Open the {p} docs", es: "Abrir la documentación de {p}" }, { p: name }), value: optOut.url, detail: ui({ en: "no data-policy page is listed for it", es: "no tengo su página de política de datos" }) };
  }
}

/** What «Usar solo Ollama» keeps here: the advisor and the subtasks exist only with the model team on. */
const LOCAL_ONLY_DETAIL = {
  single: {
    en: "requests to the AI stay on this computer; web search and web pages still use the internet",
    es: "las peticiones a la IA se quedan en este equipo; la búsqueda web y las páginas web siguen usando internet",
  },
  team: {
    en: "requests to the AI, the advisor's and subtasks' included, stay on this computer; web search and web pages still use the internet",
    es: "las peticiones a la IA, también las del asesor y las subtareas, se quedan en este equipo; la búsqueda web y las páginas web siguen usando internet",
  },
} as const;

/** The /privacidad card: one block per ready provider, then the opt-out actions. `team`: the model team is on. */
export function privacyPrompt(runtime: Runtime, ctx: ViewContext, team = false): ChoicePrompt<string | undefined> {
  const ready = readyProviders(runtime).filter((provider) => provider.kind !== "local");
  const body: SafeText[] = ready.length > 0
    ? ready.flatMap((provider) => providerLines(provider, ctx))
    : [ui({ en: "No cloud provider is connected: nothing you send leaves this computer.", es: "No hay proveedores en la nube conectados: nada de lo que envías sale de este equipo." })];
  const optOuts = ready.flatMap((provider) => {
    const optOut = optOutFor(provider);
    return optOut ? [optOutOption(provider, optOut)] : [];
  });
  const local: ChoiceOption<string | undefined> = {
    label: ctx.theme.style.green(ui({ en: "Use Ollama only", es: "Usar solo Ollama" })),
    value: LOCAL,
    detail: team ? ui(LOCAL_ONLY_DETAIL.team) : ui(LOCAL_ONLY_DETAIL.single),
  };
  return {
    title: ui({ en: "Privacy · who sees your code", es: "Privacidad · quién ve tu código" }),
    body,
    bodyWrap: "words",
    options: [local, ...optOuts, { label: ui({ en: "Close", es: "Cerrar" }), value: undefined }],
    initialIndex: 0,
    cancelValue: undefined,
    tone: "normal",
    hint: ui({ en: "↑↓ Enter · Esc close", es: "↑↓ Enter · Esc cerrar" }),
  };
}

export async function privacyCommand(app: PrivacyApp, deps: PrivacyDeps): Promise<void> {
  const choice = await app.screen.choose(privacyPrompt(app.gateway.runtime(), app.view(), teamOn(app.state)));
  if (choice === undefined) return;
  if (choice !== LOCAL) {
    await (deps.openUrl ?? openInBrowser)(choice);
    return;
  }
  if (app.gateway.localInfo()?.capabilities.includes("tools") === true) await app.chooseModel(LOCAL_ROUTE);
  else await deps.onLocal();
}
