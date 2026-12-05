import type { FailureKind } from "../gateway/retry.js";

/** Spec §8. Units a quota or a live reading can be counted in. */
export type QuotaUnit = "requests" | "tokens" | "input-tokens" | "output-tokens" | "neurons" | "calls";
export type QuotaWindow = "minute" | "hour" | "day" | "month";
export type UsageOutcome = "ok" | "rate_limited" | "failed";

/**
 * One line of ~/.freevibe/usage/<UTC-YYYY-MM-DD>.jsonl (§8.2). Lines are appended, never
 * rewritten, by every freevibe process. `t` is epoch milliseconds. Keep each line under 1 KB.
 */
export type UsageEvent =
  /** One upstream attempt, written by UsageStore.record (the router calls it for every attempt). */
  | {
      readonly v: 1;
      readonly k: "req";
      readonly t: number;
      readonly src: "app" | "daemon";
      readonly p: string;
      readonly m: string;
      readonly o: UsageOutcome;
      readonly pt?: number;
      readonly ct?: number;
    }
  /** Tokens and the model that really answered, from the interceptor's tap (never double counts JSON bodies). */
  | {
      readonly v: 1;
      readonly k: "tok";
      readonly t: number;
      readonly p: string;
      readonly m: string;
      readonly served?: string;
      readonly pt?: number;
      readonly ct?: number;
    }
  /** A bench the app applied; `exhausted` + `resetsAt` when a provider said when its quota comes back. */
  | {
      readonly v: 1;
      readonly k: "bench";
      readonly t: number;
      readonly p: string;
      readonly m?: string;
      readonly until: number;
      readonly reason: FailureKind;
      readonly exhausted: boolean;
      readonly resetsAt?: number;
    }
  /** A live limit reading from response headers or a key endpoint. */
  | {
      readonly v: 1;
      readonly k: "live";
      readonly t: number;
      readonly p: string;
      readonly m?: string;
      readonly parser: string;
      readonly unit: QuotaUnit;
      readonly window: "minute" | "day";
      readonly limit?: number;
      readonly remaining?: number;
      readonly resetsAt?: number;
    };

export type UsageEventKind = UsageEvent["k"];

/** Where a number on screen came from (§8.4). */
export type Basis = "live" | "freevibe-only" | "estimate";

export interface Meter {
  readonly quotaId: string;
  readonly unit: QuotaUnit;
  readonly window: QuotaWindow;
  readonly model?: string;
  readonly used: number;
  readonly usedBasis: Basis;
  /** Absent ⇒ never render a fraction. */
  readonly limit?: number;
  readonly limitBasis?: "live" | "catalog";
  /** Only from a live reading, never computed from our own count. */
  readonly remaining?: number;
  readonly counted: { readonly from: number; readonly to: number; readonly kind: "calendar" | "rolling" };
  readonly resetsAt?: number;
  readonly resetBasis?: "header" | "body" | "catalog-calendar";
  readonly observedAt?: number;
  /** True when other traffic (same account, organisation or network) spends the same quota. */
  readonly sharedScope: boolean;
}

export type ProviderState =
  | { readonly kind: "ready" }
  | { readonly kind: "no-key" }
  | { readonly kind: "not-running" }
  | { readonly kind: "disabled" }
  | { readonly kind: "no-local-model" }
  | { readonly kind: "attention"; readonly reason: "auth" | "balance" | "verification" | "paid-only" }
  /** Our own cooldown ("en pausa hasta"). */
  | {
      readonly kind: "resting";
      readonly until: number;
      readonly reason: FailureKind;
      readonly scope: "provider" | "model";
      readonly model?: string;
    }
  /** The provider said its quota is used up ("agotado, vuelve"). */
  | { readonly kind: "exhausted"; readonly quotaId?: string; readonly resetsAt?: number };

export type PrivacyClass = "yes" | "no" | "opt-out" | "unknown" | "local" | "leaves-machine";

export interface ProviderUsage {
  readonly provider: string;
  readonly name: string;
  readonly state: ProviderState;
  readonly models: readonly { readonly model: string; readonly state: ProviderState }[];
  readonly meters: readonly Meter[];
  readonly today: {
    readonly requests: number;
    readonly ok: number;
    readonly rateLimited: number;
    readonly failed: number;
    /** Absent when no answer today reported tokens. */
    readonly tokens?: number;
    /** Answers today that reported no token counts. */
    readonly tokensUnknown: number;
  };
  readonly privacy: PrivacyClass;
  readonly lastAnswer?: { readonly requestedModel: string; readonly servedModel?: string; readonly at: number };
}
