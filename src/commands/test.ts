import type { Localized, Provider } from "../catalog/schema.js";
import { sendChat, UpstreamError, type FetchLike } from "../gateway/upstream.js";
import { redactSecrets } from "../lib/keys.js";
import { tr } from "../lib/lang.js";
import { loadRuntime, type Runtime } from "../lib/runtime.js";
import { c, out } from "../lib/term.js";
import { isOllamaBaseUrl, listOllamaModels, LOCAL_OTHER_USER, ollamaOriginOf, sameModel } from "../providers/ollama.js";
import { probeProvider, probeVerdict, type ProbeVerdict, type ProviderAccess } from "../providers/probe.js";
import { byRank, findProvider, readyAccess, readyProviders } from "../providers/readiness.js";
import { flagBool, type Command } from "./types.js";

const CLOUD_CHAT_TIMEOUT_MS = 30_000;
/** Local models may need a while to load into memory on the first request. */
const LOCAL_CHAT_TIMEOUT_MS = 180_000;
const CHAT_MAX_TOKENS = 5;

export type ChatVerdict = "ok" | "rate_limited" | "rejected" | "error";

export interface CheckResult {
  provider: Provider;
  verdict: ProbeVerdict;
  latencyMs: number;
  detail?: string;
  /** The same detail in both languages when freevibe wrote it (the web shows it in the page's language, S8-R2-07). */
  detailText?: Localized;
}

/** A detail freevibe writes: the terminal's text in its language, plus both for the web. */
function ownDetail(text: Localized): Pick<CheckResult, "detail" | "detailText"> {
  return { detail: tr(text), detailText: text };
}

function modelCount(count: number): Localized {
  return count === 1 ? { en: "1 model", es: "1 modelo" } : { en: `${count} models`, es: `${count} modelos` };
}

export interface ChatResult {
  verdict: ChatVerdict;
  latencyMs: number;
  model: string;
  detail?: string;
}

export interface TestOptions {
  fetchImpl?: FetchLike;
}

export function chatVerdict(status: number): ChatVerdict {
  if (status >= 200 && status < 300) return "ok";
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "rejected";
  return "error";
}

