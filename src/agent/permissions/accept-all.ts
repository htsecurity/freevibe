import type { Localized } from "../../catalog/schema.js";
import type { ToolContext } from "../types.js";
import type { ClassifiedCommand } from "./classify.js";

/**
 * Accept all («Aceptar todo», spec 2026-12-11) is on only for a host executor: the sandbox branch of
 * policy.ts never reads it, so no mode reaches the sandbox's auto-run. Read by policy.ts (commands) and by
 * web_fetch's host check (tools/web.ts). Pure.
 */
export function acceptsAllOnHost(context: Pick<ToolContext, "mode" | "executor">): boolean {
  return context.mode === "accept-all" && context.executor.kind === "host";
}

/** Why Accept all still asks for a command that is not red (the card shows red reasons itself). */
export const ACCEPT_ALL_REASONS = {
  unread: {
    es: "Aceptar todo pregunta: freevibe no puede leer todo lo que hará esta orden (texto pasado a una shell, o un argumento calculado como $VAR o $(…))",
    en: "Accept all asks: freevibe cannot read everything this command will do (text fed to a shell, or a computed argument such as $VAR or $(…))",
  },
  shell: {
    es: "Aceptar todo solo lee órdenes de bash y /bin/sh: con este shell pregunta",
    en: "Accept all only reads bash and /bin/sh commands: with this shell it asks",
  },
} as const satisfies Record<string, Localized>;

/** `classification` with the line that says why Accept all asks, when it asks for a visible command that is not red. */
export function withAcceptAllReason(classification: ClassifiedCommand): ClassifiedCommand {
  if (classification.level === "red" || classification.level === "auto" || classification.invisible) return classification;
  const reason = classification.trustedShell !== true ? ACCEPT_ALL_REASONS.shell : classification.unreadCode === true ? ACCEPT_ALL_REASONS.unread : undefined;
  return reason === undefined ? classification : { ...classification, reasons: [...classification.reasons, reason] };
}
