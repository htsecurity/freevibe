/**
 * Response types of the S8 routes (web spec §2.6, §9): providers and keys, usage, privacy, settings,
 * tools, system and onboarding. Types only, so the browser client can `import type` them.
 */
import type { AwaitingConsent, UsageMeterWire, WireLang, WireLocalized } from "./protocol.js";

/** Moved to protocol.ts with the status line's meters (P76); re-exported for the Uso page's importers. */
export type { UsageMeterWire } from "./protocol.js";

/* ───────────────────────── Providers (§9.1) ───────────────────────── */

export type ProviderTierWire = "free" | "free-paid" | "paid" | "local";
export type ProviderStatusWire = "connected" | "keyless" | "no-key" | "disabled" | "local-running" | "local-off";
export type PrivacyVerdictWire = "local" | "no-training" | "may-train" | "unknown";

export interface ProviderExtraField {
  readonly name: string;
  readonly label: WireLocalized;
  readonly secret: boolean;
}

/** One row of Proveedores. No key value, masked or not, ever (SC-12, D19). */
export interface ProviderRowWire {
  readonly id: string;
  readonly name: string;
  readonly tier: ProviderTierWire;
  readonly kind: "cloud" | "local";
  readonly recommended: boolean;
  readonly custom: boolean;
  readonly status: ProviderStatusWire;
  /** Where the key comes from: `env` keys cannot be removed from the page. */
  readonly keySource: "env" | "file" | "none";
  /** keys.env holds a value for it (Quitar clave), even when the environment's copy wins (§9.3). */
  readonly keyInFile?: true;
  readonly needsKey: boolean;
  /** The variable the key is saved as (the dialog posts it as the `values` key). */
  readonly keyEnv?: string;
  readonly extraFields: readonly ProviderExtraField[];
  readonly privacy: PrivacyVerdictWire;
  /** SC-24: its loopback listener belongs to another user of this computer, so no key is offered for it. */
  readonly otherUser?: true;
  readonly privacyNote: WireLocalized;
  readonly summary: WireLocalized;
  readonly urls: { readonly keys: string; readonly docs: string; readonly signup: string; readonly privacy?: string };
}

export interface KeyCreditWire {
  readonly limitUsd?: number | null;
  readonly remainingUsd?: number | null;
  readonly usageUsd?: number;
  readonly isFreeTier?: boolean;
}

/** What the model switch bound to a `consentId` did (§8.4 "Conectar OpenRouter y activar"). */
export type ConsentSwitchWire = "switched" | "expired" | "unavailable";

/** `POST /providers/:id/key` when the key was saved (ok or unreachable). */
export interface KeySaved {
  readonly verdict: "ok" | "unreachable";
  readonly proven: boolean;
  readonly ms: number;
  readonly credit?: KeyCreditWire;
  readonly restart: "now" | "after-turn";
  /** Set when the request carried a `consentId`. */
  readonly consent?: ConsentSwitchWire;
}

/** The 422 `rejected` detail: nothing was saved. */
export interface KeyRejectedDetail {
  readonly verdict: "rejected" | "error";
  readonly reason: string;
  readonly attemptsLeft: number;
}

export interface CustomSaved {
  readonly id: string;
  readonly restart: "now" | "after-turn";
}

export type ProviderTestVerdict = "ok" | "rate_limited" | "rejected" | "unreachable" | "error";

export interface ProviderTestRowWire {
  readonly provider: string;
  readonly name: string;
  readonly verdict: ProviderTestVerdict;
  readonly ms: number;
  readonly detail?: string;
  /** S8-R2-07: a detail freevibe wrote, in both languages; the page shows it instead of `detail`. */
  readonly detailText?: WireLocalized;
  readonly chat?: { readonly verdict: ProviderTestVerdict; readonly ms: number; readonly model: string; readonly detail?: string };
}

/** The latest provider test of this process (§9.5); rows arrive as they finish. */
export interface ProviderTestRun {
  readonly state: "idle" | "running" | "done";
  readonly chat: boolean;
  readonly startedAt?: number;
  readonly rows: readonly ProviderTestRowWire[];
}

/** `POST /providers/test` and the other routes that ask first (§2.9). */
export type AdminConsent = AwaitingConsent;

/* ───────────────────────── Usage and privacy ───────────────────────── */


export interface UsageModelWire {
  readonly model: string;
  readonly state: string;
  readonly until?: number;
  readonly reason?: string;
}

export interface UsageRowWire {
  readonly provider: string;
  readonly name: string;
  readonly state: string;
  /** For `resting`: when it ends; for `exhausted`: when the provider said it comes back. */
  readonly until?: number;
  /** `resting`: the failure that benched it; `attention`: auth, balance, verification or paid-only. */
  readonly reason?: string;
  readonly today: { readonly requests: number; readonly ok: number; readonly rateLimited: number; readonly failed: number; readonly tokens?: number; readonly tokensUnknown?: number };
  readonly meters: readonly UsageMeterWire[];
  /** The rest of the TUI's `/uso` row and detail (S8-R2-01). */
  readonly models?: readonly UsageModelWire[];
  readonly privacy?: string;
  readonly servedModel?: string;
  /** A local provider: whether the last answer stayed on this computer (not Ollama Cloud). */
  readonly local?: { readonly staysLocal: boolean };
  /** The catalog publishes quotas for it (a row without meters then reads "sin cifra que podamos mostrar"). */
  readonly published?: boolean;
  readonly sources?: readonly { readonly quota: string; readonly url: string }[];
}

