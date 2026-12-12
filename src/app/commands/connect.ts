import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { teamOn } from "../../agent/orchestrator/model-team.js";
import type { Provider } from "../../catalog/schema.js";
import type { FetchLike } from "../../gateway/upstream.js";
import { CUSTOM_BASE_URL_MESSAGES, customBaseUrlProblem, customProviderSchema, loadConfig, updateConfigWith, type CustomBaseUrlProblem } from "../../lib/config.js";
import { setStoredKey } from "../../lib/keys.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { openUrl as openInBrowser } from "../../lib/term.js";
import type { OwnerCheck } from "../../lib/loopback-owner.js";
import { verifyProviderKey, type KeyCheck, type KeyCredit } from "../../providers/key-check.js";
import { customNameClash, customNameContext, customProviderId, customProviderKeyEnv, type CustomNameContext } from "../../providers/custom-names.js";
import { keyReachesOtherUser } from "../../providers/local-owner.js";
import { LOCAL_OTHER_USER } from "../../providers/ollama.js";
import { clearLiveCatalogCache } from "../../providers/live-catalog.js";
import { accessFromValues, keyPatternMatches, plausibleKey, saveProviderValues } from "../../providers/onboard.js";
import type { ChoiceOption, Screen } from "../../tui/screen.js";
import type { AppController } from "../controller.js";
import { ALL_PROVIDERS, connectPickerOptions, CUSTOM_API, recommendedConnectPrompt, unknownProviderText } from "../views/connect-picker.js";
import { count, label as safeLabel, localized, shortModel } from "../views/format.js";

/** The part of the app the connect flow uses, so tests can drive it with fakes. */
export type ConnectApp = Pick<AppController, "commit" | "view" | "restartGateway" | "roleAssignments"> & {
  /** With the model team off the line after a key names the one session model instead of the team. */
  readonly state: { readonly modelTeam: boolean };
  readonly session?: { readonly model: () => string };
  readonly screen: Pick<Screen, "choose" | "readLine">;
  readonly gateway: Pick<AppController["gateway"], "runtime">;
};

export interface ConnectDeps {
  readonly fetchImpl?: FetchLike;
  readonly openUrl?: (url: string) => boolean | Promise<boolean>;
  /** Runs the local-model setup (/local) when Ollama is picked. */
  readonly onLocal?: () => Promise<void>;
  /** SC-24: who owns a loopback listener (tests inject it). */
  readonly owner?: OwnerCheck;
}

export type ConnectOutcome = "saved" | "saved-unverified" | "skipped";

const MAX_KEY_ATTEMPTS = 3;

async function select<T>(app: Pick<ConnectApp, "screen">, title: SafeText, choices: readonly ChoiceOption<T>[], body: readonly SafeText[] = []): Promise<T | undefined> {
  const cancel = { label: ui({ en: "Cancel", es: "Cancelar" }), value: undefined };
  return app.screen.choose({ title, body, bodyWrap: "words", options: [...choices, cancel], initialIndex: 0, cancelValue: undefined, tone: "normal", hint: ui({ en: "↑↓ Enter · Esc cancel", es: "↑↓ Enter · Esc cancelar" }) });
}

/** "Quedan $12.50 de $20.00 · gastado $7.50", or what part of that OpenRouter reported. */
export function creditLines(credit: KeyCredit): SafeText[] {
  const spent = credit.usageUsd !== undefined ? safeLabel(formatUsd(credit.usageUsd), 14) : undefined;
  const balance = credit.remainingUsd !== undefined && credit.remainingUsd !== null && credit.limitUsd !== undefined && credit.limitUsd !== null
    ? uiFormat({ en: "Key credit: {r} left of {l}", es: "Saldo de la clave: quedan {r} de {l}" }, { r: safeLabel(formatUsd(credit.remainingUsd), 14), l: safeLabel(formatUsd(credit.limitUsd), 14) })
    : credit.limitUsd === null
      ? ui({ en: "Key credit: no limit on this key", es: "Saldo de la clave: sin límite en esta clave" })
      : undefined;
  const lines: SafeText[] = [
    ...(balance ? [spent ? uiFormat({ en: "{b} · spent {s}", es: "{b} · gastado {s}" }, { b: balance, s: spent }) : balance] : []),
    ...(!balance && spent ? [uiFormat({ en: "Spent with this key: {s}", es: "Gastado con esta clave: {s}" }, { s: spent })] : []),
    ...(credit.isFreeTier === true
      ? [ui({ en: "Free account: free models only, with a lower daily limit. Add credit to use paid models.", es: "Cuenta gratis: solo modelos gratis y con un límite diario más bajo. Añade saldo para usar modelos de pago." })]
      : []),
  ];
  return lines;
}

