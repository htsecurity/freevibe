import { formatUsd } from "../../agent/orchestrator/pricing.js";
import type { Provider } from "../../catalog/schema.js";
import type { FetchLike } from "../../gateway/upstream.js";
import { customProviderSchema, updateConfig } from "../../lib/config.js";
import { setStoredKey } from "../../lib/keys.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { openUrl as openInBrowser } from "../../lib/term.js";
import { verifyProviderKey, type KeyCheck, type KeyCredit } from "../../providers/key-check.js";
import { clearLiveCatalogCache } from "../../providers/live-catalog.js";
import { accessFromValues, keyPatternMatches, plausibleKey, saveProviderValues } from "../../providers/onboard.js";
import type { ChoiceOption, Screen } from "../../tui/screen.js";
import type { AppController } from "../controller.js";
import { connectPickerOptions, CUSTOM_API, unknownProviderText } from "../views/connect-picker.js";
import { count, label as safeLabel, localized, shortModel } from "../views/format.js";

/** The part of the app the connect flow uses, so tests can drive it with fakes. */
export type ConnectApp = Pick<AppController, "commit" | "view" | "restartGateway" | "roleAssignments"> & {
  readonly screen: Pick<Screen, "choose" | "readLine">;
  readonly gateway: Pick<AppController["gateway"], "runtime">;
};

export interface ConnectDeps {
  readonly fetchImpl?: FetchLike;
  readonly openUrl?: (url: string) => boolean | Promise<boolean>;
  /** Runs the local-model setup (/local) when Ollama is picked. */
  readonly onLocal?: () => Promise<void>;
}

export type ConnectOutcome = "saved" | "saved-unverified" | "skipped";

const MAX_KEY_ATTEMPTS = 3;

async function select<T>(app: Pick<ConnectApp, "screen">, title: SafeText, choices: readonly ChoiceOption<T>[], body: readonly SafeText[] = []): Promise<T | undefined> {
  const cancel = { label: ui({ en: "Cancel", es: "Cancelar" }), value: undefined };
  return app.screen.choose({ title, body, options: [...choices, cancel], initialIndex: 0, cancelValue: undefined, tone: "normal", hint: ui({ en: "↑↓ Enter · Esc cancel", es: "↑↓ Enter · Esc cancelar" }) });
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

/**
 * Opens the provider's key page, reads the key, checks it with the typed values and saves it only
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
  app.commit(uiFormat({ en: "Get your {p} key here: {url}", es: "Consigue tu clave de {p} aquí: {url}" }, { p: safeLabel(provider.name, 40), url: style.bold(safeLabel(provider.urls.keys, 120)) }));
  if (await (deps.openUrl ?? openInBrowser)(provider.urls.keys)) app.commit(style.dim(ui({ en: "(opened in your browser)", es: "(abierta en tu navegador)" })));

  for (let attempt = 1; attempt <= MAX_KEY_ATTEMPTS; attempt += 1) {
    const key = await readKey(app, { ...provider, keyEnv });
    if (key === undefined) return "skipped";
    if (key === "") continue;
    const extras = await readExtras(app, provider);
    if (!extras) return "skipped";
    const values = { ...extras, [keyEnv]: key };
    const access = accessFromValues(provider, values, app.gateway.runtime().config);
    if (!access) return "skipped";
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
  const runtime = app.gateway.runtime();
  const name = (await app.screen.readLine(ui({ en: "Provider display name (e.g. Fireworks, LM Studio):", es: "Nombre del proveedor (ej. Fireworks, LM Studio):" })))?.trim();
  if (!name) return;
  const id = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "custom-api";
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
  const key = (await app.screen.readLine(ui({ en: "API key (leave empty if none needed):", es: "API key (deja vacío si no necesita):" }), { secret: true }))?.trim();
  const rawModels = (await app.screen.readLine(ui({ en: "Model IDs (comma-separated):", es: "IDs de modelos (separados por coma):" })))?.trim();
  const modelIds = (rawModels ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (modelIds.length === 0) {
    app.commit(ui({ en: "Enter at least one model ID.", es: "Introduce al menos un ID de modelo." }));
    return;
  }
  const keyEnv = key ? `${id.replace(/[^a-z0-9]+/gi, "_").toUpperCase()}_API_KEY` : undefined;
  if (key && keyEnv) await setStoredKey(keyEnv, key);
  const custom = customProviderSchema.parse({
    id, name, protocol, baseUrl, tier, ...(keyEnv ? { keyEnv } : {}),
    models: modelIds.map((m) => ({
      id: m, label: m,
      tags: ["coder", "tools", ...(m.toLowerCase().includes("mini") || m.toLowerCase().includes("flash") || m.toLowerCase().includes("haiku") ? ["fast"] as const : [])],
    })),
  });
  await updateConfig({ customProviders: [...runtime.config.customProviders.filter((c) => c.id !== id), custom] });
  clearLiveCatalogCache();
  await app.restartGateway();
  app.commit(uiFormat({ en: "✓ Connected {n} ({id}) with {c} model(s). Roles updated automatically.", es: "✓ Conectado {n} ({id}) con {c} modelo(s). Roles actualizados automáticamente." }, { n: safeLabel(name, 40), id: safeLabel(id, 30), c: count(modelIds.length) }));
}

/** /apis and /conectar: pick a provider (recommended first), then connect it. */
export async function connectApi(app: ConnectApp, arg: string, deps: ConnectDeps = {}): Promise<void> {
  const runtime = app.gateway.runtime();
  const providers = runtime.catalog.providers;
  const typed = arg.trim().toLowerCase();
  const pickId = typed || await select<string>(app, ui({ en: "Connect an AI API", es: "Conectar una API de IA" }), connectPickerOptions(runtime, app.view()));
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
