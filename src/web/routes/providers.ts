/**
 * Proveedores (web spec §9.1, §9.4, §9.5): the rows, the custom API form and the connection test. The
 * custom form is the TUI's `/apis` → "API personalizada" with D23 from the shared schema; its optional
 * Comprobar probe is a keyed request that never follows a redirect (SC-25, probe.ts). A custom id or key
 * variable that a catalog provider already uses is refused, so the form can never overwrite a stored key.
 */
import { customRemoveCard } from "../../agent/service/cards-admin.js";
import { providersTestCard } from "../../agent/service/cards-confirm.js";
import { CUSTOM_BASE_URL_MESSAGES, customBaseUrlProblem, type CustomProviderConfig } from "../../lib/config.js";
import { toCatalogProvider } from "../../lib/runtime.js";
import { servedByOtherUserLocal } from "../../providers/local-owner.js";
import { LOCAL_OTHER_USER } from "../../providers/ollama.js";
import { probeProvider, probeVerdict } from "../../providers/probe.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { CustomSaved, ProviderRowWire, ProviderTestRun } from "../protocol-admin.js";
import { emptyBodySchema } from "../schemas.js";
import { customProviderBodySchema, PROVIDER_CUSTOM_PATH, providersTestBodySchema } from "../schemas-admin.js";
import { providerRows } from "../ops/providers.js";
import { buildCustomProvider } from "../ops/custom-provider.js";
import { customNameClash, customNameContext } from "../../providers/custom-names.js";
import { askThenRun, requireAdmin, TOO_MANY_KEY_CHECKS } from "./admin-common.js";
import type { AdminServices } from "../admin.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  unknown: { es: "No existe esa API personalizada.", en: "No such custom API." },
  checkFailed: { es: "La API no ha respondido bien ({r}). No la he guardado.", en: "The API did not answer well ({r}). It was not saved." },
  busy: { es: "Ya hay una prueba en marcha.", en: "A test is already running." },
} as const;

async function list({ res, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const [runtime, stored] = await Promise.all([admin.runtime(), admin.keyStore.storedNames()]);
  sendOk<readonly ProviderRowWire[]>(res, providerRows(runtime, stored));
}

/**
 * The probe of "Comprobar" (§9.4): the models list with the typed key, redirects refused (SC-25). A local API
 * whose loopback listener belongs to another user of this computer is refused first, so the key never reaches it (SC-24).
 */
async function checkCustom(admin: AdminServices, custom: CustomProviderConfig, key: string | undefined): Promise<void> {
  const provider = toCatalogProvider(custom, 0);
  if (await servedByOtherUserLocal(provider, admin.options.owner)) throw new PlaneError(409, "refused", LOCAL_OTHER_USER);
  const result = await probeProvider(provider, { baseUrl: provider.baseUrl, apiKey: key }, admin.options.fetchImpl !== undefined ? { fetchImpl: admin.options.fetchImpl } : {});
  if (probeVerdict(result) === "ok") return;
  const reason = admin.redact(result.error ?? (result.status !== undefined ? `HTTP ${result.status}` : "?")).slice(0, 200);
  const text = { es: COPY.checkFailed.es.replace("{r}", reason), en: COPY.checkFailed.en.replace("{r}", reason) };
  throw new PlaneError(422, "rejected", text, undefined, undefined, { verdict: probeVerdict(result), reason, attemptsLeft: 0 });
}


async function addCustom({ res, body, session, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const parsed = requireValid(customProviderBodySchema, body);
  if (parsed.key !== undefined) admin.learnSecrets([parsed.key]);
  const problem = customBaseUrlProblem(parsed.baseUrl, parsed.tier);
  if (problem !== undefined) throw new PlaneError(400, "invalid", CUSTOM_BASE_URL_MESSAGES[problem], ["baseUrl"]);
  const runtime = await admin.runtime();
  // S8-R2-10: a catalog provider's id or key variable, or another custom API's, is never taken over.
  const clash = customNameClash(parsed.name, parsed.key !== undefined, customNameContext(runtime.catalog, runtime.config.customProviders));
  if (clash !== undefined) throw new PlaneError(409, "refused", clash);
  const custom = buildCustomProvider(parsed);
  if (parsed.check === true) {
    // SC-22: Comprobar is a keyed probe, so it shares the 6 key checks a minute with Conectar.
    if (!admin.verifications.hit(session?.key ?? "")) throw new PlaneError(429, "rate-limit", TOO_MANY_KEY_CHECKS);
    await checkCustom(admin, custom, parsed.key);
  }
  if (parsed.key !== undefined && custom.keyEnv !== undefined) await admin.keyStore.saveCustom(custom.keyEnv, parsed.key);
  await admin.settings.updateConfig((current) => ({ ...current, customProviders: [...current.customProviders.filter((item) => item.id !== custom.id), custom] }));
  await services.audit.write("provider.custom.add", { provider: custom.id, tier: custom.tier });
  sendOk<CustomSaved>(res, { id: custom.id, restart: await admin.reload() });
}

async function removeCustom({ res, body, params, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  requireValid(emptyBodySchema, body);
  const id = params[0] ?? "";
  const config = await admin.settings.readConfig();
  const custom = config.customProviders.find((item) => item.id === id);
  if (custom === undefined) throw new PlaneError(404, "not-found", COPY.unknown);
  const withKey = custom.keyEnv !== undefined && (await admin.keyStore.storedNames()).has(custom.keyEnv);
  // S8-R2-04: it deletes the stored key too, so it asks first, as Quitar clave does.
  askThenRun(res, services, { kind: "confirm/key-remove", card: customRemoveCard(custom.name, withKey), action: "custom-remove", target: id }, async () => {
    await admin.settings.updateConfig((current) => ({ ...current, customProviders: current.customProviders.filter((item) => item.id !== id) }));
    if (custom.keyEnv !== undefined) await admin.keyStore.removeCustom(custom.keyEnv);
    await services.audit.write("provider.custom.remove", { provider: id });
    await admin.reload();
  });
}

/** §9.5: `confirm/provider-test` ("spends one request per provider"), then the run starts. */
async function startTest({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const parsed = requireValid(providersTestBodySchema, body);
  if (admin.tests.running()) throw new PlaneError(409, "busy", COPY.busy);
  askThenRun(res, services, { kind: "confirm/provider-test", card: providersTestCard(), action: "provider-test", target: parsed.provider ?? "all" }, async () => {
    if (admin.tests.running()) return;
    await services.audit.write("provider.test", { provider: parsed.provider ?? "all", chat: parsed.chat === true });
    const runtime = await admin.runtime();
    // The answer returns once the run has started; its rows are read from GET /providers/test.
    void admin.tests.start({
      runtime,
      chat: parsed.chat === true,
      redact: admin.redact,
      clock: admin.clock,
      ...(parsed.provider !== undefined ? { only: parsed.provider } : {}),
      ...(admin.options.fetchImpl !== undefined ? { fetchImpl: admin.options.fetchImpl } : {}),
    });
  });
}

async function testRun({ res, services }: RouteContext): Promise<void> {
  sendOk<ProviderTestRun>(res, requireAdmin(services).tests.current());
}

export const PROVIDER_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/providers", access: "session", handle: list },
  { method: "POST", path: "/app/api/providers/custom", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: addCustom },
  { method: "DELETE", path: PROVIDER_CUSTOM_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: removeCustom },
  { method: "POST", path: "/app/api/providers/test", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: startTest },
  { method: "GET", path: "/app/api/providers/test", access: "session", handle: testRun },
];
