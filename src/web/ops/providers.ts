/**
 * Proveedores and Privacidad data (web spec §9.1, P36, P68): one row per provider in the TUI picker's
 * order (`connectOrder`, OpenRouter first, "API personalizada" rows last). No key value, masked or not,
 * is ever in a row (SC-12, D19). A provider whose loopback listener belongs to another user of this computer
 * (any tier) is never `local` (SC-24): its privacy is `unknown` and its status `local-off`.
 */
import type { Provider } from "../../catalog/schema.js";
import { optOutFor } from "../../app/commands/privacy.js";
import { connectOrder, connectStatus, connectTier, RECOMMENDED_PROVIDER } from "../../app/views/connect-picker.js";
import { providerAvailability, providerEnvNames } from "../../gateway/targets.js";
import type { Runtime } from "../../lib/runtime.js";
import { isReady } from "../../providers/readiness.js";
import type { PrivacyRowWire, PrivacyVerdictWire, ProviderRowWire, ProviderStatusWire } from "../protocol-admin.js";

const OTHER_USER_NOTE = {
  es: "Este servicio local pertenece a otro usuario del equipo; freevibe no le enviará nada como si fuera tuyo.",
  en: "This local service belongs to another user of this computer; freevibe will not treat it as yours.",
} as const;

function isCustom(provider: Provider, runtime: Pick<Runtime, "config">): boolean {
  return runtime.config.customProviders.some((custom) => custom.id === provider.id);
}

function otherUser(provider: Provider, runtime: Runtime): boolean {
  return runtime.otherUserLocal?.has(provider.id) === true;
}

export function privacyVerdict(provider: Provider, runtime: Runtime): PrivacyVerdictWire {
  if (otherUser(provider, runtime)) return "unknown";
  if (provider.kind === "local") return "local";
  switch (provider.privacy.trainsOnFreeTier) {
    case "no": return "no-training";
    case "yes":
    case "opt-out": return "may-train";
    case "unknown": return "unknown";
  }
}

function status(provider: Provider, runtime: Runtime): ProviderStatusWire {
  if (runtime.config.disabledProviders.includes(provider.id)) return "disabled";
  if (otherUser(provider, runtime)) return "local-off";
  if (provider.kind === "local") return isReady(provider, runtime) ? "local-running" : "local-off";
  switch (connectStatus(provider, runtime)) {
    case "ready": return "connected";
    case "keyless": return "keyless";
    default: return "no-key";
  }
}

function keySource(provider: Provider, runtime: Runtime): ProviderRowWire["keySource"] {
  if (provider.keyEnv === undefined) return "none";
  return runtime.keys[provider.keyEnv]?.source ?? "none";
}

/** §9.3: keys.env holds a value of this provider (also when the environment sets the same variable). */
function keyInFile(provider: Provider, stored: ReadonlySet<string>): boolean {
  return providerEnvNames(provider).some((name) => stored.has(name));
}

function providerRow(provider: Provider, runtime: Runtime, stored: ReadonlySet<string>): ProviderRowWire {
  const optOut = optOutFor(provider);
  return {
    id: provider.id,
    name: provider.name,
    tier: connectTier(provider),
    kind: provider.kind,
    recommended: provider.id === RECOMMENDED_PROVIDER,
    custom: isCustom(provider, runtime),
    status: status(provider, runtime),
    keySource: keySource(provider, runtime),
    ...(keyInFile(provider, stored) ? { keyInFile: true } : {}),
    needsKey: provider.kind === "cloud" && provider.keyEnv !== undefined && !provider.keyOptional,
    ...(provider.keyEnv !== undefined ? { keyEnv: provider.keyEnv } : {}),
    extraFields: provider.extraEnv.map((extra) => ({ name: extra.name, label: extra.label, secret: extra.secret })),
    privacy: privacyVerdict(provider, runtime),
    ...(otherUser(provider, runtime) ? { otherUser: true } : {}),
    privacyNote: otherUser(provider, runtime) ? OTHER_USER_NOTE : provider.privacy.note,
    summary: provider.summary,
    urls: { keys: provider.urls.keys, docs: provider.urls.docs, signup: provider.urls.signup, ...(optOut !== undefined ? { privacy: optOut.url } : {}) },
  };
}

/** Catalog providers in the picker's order, then the user's custom APIs; `stored` = the names keys.env holds. */
export function providerRows(runtime: Runtime, stored: ReadonlySet<string> = new Set()): readonly ProviderRowWire[] {
  const custom = runtime.catalog.providers.filter((provider) => isCustom(provider, runtime));
  const catalog = runtime.catalog.providers.filter((provider) => !isCustom(provider, runtime));
  return [...connectOrder(catalog), ...custom].map((provider) => providerRow(provider, runtime, stored));
}

/** /privacidad: the training verdict, note and opt-out page of every provider (P68). */
export function privacyRows(runtime: Runtime): readonly PrivacyRowWire[] {
  return connectOrder(runtime.catalog.providers).map((provider) => {
    const optOut = optOutFor(provider);
    return {
      provider: provider.id,
      name: provider.name,
      verdict: privacyVerdict(provider, runtime),
      note: otherUser(provider, runtime) ? OTHER_USER_NOTE : provider.privacy.note,
      ...(optOut?.kind === "settings" ? { optOutUrl: optOut.url } : {}),
      ...(optOut !== undefined && optOut.kind !== "settings" ? { policyUrl: optOut.url } : {}),
      ready: providerAvailability(provider, runtime).available && isReady(provider, runtime),
    };
  });
}
