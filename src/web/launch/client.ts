/**
 * The CLI half of the mint challenge (web spec SC-2, SC-24, F10). Before anything opens:
 *   1. the listener on the canonical IP literal and port must belong to this user (another user's →
 *      port-taken, without contacting it);
 *   2. GET /app/auth/challenge?n=<random> must prove HMAC(mintSecret, "fv-challenge:" + n);
 *   3. POST /app/auth/mint with x-fv-mint = HMAC(mintSecret, "fv-mint:" + serverNonce) returns the code.
 * A wrong proof or an answer that is not freevibe is port-taken: the browser is never sent there. A 429,
 * a 5xx, a timeout or nonce-expired is transient: retried after 0.5, 1 and 2 s, then `retry`.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { AppMint } from "../../lib/app-mint.js";
import type { LoopbackIp } from "../../lib/loopback.js";
import type { OwnerCheck } from "../../lib/loopback-owner.js";
import { hmacBase64url, safeEqual, type LaunchBinding } from "../auth.js";
import { loopbackRequest, type LoopbackResponse } from "./http.js";

export const LAUNCH_BACKOFF_MS: readonly number[] = [500, 1_000, 2_000];
const DEFAULT_TIMEOUT_MS = 5_000;

export type LaunchCodeResult = { readonly kind: "code"; readonly code: string } | { readonly kind: "port-taken" } | { readonly kind: "retry" };

export interface LaunchClientDeps {
  readonly owner: OwnerCheck;
  readonly sleep: (ms: number) => Promise<void>;
  readonly timeoutMs?: number;
}

type Step<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: "transient" } | { readonly kind: "foreign" };

const challengeSchema = z.object({ ok: z.literal(true), data: z.object({ proof: z.string(), serverNonce: z.string().max(256) }) });
const mintSchema = z.object({ ok: z.literal(true), data: z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }) });

function hostOf(appOrigin: string): { readonly host: LoopbackIp; readonly port: number } {
  const url = new URL(appOrigin);
  return { host: url.hostname === "[::1]" ? "::1" : "127.0.0.1", port: Number(url.port) };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** 429, 5xx and the mint's 409 nonce-expired are the server being busy; anything else unexpected is foreign. */
function classify<T>(response: LoopbackResponse | undefined, schema: z.ZodType<T>, transientStatus: readonly number[] = []): Step<T> {
  if (response === undefined || response.status === 429 || response.status >= 500 || transientStatus.includes(response.status)) return { kind: "transient" };
  if (response.status !== 200) return { kind: "foreign" };
  const parsed = schema.safeParse(parseJson(response.text));
  return parsed.success ? { kind: "ok", value: parsed.data } : { kind: "foreign" };
}

async function attempt(record: Pick<AppMint, "appOrigin" | "mintSecret">, binding: LaunchBinding, timeoutMs: number): Promise<Step<string>> {
  const secret = Buffer.from(record.mintSecret, "base64url");
  const n = randomBytes(32).toString("base64url");
  const send = (method: "GET" | "POST", path: string, headers?: Record<string, string>, body?: string) =>
    loopbackRequest({ appOrigin: record.appOrigin, method, path, timeoutMs, ...(headers ? { headers } : {}), ...(body !== undefined ? { body } : {}) }).catch(() => undefined);
  const challenge = classify(await send("GET", `/app/auth/challenge?n=${n}`), challengeSchema);
  if (challenge.kind !== "ok") return challenge;
  const { proof, serverNonce } = challenge.value.data;
  if (!safeEqual(proof, hmacBase64url(secret, `fv-challenge:${n}`))) return { kind: "foreign" };
  const body = JSON.stringify({ serverNonce, ...binding });
  const mint = classify(await send("POST", "/app/auth/mint", { "x-fv-mint": hmacBase64url(secret, `fv-mint:${serverNonce}`) }, body), mintSchema, [409]);
  return mint.kind === "ok" ? { kind: "ok", value: mint.value.data.code } : mint;
}

export async function requestLaunchCode(record: Pick<AppMint, "appOrigin" | "mintSecret">, binding: LaunchBinding, deps: LaunchClientDeps): Promise<LaunchCodeResult> {
  const { host, port } = hostOf(record.appOrigin);
  const owner = await deps.owner(host, port);
  if (owner === "other") return { kind: "port-taken" };
  if (owner === "none") return { kind: "retry" };
  const delays = [0, ...LAUNCH_BACKOFF_MS];
  for (const delay of delays) {
    if (delay > 0) await deps.sleep(delay);
    const step = await attempt(record, binding, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    if (step.kind === "ok") return { kind: "code", code: step.value };
    if (step.kind === "foreign") return { kind: "port-taken" };
  }
  return { kind: "retry" };
}
