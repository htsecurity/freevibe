/**
 * Keys from the web (web spec §9.2, §9.3, D19, SC-12, SC-22): `POST /providers/:id/key` checks the
 * typed values and saves them only when the provider accepts them or cannot be reached (the TUI rule).
 * Every submitted value joins the plane's redactor before anything else runs, so no answer, log, audit
 * line or error carries it, even when the verifier echoes it. Six verifications a minute per app session;
 * three rejected attempts end a dialog (key-attempts.ts). A `consentId` from S7's "Conectar OpenRouter y
 * activar" is consumed only after a save, so a rejected key never burns it.
 */
import { keyRemoveCard } from "../../agent/service/cards-confirm.js";
import type { Provider } from "../../catalog/schema.js";
import { providerEnvNames } from "../../gateway/targets.js";
import { redactSecrets } from "../../lib/keys.js";
import type { Runtime } from "../../lib/runtime.js";
import { verifyProviderKey, type KeyCheck } from "../../providers/key-check.js";
import type { ProviderAccess } from "../../providers/probe.js";
import { keyReachesOtherUser } from "../../providers/local-owner.js";
import { LOCAL_OTHER_USER } from "../../providers/ollama.js";
import { accessFromValues, keyPatternMatches, plausibleKey } from "../../providers/onboard.js";
import type { AdminServices } from "../admin.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { ConsentSwitchWire, KeySaved } from "../protocol-admin.js";
import { emptyBodySchema } from "../schemas.js";
import { PROVIDER_KEY_PATH, providerKeyBodySchema, type ProviderKeyBody } from "../schemas-admin.js";
import { askThenRun, requireAdmin, TOO_MANY_KEY_CHECKS } from "./admin-common.js";
import type { RouteContext, RouteSpec } from "./types.js";

const OPENROUTER = "openrouter";

const COPY = {
  unknown: { es: "No conozco ese proveedor.", en: "Unknown provider." },
  local: { es: "La IA local se configura en Ajustes › IA local.", en: "Local AI is set up in Settings › Local AI." },
  keyless: { es: "Este proveedor funciona sin clave.", en: "This provider works without a key." },
  fields: { es: "Faltan datos o sobra alguno para este proveedor.", en: "Some values are missing or not for this provider." },
  format: { es: "Eso no parece una clave de {p}. Copia la clave entera de la página y pégala otra vez.", en: "That does not look like a {p} key. Copy the whole key from the page and paste it again." },
  attempts: { es: "Has probado 3 claves. Espera unos minutos antes de probar otra.", en: "You tried 3 keys. Wait a few minutes before trying another." },
  rejected: { es: "✗ {p} ha rechazado esa clave ({r}). No la he guardado.", en: "✗ {p} rejected that key ({r}). It was not saved." },
  error: { es: "✗ No he podido comprobar la clave: {r}. No la he guardado.", en: "✗ Could not check the key: {r}. It was not saved." },
  fromEnv: { es: "La clave viene de una variable de entorno; quítala de tu terminal.", en: "The key comes from an environment variable; remove it from your shell." },
  noKey: { es: "No hay ninguna clave guardada para este proveedor.", en: "No key is stored for this provider." },
} as const;

const fillText = (template: { readonly es: string; readonly en: string }, values: Readonly<Record<string, string>>): { es: string; en: string } => {
  const one = (text: string): string => text.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
  return { es: one(template.es), en: one(template.en) };
};

async function providerFor(admin: AdminServices, id: string): Promise<{ provider: Provider; runtime: Runtime }> {
  const runtime = await admin.runtime();
  const provider = runtime.catalog.providers.find((item) => item.id === id);
  if (provider === undefined) throw new PlaneError(404, "not-found", COPY.unknown);
  return { provider, runtime };
}

/** The values must be exactly the provider's key and its extra settings (§2.10 ProviderKeyBody). */
function checkNames(provider: Provider & { keyEnv: string }, values: ProviderKeyBody["values"]): void {
  const allowed = new Set(providerEnvNames(provider));
  const names = Object.keys(values);
  const required = [provider.keyEnv, ...provider.extraEnv.map((extra) => extra.name)];
  if (names.some((name) => !allowed.has(name)) || required.some((name) => values[name] === undefined)) throw new PlaneError(400, "invalid", COPY.fields, ["values"]);
}

function keyedProvider(provider: Provider): Provider & { keyEnv: string } {
  if (provider.kind === "local") throw new PlaneError(409, "refused", COPY.local);
  if (provider.keyEnv === undefined) throw new PlaneError(409, "refused", COPY.keyless);
  return { ...provider, keyEnv: provider.keyEnv };
}

function reasonOf(check: KeyCheck, admin: AdminServices, values: readonly string[]): string {
  const raw = check.error ?? (check.status !== undefined ? `HTTP ${check.status}` : "?");
  return admin.redact(redactSecrets(raw, values)).slice(0, 200);
}

/** Reserves one of the dialog's 3 attempts (D19) and one of the 6 checks a minute (SC-22); the caller settles the reservation. */
function admitAttempt(admin: AdminServices, session: string, provider: string): void {
  if (!admin.keyAttempts.reserve(session, provider)) throw new PlaneError(429, "rate-limit", COPY.attempts);
  if (admin.verifications.hit(session)) return;
  admin.keyAttempts.release(session, provider);
  throw new PlaneError(429, "rate-limit", TOO_MANY_KEY_CHECKS);
}

