import type { Provider } from "../catalog/schema.js";
import type { FetchLike } from "../gateway/upstream.js";
import { providerAvailability, providerEnvNames } from "../gateway/targets.js";
import type { UserConfig } from "../lib/config.js";
import { setStoredKey, updateStoredKeys } from "../lib/keys.js";
import { tr } from "../lib/lang.js";
import { ask, askSecret, c, confirm, openUrl, out } from "../lib/term.js";
import { verifyProviderKey, type KeyCheck } from "./key-check.js";
import { resolveModelsUrl, type ProviderAccess } from "./probe.js";
import { isPaidOnly } from "./readiness.js";

/** Everything the key flow asks the user, so tests can answer with fakes. */
export interface Prompter {
  ask: (question: string, fallback?: string) => Promise<string>;
  askSecret: (question: string) => Promise<string>;
  confirm: (question: string, defaultYes?: boolean) => Promise<boolean>;
  openUrl: (url: string) => boolean | Promise<boolean>;
}

export const terminalPrompter: Prompter = { ask, askSecret, confirm, openUrl };

export type OnboardOutcome = "saved" | "saved-unverified" | "skipped";

export interface OnboardDeps {
  config: UserConfig;
  prompter?: Prompter;
  fetchImpl?: FetchLike;
}

const MAX_KEY_ATTEMPTS = 3;
/** Shorter than any provider's real key. */
const MIN_KEY_LENGTH = 8;

/** False for text that cannot be a key: a typed command, words with spaces, or too short. */
export function plausibleKey(value: string): boolean {
  return value.length >= MIN_KEY_LENGTH && !value.startsWith("/") && !/\s/u.test(value);
}

/** True when the key looks right, or when the catalog has no (valid) pattern to compare with. */
export function keyPatternMatches(provider: Pick<Provider, "keyPattern">, key: string): boolean {
  if (!provider.keyPattern) return true;
  let pattern: RegExp;
  try {
    pattern = new RegExp(provider.keyPattern);
  } catch {
    return true;
  }
  return pattern.test(key);
}

/** Base URL and key for a provider built from values the user just typed (not yet saved). */
export function accessFromValues(provider: Provider, values: Readonly<Record<string, string>>, config: UserConfig): ProviderAccess | undefined {
  const keys = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value, source: "file" as const }]));
  const availability = providerAvailability(provider, {
    catalog: { version: 1, verifiedAt: "1970-01-01", providers: [provider], routes: [], tools: [], services: [], localModels: [] },
    config: { ...config, disabledProviders: [] },
    keys,
  });
  if (!availability.available) return undefined;
  const listUrl = resolveModelsUrl(provider, (name) => values[name]);
  return { baseUrl: availability.baseUrl, apiKey: availability.apiKey, ...(listUrl ? { modelsUrl: listUrl } : {}) };
}

/** Saves a provider's key and extra settings to keys.env. */
export async function saveProviderValues(provider: Provider, values: Readonly<Record<string, string>>): Promise<string[]> {
  const names = providerEnvNames(provider).filter((name) => values[name] !== undefined);
  for (const name of names) await setStoredKey(name, values[name] ?? "");
  return names;
}

export interface RemoveResult {
  /** Variables deleted from keys.env. */
  removed: string[];
  /** Variables still set in the environment, which freevibe cannot unset. */
  fromEnv: string[];
}

/** Removes a provider's key and extra settings from keys.env in one write. */
export async function removeProviderValues(provider: Provider, env: NodeJS.ProcessEnv = process.env): Promise<RemoveResult> {
  const names = providerEnvNames(provider);
  let removed: string[] = [];
  await updateStoredKeys((stored) => {
    removed = names.filter((name) => name in stored);
    return removed.length > 0 ? Object.fromEntries(Object.entries(stored).filter(([name]) => !removed.includes(name))) : undefined;
  });
  const fromEnv = names.filter((name) => (env[name]?.trim() ?? "").length > 0);
  return { removed, fromEnv };
}

type Requirement = Provider["requiresCard"];

