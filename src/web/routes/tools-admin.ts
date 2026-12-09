/**
 * Herramientas (web spec §2.6 tools, §1.5 `confirm/configure-apply`, `confirm/ide-apply`): previews are
 * made and held on the server (ops/previews.ts); apply names a preview by id, asks, and then writes exactly
 * that plan once. A file changed since the preview stops the write (assertUnchangedSincePlan). The outcome
 * is read from `GET /tools/outcome/:previewId` until S5's event stream carries it.
 */
import { configureApplyCard, ideApplyCard } from "../../agent/service/cards-admin.js";
import { applyFiles, ConfigChangedError, isUnchanged } from "../../configure/apply.js";
import { EDITORS, isEditorId } from "../../configure/ide/editors.js";
import { machineContext } from "../../configure/run.js";
import type { UserConfig } from "../../lib/config.js";
import type { AdminServices } from "../admin.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { ApplyOutcomeWire, ConfigurePreview, IdePreview, ToolsCatalog } from "../protocol-admin.js";
import type { WireLocalized } from "../protocol.js";
import { configurePreviewBodySchema, idePreviewBodySchema, PREVIEW_OUTCOME_PATH, previewIdBodySchema } from "../schemas-admin.js";
import type { HeldPlan } from "../ops/previews.js";
import { configurePlan, configurePreviewOf, extensionFor, findConfigureTarget, idePlan, toolsCatalog } from "../ops/tools.js";
import { askThenRun, requireAdmin } from "./admin-common.js";
import type { PlaneServices, RouteContext, RouteSpec } from "./types.js";
import { spawn } from "node:child_process";
import type { SpawnPlan } from "../../configure/ide/editors.js";

const COPY = {
  unknownTool: { es: "No conozco esa herramienta.", en: "Unknown tool." },
  unknownEditor: { es: "No conozco ese editor o esa extensión.", en: "Unknown editor or extension." },
  expired: { es: "Esa vista previa ha caducado. Ábrela otra vez.", en: "That preview expired. Open it again." },
  nothing: { es: "No hay nada que escribir.", en: "There is nothing to write." },
  notInstallable: { es: "No he encontrado la línea de comandos del editor; sigue los pasos a mano.", en: "The editor's command line was not found; follow the steps by hand." },
  changed: { es: "El archivo ha cambiado desde la vista previa. No se ha escrito nada; ábrela otra vez.", en: "The file changed since the preview. Nothing was written; open it again." },
  failed: { es: "No se ha podido escribir la configuración: {r}", en: "Could not write the config: {r}" },
  installFailed: { es: "La instalación ha fallado (código {r}).", en: "The install failed (exit code {r})." },
} as const;

const withReason = (template: WireLocalized, reason: string): WireLocalized => ({ es: template.es.replace("{r}", reason), en: template.en.replace("{r}", reason) });

/** Runs the editor CLI without a shell and without a terminal (the daemon has none). */
export function runIdeInstallQuietly(plan: SpawnPlan): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(plan.command, plan.args, { stdio: "ignore", shell: false, env: { ...process.env, ...plan.env } });
    child.once("error", () => resolve(1));
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function catalog({ res, services }: RouteContext): Promise<void> {
  sendOk<ToolsCatalog>(res, toolsCatalog((await requireAdmin(services).runtime()).catalog));
}

const machineOf = (admin: AdminServices): ReturnType<typeof machineContext> => admin.options.machine ?? machineContext();

/** S8-R2-02: a plan points at the gateway serving this page (it may run on `serve --port`); config.port only when none listens. */
async function planConfig(admin: AdminServices): Promise<UserConfig> {
  const config = await admin.settings.readConfig();
  const gateway = admin.options.gateway?.();
  return gateway === undefined ? config : { ...config, port: gateway.port };
}