/** D23's refusal, in the current language (static property reads keep it a known string). */
function baseUrlProblemText(problem: CustomBaseUrlProblem): SafeText {
  if (problem === "invalid") return ui(CUSTOM_BASE_URL_MESSAGES.invalid);
  if (problem === "needs-https") return ui(CUSTOM_BASE_URL_MESSAGES["needs-https"]);
  return ui(CUSTOM_BASE_URL_MESSAGES["local-needs-loopback"]);
}

function reasonOf(check: KeyCheck): SafeText {
  return safeLabel(check.error ?? (check.status !== undefined ? `HTTP ${check.status}` : "?"), 160);
}

function savedLines(app: ConnectApp, provider: Provider, check: KeyCheck): SafeText[] {
  const { style } = app.view().theme;
  const p = safeLabel(provider.name, 40);
  if (check.verdict === "ok" && check.proven) {
    return [
      style.green(uiFormat({ en: "✓ {p} connected · key verified ({ms} ms)", es: "✓ {p} conectada · clave comprobada ({ms} ms)" }, { p, ms: count(check.latencyMs) })),
      ...(check.credit ? creditLines(check.credit) : []),
    ];
  }
  if (check.verdict === "ok") {
    return [style.yellow(uiFormat({
      en: "● {p} key saved. {p} lists its models without a key, so it cannot be checked without spending a request. Try it with /test.",
      es: "● Clave de {p} guardada. {p} lista sus modelos sin clave, así que no se puede comprobar sin gastar una petición. Pruébala con /probar.",
    }, { p }))];
  }
  return [style.yellow(uiFormat({ en: "● {p} key saved without checking: {r}. Try it later with /test.", es: "● Clave de {p} guardada sin comprobar: {r}. Pruébala más tarde con /probar." }, { p, r: reasonOf(check) }))];
}

function teamLine(app: ConnectApp): SafeText {
  if (!teamOn(app.state)) return uiFormat({ en: "Model: {m}", es: "Modelo: {m}" }, { m: shortModel(app.session?.model() ?? "auto", 40) });
  const roles = app.roleAssignments();
  return uiFormat({ en: "Active team → coder: {c} · advisor: {a} · subtasks: {w}", es: "Equipo activo → programador: {c} · asesor: {a} · subtareas: {w}" }, {
    c: shortModel(roles.coder ?? "auto", 24),
    a: shortModel(roles.advisor ?? "auto", 24),
    w: shortModel(roles.worker ?? "auto", 24),
  });
}

/** Reads the key; undefined when the user gave up, "" when it did not look like a key. */
async function readKey(app: ConnectApp, provider: Provider & { keyEnv: string }): Promise<string | undefined> {
  const prompt = uiFormat({ en: "Paste your {p} API key ({env}):", es: "Pega tu clave API de {p} ({env}):" }, { p: safeLabel(provider.name, 40), env: safeLabel(provider.keyEnv, 32) });
  const key = (await app.screen.readLine(prompt, { secret: true }))?.trim();
  if (!key) return undefined;
  if (plausibleKey(key) && keyPatternMatches(provider, key)) return key;
  app.commit(app.view().theme.style.yellow(uiFormat({
    en: "That does not look like a {p} key. Copy the whole key from the page and paste it again.",
    es: "Eso no parece una clave de {p}. Copia la clave entera de la página y pégala otra vez.",
  }, { p: safeLabel(provider.name, 40) })));
  return "";
}