/** Runs `step` with the attempt reserved; a throw gives the reservation back (the key was never judged). */
async function reserved<T>(admin: AdminServices, sessionKey: string, provider: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error: unknown) {
    admin.keyAttempts.release(sessionKey, provider);
    throw error;
  }
}

/**
 * Checks the values with the provider and saves them (§9.2 step 3). A rejected or failed check uses up the
 * reserved attempt and answers 422; a save is the end of the dialog's series.
 */
async function checkAndSave(admin: AdminServices, provider: Provider, access: ProviderAccess, values: ProviderKeyBody["values"], sessionKey: string): Promise<KeyCheck> {
  const secrets = provider.extraEnv.filter((extra) => extra.secret).map((extra) => values[extra.name] ?? "");
  const verify = (): Promise<KeyCheck> => verifyProviderKey(provider, access, { secrets, ...(admin.options.fetchImpl !== undefined ? { fetchImpl: admin.options.fetchImpl } : {}) });
  const check = await reserved(admin, sessionKey, provider.id, verify);
  if (check.verdict === "rejected" || check.verdict === "error") {
    const attemptsLeft = admin.keyAttempts.fail(sessionKey, provider.id);
    const reason = reasonOf(check, admin, Object.values(values));
    const text = fillText(check.verdict === "rejected" ? COPY.rejected : COPY.error, { p: provider.name, r: reason });
    throw new PlaneError(422, "rejected", text, undefined, undefined, { verdict: check.verdict, reason, attemptsLeft });
  }
  await reserved(admin, sessionKey, provider.id, () => admin.keyStore.save(provider, values));
  admin.keyAttempts.succeed(sessionKey, provider.id);
  return check;
}

/** §8.4: the bound model switch, only for OpenRouter and only once the key is saved (JOIN with S5/S7). */
async function switchFor(admin: AdminServices, provider: Provider, consentId: string | undefined): Promise<ConsentSwitchWire | undefined> {
  if (consentId === undefined) return undefined;
  const { modelConsents, switchModel } = admin.options;
  if (provider.id !== OPENROUTER || modelConsents === undefined || switchModel === undefined) return "unavailable";
  const binding = modelConsents.consume(consentId);
  if (binding === undefined) return "expired";
  // The key is saved by now: a failed switch is "unavailable", never a 500 for a saved key.
  return (await switchModel(binding.pid, binding.ref).catch(() => false)) ? "switched" : "unavailable";
}

async function saveKey({ res, body, params, session, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const parsed = requireValid(providerKeyBodySchema, body);
  const submitted = Object.values(parsed.values);
  // SC-12: before the provider is even looked up, so no later failure can echo a value.
  admin.learnSecrets(submitted);
  const { provider: found, runtime } = await providerFor(admin, params[0] ?? "");
  const provider = keyedProvider(found);
  checkNames(provider, parsed.values);
  const key = parsed.values[provider.keyEnv] ?? "";
  if (!plausibleKey(key) || !keyPatternMatches(provider, key)) throw new PlaneError(400, "invalid", fillText(COPY.format, { p: provider.name }), ["values"]);
  const access = accessFromValues(provider, parsed.values, runtime.config);
  if (access === undefined) throw new PlaneError(400, "invalid", COPY.fields, ["values"]);
  // SC-24: before an attempt is spent, so the key never reaches a port another user of this computer took.
  if (runtime.otherUserLocal?.has(provider.id) === true || (await keyReachesOtherUser(provider, access, admin.options.owner))) throw new PlaneError(409, "refused", LOCAL_OTHER_USER);
  const sessionKey = session?.key ?? "";
  admitAttempt(admin, sessionKey, provider.id);
  const check = await checkAndSave(admin, provider, access, parsed.values, sessionKey);
  await services.audit.write("key.add", { provider: provider.id });
  const restart = await admin.reload();
  const consent = await switchFor(admin, provider, parsed.consentId);
  sendOk<KeySaved>(res, {
    verdict: check.verdict === "ok" ? "ok" : "unreachable",
    proven: check.proven,
    ms: check.latencyMs,
    ...(check.credit !== undefined ? { credit: check.credit } : {}),
    restart,
    ...(consent !== undefined ? { consent } : {}),
  });
}

/** §9.3: `confirm/key-remove`, then keys.env loses the provider's values and the gateways restart. */
async function removeKey({ res, body, params, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  requireValid(emptyBodySchema, body);
  const [{ provider, runtime }, stored] = await Promise.all([providerFor(admin, params[0] ?? ""), admin.keyStore.storedNames()]);
  // §9.3: removable when keys.env holds a value, even if the environment also sets it (and wins).
  const names = providerEnvNames(provider);
  if (!names.some((name) => stored.has(name))) {
    throw new PlaneError(409, "refused", names.some((name) => runtime.keys[name]?.source === "env") ? COPY.fromEnv : COPY.noKey);
  }
  askThenRun(res, services, { kind: "confirm/key-remove", card: keyRemoveCard(provider.name), action: "key-remove", target: provider.id }, async () => {
    await admin.keyStore.remove(provider);
    await services.audit.write("key.remove", { provider: provider.id });
    await admin.reload();
  });
}

export const PROVIDER_KEY_ROUTES: readonly RouteSpec[] = [
  { method: "POST", path: PROVIDER_KEY_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: saveKey },
  { method: "DELETE", path: PROVIDER_KEY_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: removeKey },
];
