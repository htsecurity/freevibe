/**
 * A `/slash` command typed in the browser (web spec D8, §2.7 `ui-open` and `card`): dispatchSlash decides
 * where each HELP_COMMANDS id goes (WEB_PARITY), and this runs it on the project's service:
 * - an action runs here (/nuevo, /continuar, /compactar, /init, /deshacer), with the TUI's words;
 * - `/modo <name>` applies through the service's one mode rule (Full on the host asks its consent), so
 *   typing it equals the composer menu; any other panel becomes `ui-open` with the typed argument;
 * - a card answers with an InfoCard (/seguridad, /loops, /salida, /estadisticas, /contexto);
 * - an argument a parser rejects, a terminal-only command and an unknown name answer one `info` line.
 * Panels, cards and actions of later slices (models, providers, sandbox…) still open as `ui-open`: the
 * page says plainly what is not there yet.
 */
import type { AgentService } from "../../agent/service/agent-service.js";
import { fill, type Localized } from "../../agent/service/card-spec.js";
import { ACCEPT_ALL_SANDBOX_REFUSAL } from "../../agent/service/copy.js";
import { TOOLS_COPY } from "../../agent/service/copy-tools.js";
import { contextCard, loopsCard, outputCard, securityCard, statsCard, type InfoCard } from "../../agent/service/info-cards.js";
import { HELP_COMMAND_IDS, type HelpCommandId } from "../../agent/service/parity.js";
import type { PanelId } from "../../agent/service/service-event.js";
import type { ClientRef } from "../../agent/service/prompt-broker.js";
import type { ResumeOutcome } from "../../agent/service/session-lifecycle.js";
import { INIT_PROMPT } from "../../agent/service/session-tools.js";
import { dispatchSlash } from "../../agent/service/slash-dispatch.js";
import type { ActionResult } from "../../agent/service/action-result.js";

/** What a typed command uses of the project's service (a test fakes only these, never the sandbox switch). */
export type SlashService = Pick<AgentService, "publish" | "compact" | "context" | "loops" | "output" | "security" | "setMode" | "stats" | "undo" | "undoPlan">;
import { suggestCommand } from "../../app/slash.js";

export const SLASH_COPY = {
  chatOnlyInit: { es: "Solo chat en esta carpeta: /init necesita un proyecto.", en: "Chat only in this folder: /init needs a project." },
  undoSandbox: { es: "En el sandbox los cambios se deshacen al no aplicarlos.", en: "In the sandbox, changes are undone by not applying them." },
  unknown: { es: "Comando desconocido {cmd}. Prueba /ayuda.", en: "Unknown command {cmd}. Try /help." },
  unknownSuggest: { es: "Comando desconocido {cmd}. ¿Quisiste decir {s}?", en: "Unknown command {cmd}. Did you mean {s}?" },
} as const satisfies Readonly<Record<string, Localized>>;

export interface WebSlashDeps {
  readonly chatOnly: boolean;
  readonly service: SlashService;
  /** A text turn (the driver's own, for /init). */
  readonly turn: (text: string, by: ClientRef) => Promise<void>;
  /** The driver's new and continue (they refresh what /state says about the session). */
  readonly newSession: () => Promise<ActionResult>;
  readonly continueLatest: () => Promise<ResumeOutcome>;
  /** The sending composer's id for this command, put on its `ui-open` (S6-R1-09). */
  readonly clientMsgId?: string;
}

const isHelpId = (name: string): name is HelpCommandId => (HELP_COMMAND_IDS as readonly string[]).includes(name);

/** The unknown-command line in both languages, each with its own language's suggestion. */
export function unknownCommand(name: string): Localized {
  const cmd = name.slice(0, 40);
  const line = (lang: "es" | "en"): string => {
    const suggestion = suggestCommand(name, lang);
    const template = suggestion === undefined ? SLASH_COPY.unknown : SLASH_COPY.unknownSuggest;
    return fill(template, { cmd, s: suggestion ?? "" })[lang];
  };
  return { es: line("es"), en: line("en") };
}

