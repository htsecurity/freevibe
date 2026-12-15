/**
 * The words of the project page's live values, as message keys (web spec §5.2 composer controls, §5.3 turn
 * summary, owner rule §12): Modo (with the amber "Auto en tu ordenador" chip while Auto runs outside the
 * sandbox), Esfuerzo, Modelo ("Automático" on the automatic route) and where the agent runs. Only what the
 * snapshot says: an absent value stays undefined and the page shows a dash, never a default. Pure.
 */
import { modelTitle,owner } from "./work-model.js";
import type { MessageKey } from "../i18n-strings.js";
import type { EffortWire, PermissionModeWire, StatusWire, TurnSummaryWire } from "../../src/web/protocol.js";

/** Show the selected account once, keeping the provider and served model for other routes. */
export function originName(origin: { provider: string; served?: string; model: string }): string {
  const name = origin.served ?? origin.model;
  if (name === "account/claude" && origin.provider === "claude") return "Claude";
  if (name === "account/codex" && origin.provider === "codex") return "Codex";
  if(Object.hasOwn(owner,origin.provider)&&origin.provider!=="freevibe"){
    const provider=origin.provider as keyof typeof owner;
    const label=modelTitle({owner:provider,model:name});
    return label!==owner[provider]?label:owner[provider]+" › "+name;
  }
  return `${origin.provider} › ${name}`;
}

export const MODE_KEYS: Readonly<Record<PermissionModeWire, MessageKey>> = {
  ask: "modeAsk",
  "auto-edit": "modeAutoEdit",
  auto: "modeAuto",
  plan: "modePlan",
  full: "modeFull",
  "accept-all": "modeAcceptAll",
};

export const EFFORT_KEYS: Readonly<Record<EffortWire, MessageKey>> = { low: "effortLow", medium: "effortMedium", high: "effortHigh", max: "effortMax" };

/** The agent routes of the model picker (agent-routes.ts AGENT_ROUTES), by their picker names. */
export const ROUTE_KEYS: Readonly<Record<string, MessageKey>> = {
  "freevibe/agent": "modelAuto",
  "freevibe/agent-fast": "modelAutoFast",
  "freevibe/agent-reasoning": "modelAutoReasoning",
  "freevibe/agent-private": "modelPrivate",
  "freevibe/agent-local": "modelLocal",
};

export type ModelLabel = { readonly key: MessageKey } | { readonly text: string };

export interface Controls {
  readonly mode?: MessageKey;
  /** Auto outside the sandbox (D16): the amber chip. */
  readonly autoHost: boolean;
  readonly effort?: MessageKey;
  readonly model?: ModelLabel;
  readonly where?: MessageKey;
}

export function controlsOf(status: StatusWire | undefined): Controls {
  if (status === undefined) return { mode: undefined, autoHost: false, effort: undefined, model: undefined, where: undefined };
  const route = ROUTE_KEYS[status.model];
  return {
    mode: MODE_KEYS[status.mode],
    // Chat-only runs no command, so Auto there is not "on your computer" (S6-R1-05).
    autoHost: status.mode === "auto" && status.sandbox === undefined && status.chatOnly !== true,
    effort: status.effort !== undefined ? EFFORT_KEYS[status.effort] : undefined,
    // R2: the session holds a route it may not run with the team off; it has no model yet (the TUI's «Sin modelo»).
    model: status.noModel === true ? { key: "ctlNoModel" } : route !== undefined ? { key: route } : { text: status.model },
    where: status.sandbox === undefined ? "locHost" : status.sandbox === "online" ? "locSandboxOnline" : "locSandboxOffline",
  };
}

/** One piece of the summary line: a message (with variables) or the duration in ms. */
export type SummaryPart = readonly [MessageKey] | readonly [MessageKey, Readonly<Record<string, string | number>>] | readonly ["ms", number];

function counted(n: number, one: MessageKey, many: MessageKey): SummaryPart | undefined {
  if (n === 0) return undefined;
  return n === 1 ? [one] : [many, { n }];
}

function ending(stoppedBy: string | undefined): SummaryPart {
  if (stoppedBy === undefined || stoppedBy === "done") return ["summaryDone"];
  if (stoppedBy === "user") return ["summaryStopped"];
  if (stoppedBy === "error") return ["summaryError"];
  return ["summaryOther", { r: stoppedBy }];
}

/** "3 archivos · 7 peticiones · 42 s · terminado" (§5.3). */
export function summaryParts(summary: TurnSummaryWire): readonly SummaryPart[] {
  return [
    counted(summary.filesChanged.length, "summaryFile", "summaryFiles"),
    counted(summary.requests, "summaryRequest", "summaryRequests"),
    counted(summary.commandsRun, "summaryCommand", "summaryCommands"),
    ["ms", summary.ms] as const,
    ending(summary.stoppedBy),
  ].filter((part): part is SummaryPart => part !== undefined);
}
