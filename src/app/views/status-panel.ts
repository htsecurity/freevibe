import type { PermissionMode } from "../../agent/types.js";
import type { FailureKind } from "../../gateway/retry.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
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

const LABEL_WIDTH = 15;

function gatewayValue(model: StatusModel, ctx: ViewContext): SafeText {
  const gateway = model.gateway;
  if (!gateway) return ctx.theme.style.red(ui({ en: "not running", es: "no está en marcha" }));
  const port = uiFormat({ en: "private port {p}", es: "puerto privado {p}" }, { p: gateway.port });
  const routes = uiFormat({ en: "routes: {r}", es: "rutas: {r}" }, { r: joinSafe(gateway.routes.map((route) => label(route, 60)), ui({ en: ", ", es: ", " })) });
  return dotted([ctx.theme.style.green(ui({ en: "running", es: "en marcha" })), port, routes]);
}

function benchLines(model: StatusModel, ctx: ViewContext): SafeText[] {
  const benches = model.gateway?.benches ?? [];
  if (benches.length === 0) return labelled(ui({ en: "Paused", es: "En pausa" }), ui({ en: "none", es: "ninguno" }), LABEL_WIDTH, ctx);
  return benches.flatMap((bench, index) =>
    labelled(
      index === 0 ? ui({ en: "Paused", es: "En pausa" }) : ui({ en: "", es: "" }),
      uiFormat({ en: "{k} until {t} ({r})", es: "{k} hasta las {t} ({r})" }, { k: label(bench.key, 80), t: clock(bench.until, ctx.timeZone), r: failureText(bench.reason) }),
      LABEL_WIDTH,
      ctx,
    ),
  );
}

function daemonValue(model: StatusModel, ctx: ViewContext): SafeText {
  const { daemon } = model;
  const port = uiFormat({ en: "port {p}", es: "puerto {p}" }, { p: daemon.port });
  if (!daemon.running) return dotted([ctx.theme.style.dim(ui({ en: "not running (freevibe start)", es: "no está en marcha (freevibe start)" })), port]);
  const version = daemon.version !== undefined ? uiFormat({ en: "version {v}", es: "versión {v}" }, { v: label(daemon.version, 20) }) : undefined;
  return dotted([ctx.theme.style.green(ui({ en: "running", es: "en marcha" })), port, version]);
}

function instructionsValue(model: StatusModel): SafeText {
  if (model.instructions.length === 0) return ui({ en: "none", es: "ninguna" });
  return joinSafe(model.instructions.map((file) => uiFormat({ en: "{n} ({s} KB)", es: "{n} ({s} KB)" }, { n: label(file.name, 80), s: safeNumber(file.bytes / 1024, { maximumFractionDigits: 1 }) })), ui({ en: ", ", es: ", " }));
}

export function statusPanelLines(model: StatusModel, ctx: ViewContext): SafeText[] {
  const row = (name: SafeText, value: SafeText): SafeText[] => labelled(name, value, LABEL_WIDTH, ctx);
  return [
    ...heading(ui({ en: "Status", es: "Estado" }), ctx),
    ...row(ui({ en: "App gateway", es: "Gateway de la app" }), gatewayValue(model, ctx)),
    ...benchLines(model, ctx),
    ...row(ui({ en: "Background", es: "De fondo" }), daemonValue(model, ctx)),
    ...row(ui({ en: "Folder", es: "Carpeta" }), label(model.folder, MAX_PATH)),
    ...row(ui({ en: "Mode", es: "Modo" }), modeLabel(model.mode)),
    ...row(ui({ en: "Shell", es: "Shell" }), label(model.shell, 60)),
    ...row(ui({ en: "Session", es: "Sesión" }), label(model.sessionId, 60)),
    ...row(ui({ en: "Instructions", es: "Instrucciones" }), instructionsValue(model)),
  ];
}