function cardFor(id: HelpCommandId, service: SlashService): InfoCard | undefined {
  switch (id) {
    case "/seguridad": return securityCard(service.security());
    case "/loops": return loopsCard(service.loops());
    case "/salida": return outputCard(service.output(), TOOLS_COPY.noOutput);
    case "/contexto": return contextCard(service.context());
    case "/estadisticas": {
      const stats = service.stats();
      return stats === undefined ? undefined : statsCard(stats);
    }
    default: return undefined;
  }
}

/** The words for a refused session action (busy, another freevibe window…), or undefined when it ran. */
function refusedWords(result: ActionResult | ResumeOutcome): Localized | undefined {
  if (result.status !== "refused") return undefined;
  if (result.code === "other-process") return TOOLS_COPY.otherProcess;
  return result.code === "busy" ? TOOLS_COPY.busy : undefined;
}

async function runAction(id: HelpCommandId, by: ClientRef, deps: WebSlashDeps): Promise<boolean> {
  const { service } = deps;
  const info = (text: Localized, tone: "ok" | "warn" | "error" = "warn"): void => service.publish({ type: "info", tone, text });
  switch (id) {
    case "/nuevo": {
      const words = refusedWords(await deps.newSession());
      if (words !== undefined) info(words);
      return true;
    }
    case "/continuar": {
      const outcome = await deps.continueLatest();
      if (outcome.status === "none") info(TOOLS_COPY.noEarlier, "ok");
      else {
        const words = refusedWords(outcome);
        if (words !== undefined) info(words);
      }
      return true;
    }
    case "/compactar": {
      const outcome = await service.compact();
      if (outcome.status === "compacted") info(fill(TOOLS_COPY.compacted, { before: outcome.beforeTokens, after: outcome.afterTokens }), "ok");
      else if (outcome.status === "failed") info(TOOLS_COPY.compactFailed, "error");
      else if (outcome.code === "busy") info(TOOLS_COPY.busy);
      return true;
    }
    case "/init":
      if (deps.chatOnly) info(SLASH_COPY.chatOnlyInit);
      else await deps.turn(INIT_PROMPT, by);
      return true;
    case "/deshacer": {
      const plan = await service.undoPlan();
      if (plan.status === "unavailable") info(plan.reason === "sandbox" ? SLASH_COPY.undoSandbox : TOOLS_COPY.noUndo, "ok");
      else {
        const result = await service.undo(plan.plan.id);
        const words = refusedWords(result);
        if (words !== undefined) info(words);
      }
      return true;
    }
    default:
      return false;
  }
}

/** Runs one typed `/name arg` (name already canonical when `known`). */
export async function runWebSlash(name: string, arg: string, known: boolean, by: ClientRef, deps: WebSlashDeps): Promise<void> {
  const { service } = deps;
  const uiOpen = (panel: PanelId, panelArg?: string): void => service.publish({
    type: "ui-open", panel, ...(panelArg !== undefined && panelArg !== "" ? { arg: panelArg } : {}), ...(deps.clientMsgId !== undefined ? { clientMsgId: deps.clientMsgId } : {}),
  });
  if (name === "/") return uiOpen("palette");
  if (!known || !isHelpId(name)) return service.publish({ type: "info", tone: "warn", text: unknownCommand(name) });
  const outcome = dispatchSlash(name, arg);
  switch (outcome.kind) {
    case "terminal-only":
    case "refused":
      return service.publish({ type: "info", tone: "warn", text: outcome.message });
    case "panel": {
      if (outcome.value !== undefined && "mode" in outcome.value) {
        const result = await service.setMode(outcome.value.mode, by, "slash");
        // The Modo menu shows its toast; a typed /modo says it on the log (review 2026-12-11).
        if (result.status === "refused" && result.code === "host-only") service.publish({ type: "info", tone: "warn", text: ACCEPT_ALL_SANDBOX_REFUSAL });
        return;
      }
      return uiOpen(name, arg.trim());
    }
    case "card": {
      const card = cardFor(name, service);
      return card === undefined ? uiOpen(name) : service.publish({ type: "card", card });
    }
    case "action":
      if (await runAction(name, by, deps)) return;
      return uiOpen(name, outcome.arg);
  }
}