/** "Needs a card", "may ask for a phone (not confirmed)", or "no card or phone needed". */
export function signupNeeds(provider: Pick<Provider, "requiresCard" | "requiresPhone">): string {
  const card = { en: "a credit card", es: "una tarjeta" };
  const phone = { en: "a phone number", es: "un número de teléfono" };
  const pick = (value: Requirement): string[] => [
    ...(provider.requiresCard === value ? [tr(card)] : []),
    ...(provider.requiresPhone === value ? [tr(phone)] : []),
  ];
  const needed = pick("yes");
  const unknown = pick("unknown");
  const parts = [
    ...(needed.length > 0 ? [c.yellow(tr({ en: `Needs ${needed.join(" and ")} to sign up.`, es: `Para registrarte pide ${needed.join(" y ")}.` }))] : []),
    ...(unknown.length > 0 ? [c.gray(tr({ en: `Not confirmed whether it asks for ${unknown.join(" or ")}.`, es: `No está confirmado si pide ${unknown.join(" o ")}.` }))] : []),
  ];
  return parts.length > 0 ? parts.join(" ") : c.green(tr({ en: "No card or phone needed.", es: "No pide tarjeta ni teléfono." }));
}

/** Name, what you get, card/phone needs and the privacy warning for one provider. */
export function printProviderIntro(provider: Provider): void {
  out.line(`  ${c.bold(c.lime(provider.name))}  ${c.gray(provider.urls.signup)}`);
  out.line(`    ${tr(provider.summary)}`);
  const plan = isPaidOnly(provider) ? { en: "Paid plan:", es: "Plan de pago:" } : { en: "Free tier:", es: "Plan gratis:" };
  out.line(`    ${c.gray(tr(plan))} ${tr(provider.limits)}`);
  out.line(`    ${signupNeeds(provider)}`);
  if (provider.keyOptional) {
    out.line(`    ${c.green(tr({ en: "Works without a key (shared, lower limits).", es: "Funciona sin clave (compartido, con límites más bajos)." }))}`);
  }
  const trains = provider.privacy.trainsOnFreeTier;
  if (trains === "yes" || trains === "opt-out") {
    out.warn(
      trains === "yes"
        ? tr({ en: "Privacy: the free tier may use your prompts and code to train models. Do not paste private code.", es: "Privacidad: el plan gratis puede usar tus mensajes y tu código para entrenar modelos. No pegues código privado." })
        : tr({ en: "Privacy: the free tier trains on your data unless you opt out. Opt out first, and do not paste private code.", es: "Privacidad: el plan gratis entrena con tus datos salvo que lo desactives. Desactívalo primero y no pegues código privado." }),
    );
    out.hint(tr(provider.privacy.note));
  }
}

async function readKey(provider: Provider, prompter: Prompter): Promise<string> {
  const question = provider.keyOptional
    ? tr({ en: `Paste your ${provider.name} API key (Enter to keep using it without one):`, es: `Pega tu API key de ${provider.name} (Enter para seguir usándolo sin clave):` })
    : tr({ en: `Paste your ${provider.name} API key (Enter to skip):`, es: `Pega tu API key de ${provider.name} (Enter para saltar):` });
  const first = (await prompter.askSecret(question)).trim();
  if (first.length === 0 || (plausibleKey(first) && keyPatternMatches(provider, first))) return first;
  out.warn(tr({ en: "That does not look like a key from this provider. Check you copied all of it.", es: "Eso no parece una clave de este proveedor. Comprueba que la has copiado entera." }));
  return (await prompter.askSecret(question)).trim();
}

async function readExtras(provider: Provider, prompter: Prompter): Promise<Record<string, string> | undefined> {
  const values: Record<string, string> = {};
  for (const extra of provider.extraEnv) {
    const question = `${tr(extra.label)}:`;
    const value = (extra.secret ? await prompter.askSecret(question) : await prompter.ask(question)).trim();
    if (value.length === 0) return undefined;
    values[extra.name] = value;
  }
  return values;
}