async function checkLocal(provider: Provider, access: ProviderAccess, localModel: string, options: TestOptions): Promise<CheckResult> {
  const started = Date.now();
  let installed: string[] | undefined;
  let failure: string | undefined;
  if (isOllamaBaseUrl(access.baseUrl)) {
    const status = await listOllamaModels({ origin: ollamaOriginOf(access.baseUrl), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
    if (status.running) installed = status.models.map((model) => model.name);
    else failure = status.error;
  } else {
    const result = await probeProvider(provider, access, options);
    if (result.ok) installed = result.modelIds ?? [];
    else failure = result.error;
  }
  const latencyMs = Date.now() - started;
  if (!installed) return { provider, verdict: "unreachable", latencyMs, ...(failure ? { detail: failure } : {}) };
  if (!installed.some((name) => sameModel(name, localModel))) {
    return {
      provider,
      verdict: "error",
      latencyMs,
      ...ownDetail({ en: `model ${localModel} is not installed (ollama pull ${localModel})`, es: `el modelo ${localModel} no está instalado (ollama pull ${localModel})` }),
    };
  }
  return { provider, verdict: "ok", latencyMs, detail: localModel };
}

export async function checkProvider(provider: Provider, runtime: Runtime, options: TestOptions): Promise<CheckResult> {
  // SC-24: a listener another user owns is never probed (readyAccess refuses it); say why instead of "not set up".
  if (runtime.otherUserLocal?.has(provider.id)) return { provider, verdict: "error", latencyMs: 0, ...ownDetail(LOCAL_OTHER_USER) };
  const access = readyAccess(provider, runtime);
  if (!access) return { provider, verdict: "error", latencyMs: 0, ...ownDetail({ en: "not set up", es: "sin configurar" }) };
  if (provider.kind === "local" && runtime.config.localModel) return checkLocal(provider, access, runtime.config.localModel, options);
  const result = await probeProvider(provider, access, options);
  return {
    provider,
    verdict: probeVerdict(result),
    latencyMs: result.latencyMs,
    ...(result.error ? { detail: result.error } : result.modelIds ? ownDetail(modelCount(result.modelIds.length)) : {}),
  };
}

export function chatModel(provider: Provider, runtime: Runtime): string | undefined {
  return provider.kind === "local" ? runtime.config.localModel : provider.models[0]?.id;
}

/** Sends one tiny chat completion (max_tokens 5). This spends a few tokens of quota. */
export async function chatCheck(provider: Provider, access: ProviderAccess, model: string, options: TestOptions = {}): Promise<ChatResult> {
  const timeoutMs = provider.kind === "local" ? LOCAL_CHAT_TIMEOUT_MS : CLOUD_CHAT_TIMEOUT_MS;
  const secrets = access.apiKey ? [access.apiKey] : [];
  const started = Date.now();
  try {
    const response = await sendChat(
      { provider, model, baseUrl: access.baseUrl, apiKey: access.apiKey },
      { model, messages: [{ role: "user", content: "Reply with: ok" }], max_tokens: CHAT_MAX_TOKENS, stream: false },
      { clientSignal: AbortSignal.timeout(timeoutMs + 1_000), fetchImpl: options.fetchImpl ?? fetch, headersTimeoutMs: timeoutMs },
    );
    const latencyMs = Date.now() - started;
    const verdict = chatVerdict(response.status);
    const text = verdict === "ok" ? "" : (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 160);
    if (verdict === "ok") await response.body?.cancel().catch(() => undefined);
    return { verdict, latencyMs, model, ...(verdict !== "ok" ? { detail: redactSecrets(`HTTP ${response.status}${text ? `: ${text}` : ""}`, secrets) } : {}) };
  } catch (error: unknown) {
    const message = error instanceof UpstreamError || error instanceof Error ? error.message : String(error);
    return { verdict: "error", latencyMs: Date.now() - started, model, detail: redactSecrets(message, secrets) };
  }
}

function printCheck(result: CheckResult): void {
  const name = c.bold(result.provider.name);
  const latency = c.gray(`${result.latencyMs} ms`);
  const detail = result.detail ? c.gray(` · ${result.detail}`) : "";
  if (result.verdict === "ok") out.ok(`${name} ${latency}${detail}`);
  else if (result.verdict === "rejected") out.fail(`${name} ${tr({ en: "key rejected", es: "clave rechazada" })}${detail}`);
  else if (result.verdict === "unreachable") out.fail(`${name} ${tr({ en: "unreachable", es: "no responde" })}${detail}`);
  else out.fail(`${name} ${tr({ en: "error", es: "error" })}${detail}`);
}

function printChat(result: ChatResult): void {
  const label = `chat ${c.gray(result.model)} ${c.gray(`${result.latencyMs} ms`)}`;
  const detail = result.detail ? c.gray(` · ${result.detail}`) : "";
  if (result.verdict === "ok") out.hint(`${c.green("✓")} ${label}`);
  else if (result.verdict === "rate_limited") out.hint(`${c.yellow("!")} ${label} ${tr({ en: "rate limited, try later", es: "límite alcanzado, prueba más tarde" })}${detail}`);
  else out.hint(`${c.red("✗")} ${label}${detail}`);
}

async function runTest(only: string | undefined, withChat: boolean): Promise<number> {
  const runtime = await loadRuntime();
  const single = only ? findProvider(runtime, only) : undefined;
  if (only && !single) {
    out.error(tr({ en: `unknown provider "${only}".`, es: `proveedor desconocido "${only}".` }));
    out.hint(`${tr({ en: "Providers:", es: "Proveedores:" })} ${byRank(runtime.catalog.providers).map((provider) => provider.id).join(", ")}`);
    return 2;
  }
  const targets = single ? [single] : readyProviders(runtime);
  if (single && !readyAccess(single, runtime)) {
    out.fail(tr({ en: `${single.name} is not set up. Run: freevibe keys add ${single.id}`, es: `${single.name} no está configurado. Ejecuta: freevibe keys add ${single.id}` }));
    return 1;
  }
  out.title(tr({ en: "Testing your providers", es: "Probando tus proveedores" }));
  if (targets.length === 0) {
    out.warn(tr({ en: "Nothing to test yet. Run: freevibe setup", es: "Aún no hay nada que probar. Ejecuta: freevibe setup" }));
    return 1;
  }
  const results = await Promise.all(targets.map((provider) => checkProvider(provider, runtime, {})));
  let failed = results.some((result) => result.verdict !== "ok");
  for (const result of results) {
    printCheck(result);
    const access = readyAccess(result.provider, runtime);
    const model = chatModel(result.provider, runtime);
    if (!withChat || result.verdict !== "ok" || !access || !model) continue;
    const chat = await chatCheck(result.provider, access, model);
    printChat(chat);
    if (chat.verdict === "error" || chat.verdict === "rejected") failed = true;
  }
  out.line();
  if (failed) out.hint(tr({ en: "Fix a key with: freevibe keys add <provider> · Details: freevibe doctor", es: "Corrige una clave con: freevibe keys add <proveedor> · Detalles: freevibe doctor" }));
  else if (!withChat) out.hint(tr({ en: "Add --chat to also send one tiny message to each provider (uses a few tokens).", es: "Añade --chat para enviar además un mensaje mínimo a cada proveedor (gasta unos pocos tokens)." }));
  return failed ? 1 : 0;
}

export const testCommand: Command = {
  name: "test",
  summary: { en: "Check that every saved key works", es: "Comprueba que cada clave guardada funciona" },
  usage: "freevibe test [provider] [--chat]",
  run: async ({ args, flags }) => runTest(args[0], flagBool(flags, "chat")),
};
