import type { Provider } from "../catalog/schema.js";
import type { FetchLike } from "../gateway/upstream.js";
import { redactSecrets } from "../lib/keys.js";
import { parseModelList, type ModelEntry } from "./model-list.js";
import { tr } from "../lib/lang.js";
import { oneLine } from "../lib/sanitize.js";

export const PROBE_TIMEOUT_MS = 10_000;
const ERROR_SNIPPET_CHARS = 200;

/** Where and how to reach a provider: what `providerAvailability` returns when it is set up. */
export interface ProviderAccess {
  baseUrl: string;
  apiKey: string | undefined;
  /** The provider's absolute model-list URL with its {ENV} placeholders filled, when it has one. */
  modelsUrl?: string;
}

export interface ProbeOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** Extra secret values (besides the API key) to scrub from error text. */
  secrets?: readonly string[];
}

export interface ProbeResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
  modelIds?: string[];
}

export interface ModelListResult extends ProbeResult {
  entries?: ModelEntry[];
}

export type ProbeVerdict = "ok" | "rejected" | "unreachable" | "error";

/** Fills `{NAME}` placeholders from the provider's extra settings, like `providerAvailability` does for baseUrl. */
export function fillPlaceholders(
  template: string,
  provider: Pick<Provider, "extraEnv">,
  lookup: (name: string) => string | undefined,
): string | undefined {
  let filled = template;
  for (const extra of provider.extraEnv) {
    if (!filled.includes(`{${extra.name}}`)) continue;
    const value = lookup(extra.name);
    if (!value) return undefined;
    filled = filled.split(`{${extra.name}}`).join(encodeURIComponent(value));
  }
  return filled;
}

/** The catalog's absolute `modelsUrl` with placeholders filled, or undefined when the provider has none. */
export function resolveModelsUrl(provider: Pick<Provider, "extraEnv" | "modelsUrl">, lookup: (name: string) => string | undefined): string | undefined {
  return provider.modelsUrl ? fillPlaceholders(provider.modelsUrl, provider, lookup) : undefined;
}

export function modelsUrl(provider: Pick<Provider, "modelsPath">, access: Pick<ProviderAccess, "baseUrl" | "modelsUrl">): string {
  return access.modelsUrl ?? `${access.baseUrl.replace(/\/+$/, "")}${provider.modelsPath}`;
}

function requestHeaders(provider: Pick<Provider, "headers" | "protocol">, apiKey: string | undefined): Record<string, string> {
  if (provider.protocol === "anthropic") {
    return {
      ...provider.headers,
      accept: "application/json",
      "anthropic-version": "2023-06-01",
      ...(apiKey ? { "x-api-key": apiKey } : {}),
    };
  }
  return {
    ...provider.headers,
    accept: "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
}

function describeFailure(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    const seconds = Math.round(timeoutMs / 1000);
    return tr({ en: `no answer within ${seconds}s`, es: `sin respuesta en ${seconds} s` });
  }
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  const code = cause && typeof cause === "object" && "code" in cause ? ` (${String((cause as { code: unknown }).code)})` : "";
  return `${error.message}${code}`;
}

async function readSnippet(response: Response): Promise<string> {
  try {
    return oneLine(await response.text(), ERROR_SNIPPET_CHARS);
  } catch {
    return "";
  }
}

/**
 * GETs the provider's model list. Listing models is free on every provider, so this checks a
 * key without spending quota. Never throws; the key is scrubbed from any error text.
 */
export async function fetchModelList(provider: Provider, access: ProviderAccess, options: ProbeOptions = {}): Promise<ModelListResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const secrets = [...(access.apiKey ? [access.apiKey] : []), ...(options.secrets ?? [])];
  const started = Date.now();
  try {
    const response = await fetchImpl(modelsUrl(provider, access), {
      method: "GET",
      headers: requestHeaders(provider, access.apiKey),
      signal: AbortSignal.timeout(timeoutMs),
      // SC-25: a keyed request never follows a redirect.
      redirect: "error",
    });
    if (!response.ok) {
      const snippet = await readSnippet(response);
      const error = redactSecrets(`HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`, secrets);
      return { ok: false, status: response.status, latencyMs: Date.now() - started, error };
    }
    const body: unknown = await response.json().catch(() => undefined);
    const entries = parseModelList(body);
    const latencyMs = Date.now() - started;
    return entries
      ? { ok: true, status: response.status, latencyMs, entries, modelIds: entries.map((entry) => entry.id) }
      : { ok: true, status: response.status, latencyMs };
  } catch (error: unknown) {
    return { ok: false, latencyMs: Date.now() - started, error: redactSecrets(describeFailure(error, timeoutMs), secrets) };
  }
}

/** Checks that a provider answers and accepts the key. */
export async function probeProvider(provider: Provider, access: ProviderAccess, options: ProbeOptions = {}): Promise<ProbeResult> {
  const result = await fetchModelList(provider, access, options);
  return {
    ok: result.ok,
    latencyMs: result.latencyMs,
    ...(result.status !== undefined ? { status: result.status } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.modelIds !== undefined ? { modelIds: result.modelIds } : {}),
  };
}

/** 2xx → ok; 401/403 → the key was rejected; no answer → unreachable; anything else → error. */
export function probeVerdict(result: Pick<ProbeResult, "ok" | "status">): ProbeVerdict {
  if (result.ok) return "ok";
  if (result.status === 401 || result.status === 403) return "rejected";
  if (result.status === undefined) return "unreachable";
  return "error";
}