export interface PrivacyRowWire {
  readonly provider: string;
  readonly name: string;
  readonly verdict: PrivacyVerdictWire;
  readonly note: WireLocalized;
  readonly optOutUrl?: string;
  readonly policyUrl?: string;
  readonly ready: boolean;
}

/* ───────────────────────── Settings (§5.6) ───────────────────────── */

export type SavedModeWire = "ask" | "auto-edit" | "auto" | "plan";

export interface SettingsView {
  readonly lang: WireLang;
  readonly mode: SavedModeWire;
  readonly stepCap?: number;
  readonly localNumCtx?: number;
  readonly thinking: boolean;
  readonly shell: string;
  readonly sandboxNetwork: "online" | "offline";
  readonly autoAdvisor: boolean;
  readonly autoSubtasks: boolean;
  readonly spanishOffered: boolean;
  readonly webShell: boolean;
  readonly conversationView?: "steps"|"simple";
  readonly webOnboarded: boolean;
  readonly dashboardTokenInPage: boolean;
  readonly maxStepUsd?: number;
}

export interface SettingsSavedView extends SettingsView {
  readonly restart: "none" | "now" | "after-turn";
}

export interface ShellOption {
  readonly path: string;
  readonly label: string;
}

/* ───────────────────────── Tools (§2.6 tools) ───────────────────────── */

export interface ToolCardWire {
  readonly id: string;
  readonly name: string;
  readonly group: string;
  readonly summary: WireLocalized;
  readonly url?: string;
  /** A `freevibe configure` target exists for it. */
  readonly configurable: boolean;
  /** That target's id, for "Configurar" (P39). */
  readonly configureTarget?: string;
}

export interface ConfigureTargetWire {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly mode: "writes" | "print-only" | "unsupported";
}

export interface ToolsCatalog {
  readonly groups: readonly { readonly id: string; readonly title: WireLocalized; readonly items: readonly ToolCardWire[] }[];
  readonly targets: readonly ConfigureTargetWire[];
  readonly editors: readonly { readonly id: string; readonly name: string }[];
}

export interface PreviewFile {
  readonly path: string;
  /** Redacted: the gateway token is never in a preview (SC-12). */
  readonly before?: string;
  readonly after: string;
  /** The file mode the write would use (0600 when it holds the token). */
  readonly mode: number;
  readonly unchanged: boolean;
}

export interface ConfigurePreview {
  readonly previewId: string;
  readonly status: "writes" | "print-only" | "unsupported";
  readonly files: readonly PreviewFile[];
  readonly notes: readonly WireLocalized[];
  readonly snippet?: string;
  readonly run?: string;
}

export interface IdePreview {
  readonly previewId: string;
  readonly editor: string;
  readonly extension: string;
  /** False when the editor's command line was not found: only the steps are shown. */
  readonly installable: boolean;
  /** The command that would run. */
  readonly command: string;
  readonly steps: readonly WireLocalized[];
}

export type ApplyOutcomeWire =
  | { readonly state: "pending" }
  | { readonly state: "done"; readonly files: readonly { readonly path: string; readonly result: string }[] }
  | { readonly state: "failed"; readonly reason: WireLocalized };

/* ───────────────────────── System ───────────────────────── */

export interface SystemStatus {
  readonly version: string;
  readonly gateway: { readonly port: number; readonly baseUrl: string; readonly routes: number; readonly models: number; readonly cooldowns: number };
  readonly providersReady: number;
  readonly providersTotal: number;
}

export type DoctorStatusWire = "ok" | "warn" | "fail" | "info";

export interface DoctorSectionWire {
  readonly title: WireLocalized;
  /** Both languages, so the page shows its own (D28); a check with one text has it in both. */
  readonly checks: readonly { readonly status: DoctorStatusWire; readonly label: WireLocalized; readonly fix?: WireLocalized }[];
}

export interface AuditLineWire {
  readonly at: number;
  readonly event: string;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
}

export interface ReloadResult {
  readonly restart: "now" | "after-turn";
}

/* ───────────────────────── Onboarding (§5.7) ───────────────────────── */

export interface KeylessOffer {
  readonly provider: string;
  readonly name: string;
  readonly hourly?: number;
  readonly shared: boolean;
  readonly mayTrain: boolean;
}

export interface OnboardingState {
  readonly needsLanguage: boolean;
  readonly onboarded: boolean;
  readonly providersReady: number;
  /** Ready providers that are not only on a keyless allowance: 0 means "no keys yet" (§5.7). */
  readonly keysReady: number;
  readonly keyless?: KeylessOffer;
  readonly openrouter: { readonly connected: boolean; readonly keysUrl: string };
  readonly ollama: { readonly running: boolean; readonly otherUser: boolean; readonly toolModels: readonly string[]; readonly recommended?: string };
  readonly recentProjects: readonly string[];
}