function reportUnverified(provider: Provider, result: KeyCheck): void {
  if (result.verdict === "ok") {
    out.warn(tr({
      en: `Saved. ${provider.name} lists its models without a key, so I cannot prove this key works without spending a request.`,
      es: `Guardada. ${provider.name} lista sus modelos sin clave, así que no puedo comprobar esta clave sin gastar una petición.`,
    }));
    out.hint(tr({ en: `Check it with: freevibe test ${provider.id}`, es: `Compruébala con: freevibe test ${provider.id}` }));
    return;
  }
  const reason = result.error ?? (result.status !== undefined ? `HTTP ${result.status}` : "");
  out.warn(
    tr({
      en: `Saved, but I could not check it right now (${reason}).`,
      es: `Guardada, pero ahora mismo no he podido comprobarla (${reason}).`,
    }),
  );
  out.hint(tr({ en: `Check it later with: freevibe test ${provider.id}`, es: `Compruébala más tarde con: freevibe test ${provider.id}` }));
}

/**
 * Interactive flow for one cloud provider: open the keys page, read the key (and any extra
 * settings), check it live without spending quota, and save it.
 */
export async function onboardProvider(provider: Provider, deps: OnboardDeps): Promise<OnboardOutcome> {
  const prompter = deps.prompter ?? terminalPrompter;
  if (!provider.keyEnv) return "skipped";
  out.info(isPaidOnly(provider)
    ? tr({ en: `Get your API key here: ${c.bold(provider.urls.keys)}`, es: `Consigue tu clave de API aquí: ${c.bold(provider.urls.keys)}` })
    : tr({ en: `Create a free key here: ${c.bold(provider.urls.keys)}`, es: `Crea una clave gratis aquí: ${c.bold(provider.urls.keys)}` }));
  if (await prompter.openUrl(provider.urls.keys)) out.hint(tr({ en: "(opened in your browser)", es: "(abierta en tu navegador)" }));

  for (let attempt = 1; attempt <= MAX_KEY_ATTEMPTS; attempt += 1) {
    const key = await readKey(provider, prompter);
    if (key.length === 0) return "skipped";
    const extras = await readExtras(provider, prompter);
    if (!extras) return "skipped";
    const values = { ...extras, [provider.keyEnv]: key };
    const access = accessFromValues(provider, values, deps.config);
    if (!access) return "skipped";

    const secretExtras = provider.extraEnv.filter((extra) => extra.secret).map((extra) => extras[extra.name] ?? "");
    out.hint(tr({ en: "Checking the key…", es: "Comprobando la clave…" }));
    const result = await verifyProviderKey(provider, access, {
      secrets: secretExtras,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    const verdict = result.verdict;
    if (verdict === "ok" && result.proven) {
      await saveProviderValues(provider, values);
      out.ok(tr({ en: `${provider.name}: the key works and is saved.`, es: `${provider.name}: la clave funciona y está guardada.` }));
      return "saved";
    }
    if (verdict === "rejected") {
      out.fail(tr({ en: `${provider.name} rejected that key.`, es: `${provider.name} ha rechazado esa clave.` }));
      if (attempt < MAX_KEY_ATTEMPTS && (await prompter.confirm(tr({ en: "Try another key?", es: "¿Quieres probar con otra clave?" }), true))) continue;
      return "skipped";
    }
    await saveProviderValues(provider, values);
    reportUnverified(provider, result);
    return "saved-unverified";
  }
  return "skipped";
}

/** Plain-text instructions for when there is no terminal to ask questions in. */
export function printNonInteractiveHelp(providers: readonly Provider[]): void {
  out.warn(tr({ en: "This needs an interactive terminal to ask for your keys.", es: "Esto necesita una terminal interactiva para pedirte las claves." }));
  out.hint(tr({ en: "Run it in a normal terminal, or set the keys as environment variables:", es: "Ejecútalo en una terminal normal, o define las claves como variables de entorno:" }));
  for (const provider of providers) {
    const names = providerEnvNames(provider);
    if (names.length === 0) continue;
    out.line(`    ${c.bold(`freevibe keys add ${provider.id}`)}  ${c.gray(tr({ en: "or", es: "o" }))}  ${names.map((name) => `${name}=…`).join(" ")}`);
  }
}