async function configurePreview({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const parsed = requireValid(configurePreviewBodySchema, body);
  const target = findConfigureTarget(parsed.tool);
  if (target === undefined) throw new PlaneError(404, "not-found", COPY.unknownTool);
  const plan = await configurePlan(target, machineOf(admin), await planConfig(admin), parsed.model ?? "coder", parsed.default === true);
  const previewId = admin.previews.hold({ kind: "configure", tool: target.id, toolName: target.name, plan });
  sendOk<ConfigurePreview>(res, configurePreviewOf(previewId, plan, admin.redact));
}

function heldPlan(admin: AdminServices, previewId: string, kind: HeldPlan["kind"]): HeldPlan {
  const held = admin.previews.peek(previewId);
  if (held === undefined || held.kind !== kind) throw new PlaneError(404, "not-found", COPY.expired);
  return held;
}

async function writeConfigure(admin: AdminServices, services: PlaneServices, previewId: string): Promise<void> {
  const held = admin.previews.take(previewId);
  if (held === undefined || held.kind !== "configure") return;
  admin.previews.setOutcome(previewId, { state: "pending" });
  try {
    const outcomes = await applyFiles(held.plan.files);
    admin.previews.setOutcome(previewId, { state: "done", files: outcomes.map((outcome) => ({ path: outcome.path, result: outcome.result })) });
    await services.audit.write("configure.apply", { tool: held.tool, files: outcomes.filter((outcome) => outcome.result !== "unchanged").length });
  } catch (error: unknown) {
    const reason = error instanceof ConfigChangedError ? COPY.changed : withReason(COPY.failed, admin.redact(error instanceof Error ? error.message : String(error)).slice(0, 200));
    admin.previews.setOutcome(previewId, { state: "failed", reason });
  }
}

async function configureApply({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const { previewId } = requireValid(previewIdBodySchema, body);
  const held = heldPlan(admin, previewId, "configure");
  if (held.kind !== "configure") return;
  const changed = held.plan.files.filter((file) => !isUnchanged(file)).length;
  if (held.plan.status !== "writes" || changed === 0) throw new PlaneError(409, "refused", COPY.nothing);
  askThenRun(res, services, { kind: "confirm/configure-apply", card: configureApplyCard(held.toolName, changed), action: "configure-apply", target: previewId }, () => writeConfigure(admin, services, previewId));
}

async function idePreview({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const parsed = requireValid(idePreviewBodySchema, body);
  const extension = extensionFor(parsed.extension);
  if (!isEditorId(parsed.editor) || extension === undefined) throw new PlaneError(404, "not-found", COPY.unknownEditor);
  const spec = EDITORS[parsed.editor];
  const plan = await idePlan(spec, extension, machineOf(admin), await planConfig(admin), admin.redact);
  const previewId = admin.previews.hold({ kind: "ide", editor: spec.id, editorName: spec.name, extensionName: extension.name, spawn: plan.spawn });
  sendOk<IdePreview>(res, { previewId, ...plan.preview });
}

async function installIde(admin: AdminServices, services: PlaneServices, previewId: string): Promise<void> {
  const held = admin.previews.take(previewId);
  if (held === undefined || held.kind !== "ide" || held.spawn === undefined) return;
  admin.previews.setOutcome(previewId, { state: "pending" });
  const code = await (admin.options.runIdeInstall ?? runIdeInstallQuietly)(held.spawn);
  await services.audit.write("ide.apply", { editor: held.editor, extension: held.extensionName, ok: code === 0 });
  const outcome: ApplyOutcomeWire = code === 0 ? { state: "done", files: [] } : { state: "failed", reason: withReason(COPY.installFailed, String(code)) };
  admin.previews.setOutcome(previewId, outcome);
}

async function ideApply({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const { previewId } = requireValid(previewIdBodySchema, body);
  const held = heldPlan(admin, previewId, "ide");
  if (held.kind !== "ide") return;
  if (held.spawn === undefined) throw new PlaneError(409, "refused", COPY.notInstallable);
  askThenRun(res, services, { kind: "confirm/ide-apply", card: ideApplyCard(held.extensionName, held.editorName), action: "ide-apply", target: previewId }, () => installIde(admin, services, previewId));
}

async function outcome({ res, params, services }: RouteContext): Promise<void> {
  const found = requireAdmin(services).previews.outcome(params[0] ?? "");
  if (found === undefined) throw new PlaneError(404, "not-found", COPY.expired);
  sendOk<ApplyOutcomeWire>(res, found);
}

export const TOOLS_ADMIN_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/tools/catalog", access: "session", handle: catalog },
  { method: "POST", path: "/app/api/tools/configure/preview", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: configurePreview },
  { method: "POST", path: "/app/api/tools/configure/apply", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: configureApply },
  { method: "POST", path: "/app/api/tools/ide/preview", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: idePreview },
  { method: "POST", path: "/app/api/tools/ide/apply", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: ideApply },
  { method: "GET", path: PREVIEW_OUTCOME_PATH, access: "session", handle: outcome },
];
