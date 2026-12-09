/**
 * The S8 services of the app plane (web spec §2.6, §9): providers and keys, settings, tools, system and
 * onboarding. `serve`/`start` pass `AppPlaneOptions.admin`; without it these routes answer 404. Every
 * reach outside the process (the runtime, key storage, the verifier's fetch, the listener owner check, the
 * running gateway, shutdown) is injected, so tests never touch the real home or the network.
 */
import type { RestartReason } from "../agent/service/session-lifecycle.js";
import type { Runtime } from "../lib/runtime.js";
import type { FetchLike } from "../gateway/upstream.js";
import type { OwnerCheck } from "../lib/loopback-owner.js";
import type { DetectContext } from "../configure/types.js";
import type { SpawnPlan } from "../configure/ide/editors.js";
import type { Cooldowns } from "../gateway/cooldown.js";
import type { UsageStore } from "../gateway/usage.js";
import type { ReloadContext } from "../gateway/reload.js";
import type { Provider } from "../catalog/schema.js";
import type { OllamaStatus } from "../providers/ollama.js";
import type { DoctorSection } from "../commands/doctor.js";
import type { ShellOption } from "./protocol-admin.js";
import type { SettingsStore } from "./ops/settings.js";
import type { WindowCounter } from "./rate-limit.js";
import type { KeyAttempts } from "./key-attempts.js";
import type { TestRunner } from "./ops/provider-test.js";
import type { PreviewStore } from "./ops/previews.js";
import type { OpenRouterKeyPoll } from "./ops/openrouter-poll.js";

/** S7's single-use consent for "Conectar OpenRouter y activar" (§8.4): bound to {pid, ref}, 10 min. */
export interface ModelConsentStore {
  /** The binding of a live consent, removed so it can never be used again; undefined when unknown or expired. */
  consume(consentId: string): { readonly pid: string; readonly ref: string } | undefined;
}

/** The parts of the daemon's RunningGateway the admin routes read. */
export interface AdminGateway {
  readonly port: number;
  readonly baseUrl: string;
  readonly usage: UsageStore;
  readonly cooldowns: Cooldowns;
  reload(next: ReloadContext): void;
}

export interface KeyStore {
  save(provider: Provider, values: Readonly<Record<string, string>>): Promise<void>;
  remove(provider: Provider): Promise<{ readonly removed: readonly string[]; readonly fromEnv: readonly string[] }>;
  /** A custom provider's `<ID>_API_KEY`. */
  saveCustom(env: string, value: string): Promise<void>;
  removeCustom(env: string): Promise<void>;
  /** The variable names keys.env holds now (a key also set in the environment hides its file copy from the runtime). */
  storedNames(): Promise<ReadonlySet<string>>;
}

export interface AdminOptions {
  /** The current runtime, re-read on every use (default: loadRuntime with `owner`). */
  readonly runtime?: () => Promise<Runtime>;
  /** Key verification, custom-provider checks and provider tests (default: global fetch). */
  readonly fetchImpl?: FetchLike;
  /** SC-24 listener owner check (default: the real one). */
  readonly owner?: OwnerCheck;
  readonly keyStore?: KeyStore;
  readonly settings?: SettingsStore;
  /** The daemon's gateway, once it is listening. */
  readonly gateway?: () => AdminGateway | undefined;
  /** S5's restart fan-out over live projects (§1.7 steps 1–2); without it nothing is live: "now". */
  readonly restartProjects?: (reason: RestartReason) => Promise<"now" | "after-turn">;
  /** S7's consent store and S5's model switch, for a key saved with a `consentId` (JOIN). */
  readonly modelConsents?: ModelConsentStore;
  readonly switchModel?: (pid: string, ref: string) => Promise<boolean>;
  /** Stops this process the way Ctrl+C does (serve's own stop path); scheduled after the answer. */
  readonly shutdown?: () => void;
  /** Stands in for `doctorSections()` (the checks of `freevibe doctor`). */
  readonly doctor?: () => Promise<readonly DoctorSection[]>;
  /** The machine configure and IDE plans are made for (default: this process's home and env). */
  readonly machine?: DetectContext;
  readonly runIdeInstall?: (plan: SpawnPlan) => Promise<number>;
  readonly shells?: () => Promise<readonly ShellOption[]>;
  /** Ollama for onboarding (default: listOllamaModels on 127.0.0.1:11434 with the owner check, 1.5 s). */
  readonly ollama?: () => Promise<OllamaStatus>;
  /** The plane's audit file, for Sistema › Registro de actividad. */
  readonly auditFile?: string;
}

/** What the routes get: the options with defaults, plus the plane's redactor hooks and limiters. */
export interface AdminServices extends Required<Pick<AdminOptions, "runtime" | "keyStore" | "settings" | "shells">> {
  readonly options: AdminOptions;
  /** Adds submitted secrets to the plane's redactor for the life of the process (SC-12). */
  readonly learnSecrets: (values: readonly string[]) => void;
  /** The plane's redactor (mint secret, gateway tokens, provider keys, learned secrets). */
  readonly redact: (text: string) => string;
  /** 6 key verifications a minute per app session (SC-22, D19). */
  readonly verifications: WindowCounter;
  readonly keyAttempts: KeyAttempts;
  readonly tests: TestRunner;
  /** Server-held configure and IDE plans (§2.6): the client only ever names one by its id. */
  readonly previews: PreviewStore;
  readonly clock: () => number;
  /** The restart fan-out of §1.7: catalog cache, live projects, then the standalone `/v1` context. */
  readonly reload: (reason?: RestartReason) => Promise<"now" | "after-turn">;
  /** Uso y cuotas › Actualizar: OpenRouter's key endpoint, as the TUI's `/uso` refresh (S8-R2-01). */
  readonly pollOpenRouterKey: OpenRouterKeyPoll;
}
