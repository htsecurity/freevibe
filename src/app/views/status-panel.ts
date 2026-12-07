import type { PermissionMode } from "../../agent/types.js";
import type { FailureKind } from "../../gateway/retry.js";
import { EMPTY_SAFE, joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { textWidth } from "../../tui/width.js";
import { clock, dotted, failureText, heading, label, labelled, MAX_PATH, type ViewContext } from "./format.js";
import { modeLabel } from "./footer.js";

/**
 * `/estado` (spec §9): the embedded gateway (private port, routes, benches with their absolute
 * end time), the background daemon on 4141, folder, mode, shell, session and loaded instructions.
 */

export interface StatusModel {
  readonly gateway?: {
    readonly port: number;
    readonly routes: readonly string[];
    readonly benches: readonly { readonly key: string; readonly until: number; readonly reason: FailureKind }[];
  };
  readonly daemon: { readonly port: number; readonly running: boolean; readonly version?: string };
  readonly folder: string;
  readonly mode: PermissionMode;
  readonly shell: string;
  readonly sessionId: string;
  readonly instructions: readonly { readonly name: string; readonly bytes: number }[];
}

type RowName = "gateway" | "paused" | "daemon" | "folder" | "mode" | "shell" | "session" | "instructions";
const ROW_NAMES: readonly RowName[] = ["gateway", "paused", "daemon", "folder", "mode", "shell", "session", "instructions"];

function rowLabel(name: RowName): SafeText {
  switch (name) {
    case "gateway": return ui({ en: "App gateway", es: "Gateway de la app" });
    case "paused": return ui({ en: "Paused", es: "En pausa" });
    case "daemon": return ui({ en: "Background", es: "De fondo" });
    case "folder": return ui({ en: "Folder", es: "Carpeta" });
    case "mode": return ui({ en: "Mode", es: "Modo" });
    case "shell": return ui({ en: "Shell", es: "Shell" });
    case "session": return ui({ en: "Session", es: "Sesión" });
    case "instructions": return ui({ en: "Instructions", es: "Instrucciones" });
  }
}

/** The label column is as wide as the longest label plus two cells (labelled adds one). */
function labelWidth(): number {
  return Math.max(...ROW_NAMES.map((name) => textWidth(rowLabel(name)))) + 1;
}

function row(name: RowName | "", value: SafeText, ctx: ViewContext): SafeText[] {
  const text = name === "" ? EMPTY_SAFE : ctx.theme.style.textMuted(rowLabel(name));
  return labelled(text, value, labelWidth(), ctx);
}

function gatewayValue(model: StatusModel, ctx: ViewContext): SafeText {
  const gateway = model.gateway;
  if (!gateway) return ctx.theme.style.danger(ui({ en: "not running", es: "no está en marcha" }));
  const port = uiFormat({ en: "private port {p}", es: "puerto privado {p}" }, { p: gateway.port });
  const routes = uiFormat({ en: "routes: {r}", es: "rutas: {r}" }, { r: joinSafe(gateway.routes.map((route) => label(route, 60)), ui({ en: ", ", es: ", " })) });
  return dotted([ctx.theme.style.success(ui({ en: "running", es: "en marcha" })), port, routes]);
}

function benchLines(model: StatusModel, ctx: ViewContext): SafeText[] {
  const benches = model.gateway?.benches ?? [];
  if (benches.length === 0) return row("paused", ui({ en: "none", es: "ninguno" }), ctx);
  return benches.flatMap((bench, index) =>
    row(
      index === 0 ? "paused" : "",
      uiFormat({ en: "{k} until {t} ({r})", es: "{k} hasta las {t} ({r})" }, { k: label(bench.key, 80), t: clock(bench.until, ctx.timeZone), r: failureText(bench.reason) }),
      ctx,
    ),
  );
}

function daemonValue(model: StatusModel, ctx: ViewContext): SafeText {
  const { daemon } = model;
  const port = uiFormat({ en: "port {p}", es: "puerto {p}" }, { p: daemon.port });
  if (!daemon.running) return dotted([ctx.theme.style.textMuted(ui({ en: "not running (freevibe start)", es: "no está en marcha (freevibe start)" })), port]);
  const version = daemon.version !== undefined ? uiFormat({ en: "version {v}", es: "versión {v}" }, { v: label(daemon.version, 20) }) : undefined;
  return dotted([ctx.theme.style.success(ui({ en: "running", es: "en marcha" })), port, version]);
}

function instructionsValue(model: StatusModel): SafeText {
  if (model.instructions.length === 0) return ui({ en: "none", es: "ninguna" });
  return joinSafe(model.instructions.map((file) => uiFormat({ en: "{n} ({s} KB)", es: "{n} ({s} KB)" }, { n: label(file.name, 80), s: safeNumber(file.bytes / 1024, { maximumFractionDigits: 1 }) })), ui({ en: ", ", es: ", " }));
}

export function statusPanelLines(model: StatusModel, ctx: ViewContext): SafeText[] {
  return [
    ...heading(ui({ en: "Status", es: "Estado" }), ctx),
    ...row("gateway", gatewayValue(model, ctx), ctx),
    ...benchLines(model, ctx),
    ...row("daemon", daemonValue(model, ctx), ctx),
    ...row("folder", label(model.folder, MAX_PATH), ctx),
    ...row("mode", modeLabel(model.mode), ctx),
    ...row("shell", label(model.shell, 60), ctx),
    ...row("session", label(model.sessionId, 60), ctx),
    ...row("instructions", instructionsValue(model), ctx),
  ];
}
