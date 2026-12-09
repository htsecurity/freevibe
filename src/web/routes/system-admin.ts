/**
 * Sistema (web spec §5.6): estado, diagnóstico (the checks of `freevibe doctor`), the activity log (the
 * last lines of the plane's audit file, redacted again on the way out), "Recargar claves" (§1.7 reload)
 * and "Apagar freevibe" behind `confirm/shutdown`: the confirmed action audits, then schedules the
 * injected stop (serve's own Ctrl+C path) after the answer is sent. It never calls process.exit itself.
 * Also the onboarding facts (§5.7).
 */
import { readFile } from "node:fs/promises";
import { shutdownCard } from "../../agent/service/cards-admin.js";
import type { Localized } from "../../catalog/schema.js";
import { doctorSections, type Check } from "../../commands/doctor.js";
import { stripControl, stripTerminal } from "../../lib/sanitize.js";
import { listOllamaModels } from "../../providers/ollama.js";
import { readyProviders } from "../../providers/readiness.js";
import type { AdminServices } from "../admin.js";
import { onboardingState } from "../ops/onboarding.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { AuditLineWire, DoctorSectionWire, OnboardingState, ReloadResult, SystemStatus } from "../protocol-admin.js";
import type { WireLocalized } from "../protocol.js";
import { emptyBodySchema } from "../schemas.js";
import { askThenRun, requireAdmin } from "./admin-common.js";
import type { RouteContext, RouteSpec } from "./types.js";

export const AUDIT_VIEW_LINES = 200;
/** Long enough for the answer to reach the page before the listener closes. */
export const SHUTDOWN_DELAY_MS = 300;
const OLLAMA_PROBE_MS = 1_500;

const COPY = {
  noShutdown: { es: "Este gateway no se puede apagar desde aquí.", en: "This gateway cannot be shut down from here." },
} as const;

async function status({ res, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const runtime = await admin.runtime();
  const gateway = admin.options.gateway?.();
  const models = runtime.catalog.providers.reduce((sum, provider) => sum + provider.models.length, 0);
  sendOk<SystemStatus>(res, {
    version: services.version,
    gateway: {
      port: gateway?.port ?? runtime.config.port,
      baseUrl: gateway?.baseUrl ?? `http://${runtime.config.host}:${runtime.config.port}/v1`,
      routes: runtime.catalog.routes.length,
      models,
      cooldowns: gateway?.cooldowns.active().length ?? 0,
    },
    providersReady: readyProviders(runtime).length,
    providersTotal: runtime.catalog.providers.length,
  });
}

const cleanText = (admin: AdminServices, text: string): string => stripControl(admin.redact(stripTerminal(text)));

const GATEWAY_HERE = { es: "Gateway funcionando (v{v}) en el puerto {p}", en: "Gateway running (v{v}) on port {p}" } as const;

/** Both languages of a check's text, cleaned and redacted; a text with one language has it in both. */
function bothTexts(admin: AdminServices, text: Localized | undefined, plain: string): WireLocalized {
  return { es: cleanText(admin, text?.es ?? plain), en: cleanText(admin, text?.en ?? plain) };
}

/** The doctor probes the configured port; the daemon answering this page is the gateway that runs. */
function gatewayLine(check: Check, port: number | undefined, version: string): Check {
  if (check.id !== "gateway" || port === undefined) return check;
  const fill = (text: string): string => text.replace("{v}", version).replace("{p}", String(port));
  return { status: "ok", label: fill(GATEWAY_HERE.en), labelText: { es: fill(GATEWAY_HERE.es), en: fill(GATEWAY_HERE.en) } };
}

async function doctor({ res, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const sections = admin.options.doctor !== undefined ? await admin.options.doctor() : await doctorSections({ commandCheck: false });
  const port = admin.options.gateway?.()?.port;
  sendOk<readonly DoctorSectionWire[]>(res, sections.map((section) => ({
    title: section.title,
    checks: section.checks.map((raw) => {
      const check = gatewayLine(raw, port, services.version);
      return {
        status: check.status,
        label: bothTexts(admin, check.labelText, check.label),
        ...(check.fix !== undefined ? { fix: bothTexts(admin, check.fixText, check.fix) } : {}),
      };
    }),
  })));
}

function auditLine(admin: AdminServices, line: string): AuditLineWire[] {
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null) return [];
    const { at, event, ...fields } = parsed as Record<string, unknown>;
    if (typeof at !== "number" || typeof event !== "string") return [];
    const clean = Object.entries(fields).flatMap(([key, value]): (readonly [string, string | number | boolean])[] => {
      if (typeof value === "string") return [[key, cleanText(admin, value)]];
      return typeof value === "number" || typeof value === "boolean" ? [[key, value]] : [];
    });
    return [{ at, event, fields: Object.fromEntries(clean) }];
  } catch {
    return [];
  }
}

async function audit({ res, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const file = admin.options.auditFile;
  const text = file !== undefined ? await readFile(file, "utf8").catch(() => "") : "";
  const lines = text.split("\n").filter((line) => line.trim() !== "").slice(-AUDIT_VIEW_LINES);
  sendOk<readonly AuditLineWire[]>(res, lines.flatMap((line) => auditLine(admin, line)).reverse());
}

async function reload({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  requireValid(emptyBodySchema, body);
  sendOk<ReloadResult>(res, { restart: await admin.reload() });
}

async function shutdown({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  requireValid(emptyBodySchema, body);
  const stop = admin.options.shutdown;
  if (stop === undefined) throw new PlaneError(409, "refused", COPY.noShutdown);
  askThenRun(res, services, { kind: "confirm/shutdown", card: shutdownCard(), action: "shutdown", target: "freevibe" }, async () => {
    await services.audit.write("shutdown", { from: "web" });
    await services.audit.flush();
    setTimeout(stop, SHUTDOWN_DELAY_MS).unref();
  });
}

async function onboarding({ res, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const [runtime, app] = await Promise.all([admin.runtime(), admin.settings.readApp()]);
  const ollama = admin.options.ollama !== undefined ? await admin.options.ollama() : await listOllamaModels({ timeoutMs: OLLAMA_PROBE_MS, ...(admin.options.owner !== undefined ? { owner: admin.options.owner } : {}) });
  sendOk<OnboardingState>(res, onboardingState(runtime, ollama, app.webOnboarded === true));
}

export const SYSTEM_ADMIN_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/system/status", access: "session", handle: status },
  { method: "GET", path: "/app/api/system/doctor", access: "session", handle: doctor },
  { method: "GET", path: "/app/api/system/audit", access: "session", handle: audit },
  { method: "POST", path: "/app/api/system/reload", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: reload },
  { method: "POST", path: "/app/api/system/shutdown", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: shutdown },
  { method: "GET", path: "/app/api/onboarding", access: "session", handle: onboarding },
];