async function readExtras(app: ConnectApp, provider: Provider): Promise<Record<string, string> | undefined> {
  const values: Record<string, string> = {};
  for (const extra of provider.extraEnv) {
    const value = (await app.screen.readLine(localized(extra.label, 80), { secret: extra.secret }))?.trim();
    if (!value) return undefined;
    values[extra.name] = value;
  }
  return values;
}

async function retry(app: ConnectApp, title: SafeText): Promise<boolean> {
  return (await select(app, title, [{ label: ui({ en: "Try another key", es: "Probar otra clave" }), value: true }])) === true;
}

/** SC-24: a key is never sent to a loopback port another user of this computer owns (the web's Conectar does the same). */
async function refusedForOtherUser(app: ConnectApp, provider: Provider, access: Parameters<typeof keyReachesOtherUser>[1], deps: ConnectDeps): Promise<boolean> {
  const other = app.gateway.runtime().otherUserLocal?.has(provider.id) === true || await keyReachesOtherUser(provider, access, deps.owner);
  if (other) app.commit(app.view().theme.style.red(ui(LOCAL_OTHER_USER)));
  return other;
}

type KeyStep = "paste" | "open";

/**
 * The browser opens only when the user picks "Open the keys page": choosing a provider prints the link
 * and asks. Enter on the first row goes on to the key prompt and opens nothing. False when cancelled.
 */
async function keyPageStep(app: ConnectApp, provider: Provider, deps: ConnectDeps): Promise<boolean> {
  const step = await select<KeyStep>(app, uiFormat({ en: "{p} key", es: "Clave de {p}" }, { p: safeLabel(provider.name, 40) }), [
    { label: ui({ en: "I have the key: paste it", es: "Ya tengo la clave: pegarla" }), value: "paste" },
    { label: ui({ en: "Open the keys page", es: "Abrir la página de claves" }), value: "open", detail: safeLabel(provider.urls.keys, 120) },
  ]);
  if (step === undefined) return false;
  if (step === "paste") return true;
  const url = safeLabel(provider.urls.keys, 120);
  const opened = await (deps.openUrl ?? openInBrowser)(provider.urls.keys);
  app.commit(app.view().theme.style.dim(opened
    ? uiFormat({ en: "Opened {url} in your browser", es: "Abierto {url} en tu navegador" }, { url })
    : uiFormat({ en: "Could not open the browser. Open {url} yourself.", es: "No se ha podido abrir el navegador. Abre {url} tú." }, { url })));
  return true;
}

/**
 * Prints the provider's key page (opened only on request), reads the key, checks it with the typed values and saves it only
 * when it works (or the provider cannot be reached). A rejected key is never saved: the user may
 * try another one.
 */
