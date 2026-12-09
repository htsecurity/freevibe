/**
 * The OpenAI-style stream of `/v1/chat/completions` as Chat rápido and Comparar read it (P102, P103), and
 * the friendly message for each failure. Pure (no DOM); ported unchanged from the dashboard script.
 */
import type { MessageKey } from "./i18n-strings.js";

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterS: number;
  constructor(status: number, code: string, message: string, retryAfterS: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterS = retryAfterS;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * Handles one SSE line. Returns true when the line shows the provider finished the answer (`[DONE]` or a
 * finish_reason). An in-band error throws, even next to `choices` (OpenRouter-style frames carry both),
 * and so does finish_reason "error".
 */
export function handleSseLine(line: string, onDelta: (delta: string) => void): boolean {
  if (!line.startsWith("data:")) return false;
  const payload = line.slice(5).trim();
  if (!payload) return false;
  if (payload === "[DONE]") return true;
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return false;
  }
  if (!isRecord(json)) return false;
  const choice = Array.isArray(json.choices) && isRecord(json.choices[0]) ? json.choices[0] : undefined;
  const finish = choice?.finish_reason;
  if (json.error || finish === "error") {
    const error = json.error;
    const message = typeof error === "string" ? error : isRecord(error) && typeof error.message === "string" ? error.message : "";
    throw new GatewayError(502, "stream_error", message, 0);
  }
  const delta = isRecord(choice?.delta) ? choice.delta.content : undefined;
  if (typeof delta === "string" && delta) onDelta(delta);
  return typeof finish === "string" && finish !== "";
}

/** A variable stored raw and formatted at render time in the current language. */
export type PartVar = string | number | { readonly durationMs: number } | { readonly elapsedMs: number } | { readonly provider: string };
export type Part = readonly [MessageKey] | readonly [MessageKey, Readonly<Record<string, PartVar>>];

export interface FriendlyError {
  readonly parts: readonly Part[];
  /** The server's own words (English, technical), shown behind "Detalles". */
  readonly detail: string;
  readonly stopped?: true;
}

function info(key: MessageKey, detail = "", vars?: Readonly<Record<string, PartVar>>): FriendlyError {
  return { parts: [vars ? [key, vars] : [key]], detail };
}

const DEFAULT_RETRY_S = 60;

/** The note for a failed request. */
export function friendlyError(error: unknown): FriendlyError {
  if (error instanceof Error && error.name === "AbortError") return { ...info("stopped"), stopped: true };
  if (!(error instanceof GatewayError)) return info("eNetwork");
  const detail = error.message || "";
  // The friendly 429 text already says when to retry; the server's English copy would only repeat it.
  if (error.status === 429) return info("e429", "", { t: { durationMs: (error.retryAfterS || DEFAULT_RETRY_S) * 1000 } });
  if (error.status === 401) return info("eAuth");
  if (error.code === "no_token") return info("eNoToken");
  if (error.code === "no_providers") return info("eNoProviders", detail);
  if (error.code === "provider_not_configured") return info("eNotConfigured", detail);
  if (error.code === "model_not_found") return info("eUnknownModel", detail);
  if (error.code === "all_providers_failed") return info("eAllFailed", detail);
  if (error.code === "stream_error") return info("eStream", detail);
  if (error.code === "empty_answer") return info("eEmpty");
  return info("eGeneric", detail || `HTTP ${error.status}`);
}

/** Reads a whole SSE body: deltas go to `onDelta`; throws when it ends cut off or with no text. */
export async function readSseBody(body: ReadableStream<Uint8Array>, onDelta: (delta: string) => void): Promise<void> {
  let gotText = false;
  const emit = (delta: string): void => {
    if (delta.trim()) gotText = true;
    onDelta(delta);
  };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (handleSseLine(line, emit)) finished = true;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim() && handleSseLine(buffer.replace(/\r$/, ""), emit)) finished = true;
  // A clean end of stream with neither [DONE] nor a finish_reason means the provider dropped mid-answer.
  if (!finished) throw new GatewayError(502, "stream_error", "", 0);
  if (!gotText) throw new GatewayError(502, "empty_answer", "", 0);
}