export async function connectProviderKey(app: ConnectApp, provider: Provider, deps: ConnectDeps = {}): Promise<ConnectOutcome> {
  const { style } = app.view().theme;
  const keyEnv = provider.keyEnv;
  if (keyEnv === undefined) {
    app.commit(uiFormat({ en: "{p} works without an API key.", es: "{p} funciona sin clave API." }, { p: safeLabel(provider.name, 40) }));
    return "skipped";
  }
  if (await refusedForOtherUser(app, provider, undefined, deps)) return "skipped";
  app.commit(uiFormat({ en: "Get your {p} key here: {url}", es: "Consigue tu clave de {p} aquí: {url}" }, { p: safeLabel(provider.name, 40), url: style.bold(safeLabel(provider.urls.keys, 120)) }));
  if (!await keyPageStep(app, provider, deps)) return "skipped";

  for (let attempt = 1; attempt <= MAX_KEY_ATTEMPTS; attempt += 1) {
    const key = await readKey(app, { ...provider, keyEnv });
    if (key === undefined) return "skipped";
    if (key === "") continue;
    const extras = await readExtras(app, provider);
    if (!extras) return "skipped";
    const values = { ...extras, [keyEnv]: key };
    const access = accessFromValues(provider, values, app.gateway.runtime().config);
    if (!access || await refusedForOtherUser(app, provider, access, deps)) return "skipped";
    app.commit(style.dim(ui({ en: "Checking the key…", es: "Comprobando la clave…" })));
    const secrets = provider.extraEnv.filter((extra) => extra.secret).map((extra) => extras[extra.name] ?? "");
    const check = await verifyProviderKey(provider, access, { secrets, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
    if (check.verdict === "rejected" || check.verdict === "error") {
      const failure = check.verdict === "rejected"
        ? uiFormat({ en: "✗ {p} rejected that key ({r}). It was not saved.", es: "✗ {p} ha rechazado esa clave ({r}). No la he guardado." }, { p: safeLabel(provider.name, 40), r: reasonOf(check) })
        : uiFormat({ en: "✗ Could not check the key: {r}. It was not saved.", es: "✗ No he podido comprobar la clave: {r}. No la he guardado." }, { r: reasonOf(check) });
      app.commit(style.red(failure));
      if (attempt < MAX_KEY_ATTEMPTS && await retry(app, ui({ en: "Try another key?", es: "¿Probar con otra clave?" }))) continue;
      return "skipped";
    }
    await saveProviderValues(provider, values);
    clearLiveCatalogCache();
    await app.restartGateway();
    app.commit(...savedLines(app, provider, check), teamLine(app));
    return check.verdict === "ok" && check.proven ? "saved" : "saved-unverified";
  }
  return "skipped";
}

/** Any OpenAI- or Anthropic-compatible endpoint, saved as a custom provider. */
export async function connectCustomApi(app: ConnectApp): Promise<void> {
  const name = (await app.screen.readLine(ui({ en: "Provider display name (e.g. Fireworks, LM Studio):", es: "Nombre del proveedor (ej. Fireworks, LM Studio):" })))?.trim();
  if (!name) return;
  // S8-R2-10: a name whose id or key variable another provider already has would replace it; say so instead.
  // The custom APIs come from the config on disk, not the runtime loaded at start: the web may have saved one
  // since (S8-R3-01).
  const names = async (): Promise<CustomNameContext> => {
    const loaded = app.gateway.runtime().config.customProviders;
    const saved = (await loadConfig()).customProviders.filter((custom) => !loaded.some((known) => known.id === custom.id));
    return customNameContext(app.gateway.runtime().catalog, [...loaded, ...saved]);
  };
  const idClash = customNameClash(name, false, await names());
  if (idClash) return app.commit(localized(idClash));
  const id = customProviderId(name);
  const baseUrl = (await app.screen.readLine(ui({ en: "Base URL (e.g. https://api.fireworks.ai/inference/v1):", es: "Base URL (ej. https://api.fireworks.ai/inference/v1):" })))?.trim();
  if (!baseUrl || !/^https?:\/\/\S+$/.test(baseUrl)) {
    app.commit(ui({ en: "Base URL must start with http:// or https://", es: "La Base URL debe empezar por http:// o https://" }));
    return;
  }
  const protocol = await select<"openai" | "anthropic">(app, ui({ en: "API protocol", es: "Protocolo de la API" }), [
    { label: ui({ en: "OpenAI-compatible (/chat/completions)", es: "Compatible OpenAI (/chat/completions)" }), value: "openai" },
    { label: ui({ en: "Anthropic-compatible (/messages)", es: "Compatible Anthropic (/messages)" }), value: "anthropic" },
  ]);
  if (!protocol) return;
  const tier = await select<"free" | "paid" | "local">(app, ui({ en: "Pricing tier", es: "Tipo de plan" }), [
    { label: ui({ en: "Paid API credits", es: "API de pago" }), value: "paid" },
    { label: ui({ en: "Free tier", es: "Plan gratuito" }), value: "free" },
    { label: ui({ en: "Local server", es: "Servidor local" }), value: "local" },
  ]);
  if (!tier) return;
  const problem = customBaseUrlProblem(baseUrl, tier);
  if (problem) {
    app.commit(baseUrlProblemText(problem));
    return;
  }
  const key = (await app.screen.readLine(ui({ en: "API key (press Enter if not required):", es: "Clave de API (pulsa Intro si no hace falta):" }), { secret: true, allowEmpty: true }))?.trim();
  if (key === undefined) return;
  const rawModels = (await app.screen.readLine(ui({ en: "Model IDs (comma-separated):", es: "IDs de modelos (separados por coma):" })))?.trim();
  const modelIds = (rawModels ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (modelIds.length === 0) {
    app.commit(ui({ en: "Enter at least one model ID.", es: "Introduce al menos un ID de modelo." }));
    return;
  }
  // Checked again right before anything is written: the prompts above take a while.
  const keyClash = customNameClash(name, key !== undefined && key !== "", await names());
  if (keyClash) return app.commit(localized(keyClash));
  const keyEnv = key ? customProviderKeyEnv(id) : undefined;
  if (key && keyEnv) await setStoredKey(keyEnv, key);
  const custom = customProviderSchema.parse({
    id, name, protocol, baseUrl, tier, ...(keyEnv ? { keyEnv } : {}),
    models: modelIds.map((m) => ({
      id: m, label: m,
      tags: ["coder", "tools", ...(m.toLowerCase().includes("mini") || m.toLowerCase().includes("flash") || m.toLowerCase().includes("haiku") ? ["fast"] as const : [])],
    })),
  });
  // Added to the list read under the config lock, so a provider another window saved meanwhile is kept.
  await updateConfigWith((current) => ({ ...current, customProviders: [...current.customProviders.filter((c) => c.id !== id), custom] }));
  clearLiveCatalogCache();
  await app.restartGateway();
  const values = { n: safeLabel(name, 40), id: safeLabel(id, 30), c: count(modelIds.length) };
  // One model by default: its models are ready to pick in /modelo; only the team reassigns roles by itself.
  app.commit(teamOn(app.state)
    ? uiFormat({ en: "✓ Connected {n} ({id}) with {c} model(s). Roles updated automatically.", es: "✓ Conectado {n} ({id}) con {c} modelo(s). Roles actualizados automáticamente." }, values)
    : uiFormat({ en: "✓ Connected {n} ({id}) with {c} model(s). Pick one in /model.", es: "✓ Conectado {n} ({id}) con {c} modelo(s). Elige uno en /modelo." }, values));
}

/**
 * The provider the user picks: page 1 (the recommended free providers not connected yet, then «Ver todos…»),
 * and the full list when «Ver todos…» is picked or every recommended one is already connected.
 */
async function pickProvider(app: ConnectApp): Promise<string | undefined> {
  const runtime = app.gateway.runtime();
  const page = recommendedConnectPrompt(runtime, app.view());
  const first = page ? await app.screen.choose(page) : ALL_PROVIDERS;
  if (first !== ALL_PROVIDERS) return first;
  return select<string>(app, ui({ en: "Connect an AI API", es: "Conectar una API de IA" }), connectPickerOptions(runtime, app.view()));
}

/** /apis and /conectar: pick a provider (three recommended on page 1), then connect it; a typed id skips the pick. */
export async function connectApi(app: ConnectApp, arg: string, deps: ConnectDeps = {}): Promise<void> {
  const runtime = app.gateway.runtime();
  const providers = runtime.catalog.providers;
  const typed = arg.trim().toLowerCase();
  const pickId = typed || await pickProvider(app);
  if (!pickId) return;
  if (pickId === CUSTOM_API) {
    await connectCustomApi(app);
    return;
  }
  const provider = providers.find((item) => item.id === pickId);
  if (!provider) {
    app.commit(unknownProviderText(pickId, providers));
    return;
  }
  if (provider.kind === "local") {
    if (deps.onLocal) await deps.onLocal();
    return;
  }
  await connectProviderKey(app, provider, deps);
}
