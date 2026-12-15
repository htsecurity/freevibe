import type { WorkBoard, JobState } from "../direct/work-types.js";
/**
 * Response and event types of the app plane (web spec §2). Types only and no imports, so the browser
 * client can `import type` them without pulling zod or node modules. Later slices add their types here.
 */

export type WireLang = "es" | "en";

export interface WireLocalized {
  readonly es: string;
  readonly en: string;
}

/** §2.1 error codes (the HTTP status is chosen by the server). */

export type ApiErrorCode =
  | "invalid"
  | "auth"
  | "session-ended"
  | "forbidden"
  | "not-found"
  | "wrong-host"
  | "too-large"
  | "unsupported-media"
  | "timeout"
  | "rate-limit"
  | "nonce-expired"
  | "busy"
  | "refused"
  | "already-answered"
  | "limit"
  | "cancelled"
  | "not-offered"
  | "invalid-note"
  | "invalid-field"
  | "invalid-answer"
  | "rejected"
  | "project-locked"
  | "too-early"
  | "internal";

export interface ApiError {
  readonly code: ApiErrorCode;
  readonly message: WireLocalized;
  /** Field paths of an invalid body or query (never values). */
  readonly fields?: readonly string[];
  /** 423 project-locked: who holds a related folder (D11). */
  readonly heldBy?: HeldBy;
  /** Route-specific facts of a refusal (a rejected key: verdict, redacted reason, attempts left). */
  readonly detail?: Readonly<Record<string, string | number | boolean>>;
}

export type ApiEnvelope<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ApiError };

/* ───────────────────────── Auth (§2.2) ───────────────────────── */

export interface ChallengeResponse {
  readonly proof: string;
  readonly serverNonce: string;
}

export interface MintResponse {
  readonly code: string;
}

export interface ExchangeResponse {
  readonly appToken: string;
  /** Idle expiry if unused (ms since the epoch); each request moves it on. */
  readonly expiresAt: number;
  /** The code was minted by `freevibe web <folder>`: its folder is being opened for this session (S5-R2-01, S5-R2-05). */
  readonly opensFolder: boolean;
  /** That folder's chain id (S5-R3-04): the launch's cards carry it, so this tab knows they are its own. */
  readonly launchChain?: string;
}

export interface LogoutResponse {
  readonly loggedOut: true;
}

/* ───────────────────────── Meta (§2.2) ───────────────────────── */

export type WebParityKindWire = "action" | "panel" | "card" | "terminal-only";
export type SandboxEngineWire = "colima" | "docker" | "none";

export interface CommandMeta {
  readonly id: string;
  readonly names: { readonly es: readonly string[]; readonly en: readonly string[] };
  readonly group: string;
  readonly risky: boolean;
  /** One of the basic commands: the only ones a bare "/" offers (the TUI's BASIC_COMMANDS). */
  readonly basic: boolean;
  readonly summary: WireLocalized;
  /** Position in the palette's priority list; null when the command has none. */
  readonly paletteRank: number | null;
  readonly web: WebParityKindWire;
  readonly webReason?: WireLocalized;
}

export interface ShortcutMeta {
  readonly keys: string;
  readonly action: WireLocalized;
}

export interface MetaFeatures {
  readonly nativePicker: boolean;
  readonly sandboxEngine: SandboxEngineWire;
  readonly webShell: boolean;
}

export interface MetaResponse {
  readonly version: string;
  readonly platform: string;
  readonly lang: WireLang;
  /** The canonical origin (D29): the only one the app plane answers. */
  readonly appOrigin: string;
  readonly features: MetaFeatures;
  /** S8: the admin routes (Proveedores actions, Ajustes, Sistema) are served; absent without them. */
  readonly admin?: true;
  /** S8 Ayuda (P81): the short help's groups (command ids) and the titles of every group, as the TUI's. */
  readonly help?: {
    readonly key: readonly { readonly title: WireLocalized; readonly ids: readonly string[] }[];
    readonly groups: readonly { readonly id: string; readonly title: WireLocalized }[];
  };
  readonly commands: readonly CommandMeta[];
  /** The order Shift+Tab cycles through: the three basic modes (never Auto, Full or Accept all). */
  readonly modeCycle: readonly string[];
  readonly shortcuts: readonly ShortcutMeta[];
  readonly promptGuard: { readonly keyGuardMs: number; readonly typingPauseMs: number; readonly typingKeyGuardMs: number };
  /** Each mode's line, the TUI /modo picker's own words (P44, S6-R1-08). */
  readonly modeDetails: Readonly<Record<PermissionModeWire, WireLocalized>>;
}

/* ───────────────────────── Gateway connection (§2.6, D13) ───────────────────────── */

/** A CardSpec option on the wire (§1.5; card-spec.ts is the source, structurally the same). */
export interface WireCardOption {
  readonly value: string;
  readonly label: WireLocalized;
  readonly detail?: WireLocalized;
  readonly tone?: "normal" | "danger";
}

/** A CardSpec on the wire; the browser build cannot import core modules. */
export interface WireCard {
  readonly title: WireLocalized;
  readonly body: readonly WireLocalized[];
  readonly tone: "normal" | "careful" | "danger";
  readonly options: readonly WireCardOption[];
  readonly defaultValue: string;
  readonly cancelValue: string;
  readonly keyGuardMs: number;
}

/** A pending prompt as the client renders it (§1.5): no binding, no detail in this slice. */
export interface WirePrompt {
  readonly id: string;
  readonly kind: string;
  readonly card: WireCard;
  readonly expiresAt?: number;
}

/** An action waiting for a click (§2.9). Until `/app/api/events` (S5) the prompt rides in the answer. */
export interface AwaitingConsent {
  readonly status: "awaiting-consent";
  readonly promptId: string;
  readonly prompt: WirePrompt;
}

/** `POST /app/api/prompts/:id/answer`. */
export interface PromptAnswered {
  readonly closed: true;
}

/** `PUT /app/api/settings` (P80): what was saved; nothing restarts for a language change. */
export interface SettingsSaved {
  readonly lang: WireLang;
  readonly restart: "none";
}

export interface ConnectionInfo {
  readonly baseUrl: string;
  readonly tokenMasked: string;
}

export interface ConnectionToken {
  readonly token: string;
}

/* ───────────────────────── Projects and folders (§2.3, S5) ───────────────────────── */

export type PresenceClientWire = "tui" | "headless" | "web";

/** Another freevibe agent holds a related folder (D11, F4): the web refuses agent work there (423). */
export interface HeldBy {
  readonly client: PresenceClientWire;
  readonly since: number;
  readonly relation: "same" | "parent" | "child";
}

export interface SessionActivity {
  readonly owner: WorkBoard["owner"];
  readonly state: JobState;
  readonly model?:string;
  readonly at:number;
  readonly files:number;
}
export interface ProjectSummary {
  /** Only the local, open session on a trusted root can supply a branch. */
  readonly branch?:string;
  readonly currentSession?:string;
  /** A parallel copy is checking access, not yet executing the user's request. */
  readonly checkingAccount?:true;
  readonly activity?:SessionActivity;
  readonly pid: string;
  readonly name: string;
  /** The folder as the user knows it (`~/…`); shown, never sent back (requests use the pid). */
  readonly displayPath: string;
  readonly trusted: boolean;
  readonly lastOpenedAt?: number;
  readonly live: "open" | "parked" | "closed";
  readonly running: boolean;
  readonly pendingPrompt: boolean;
  readonly chatOnly: boolean;
  readonly sessionCount: number;
  readonly heldBy?: HeldBy;
}

export type OpenProjectResponse =
  | { readonly status: "open"; readonly pid: string }
  | { readonly status: "awaiting-consent"; readonly promptId: string };

export interface FsPickResponse {
  readonly path?: string;
  readonly cancelled?: true;
  readonly unavailable?: true;
}

export interface FsBrowseEntry {
  readonly name: string;
  /** Opaque server id of the folder; null for a protected one (not openable). */
  readonly token: string | null;
  readonly git: boolean;
  readonly protected: boolean;
  readonly hidden: boolean;
}

export interface FsBrowseResponse {
  readonly token: string;
  readonly display: string;
  readonly parentToken?: string;
  readonly entries: readonly FsBrowseEntry[];
  /** The listing stopped at the entry cap. */
  readonly truncated?: true;
}

export interface NewProjectResponse {
  readonly path: string;
}

/* ───────────────────────── Session (§2.4, S5) ───────────────────────── */

/** A card option as the client renders it, with the §1.5 extras. */
export interface WirePromptOption extends WireCardOption {
  readonly note?: { readonly prompt: WireLocalized; readonly required: boolean };
  readonly field?: { readonly kind: "text"; readonly label: WireLocalized; readonly maxLength: number };
  readonly requires?: "full-diff";
}

/** A pending prompt on the wire (§2.7 PromptWire): redacted; a file diff is cut at PROMPT_DIFF_MAX_ROWS rows. */
export interface PromptWire {
  readonly id: string;
  readonly kind: string;
  readonly scope: { readonly kind: "hub" } | { readonly kind: "project"; readonly pid: string };
  readonly lifetime: "turn" | "ui";
  readonly card: Omit<WireCard, "options"> & { readonly options: readonly WirePromptOption[] };
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly expiresAt?: number;
}

/** One numbered frame of a project or hub stream (§2.7, D26). */
export interface WireFrame {
  readonly seq: number;
  readonly at: number;
  readonly session?: string;
  readonly e: { readonly type: string } & Readonly<Record<string, unknown>>;
}

export interface QueuedItemWire {
  readonly steerable?: true;
  readonly id: string;
  readonly text: string;
}

export interface TranscriptItemWire {
  readonly kind: string;
  readonly [field: string]: unknown;
}

/** The project home's welcome card (§2.4 `welcome`, P14): the TUI welcome's facts; the folder is `~/…`. */
export interface WelcomeWire {
  readonly version: string;
  readonly folder: string;
  readonly git: boolean;
  readonly branch?: string;
  /** The folder is inside a git repository, below its root. */
  readonly subfolder: boolean;
  readonly mode: PermissionModeWire;
  readonly model: string;
  readonly modelName?: string;
  readonly free?: boolean;
  readonly ready: readonly { readonly name: string; readonly keyless: boolean }[];
  readonly local?: { readonly model: string; readonly contextTokens?: number };
  /** AGENTS.md and the other instruction files loaded, relative to the project. */
  readonly instructions: readonly string[];
  readonly roles: { readonly advisor?: string; readonly architect?: string };
  readonly isolated: boolean;
  readonly sandbox?: "online" | "offline";
  readonly effort?: EffortWire;
  readonly budgetUsd?: number;
  readonly goal?: string;
  /** The project's previous session, updated less than 24 h ago; its first prompt is redacted. */
  readonly lastSession?: { readonly ageMs: number; readonly firstPrompt: string };
  /** R2: the team is off and no free model was ready: the card says so, and its model row says «Sin modelo». */
  readonly noModel?: true;
  /** Once, after an upgrade kept a customised model team on (app.json modelTeamNotice): the card says so. */
  readonly teamKept?: true;
}

export interface ProjectState {
  readonly work?:WorkBoard;
  readonly pid: string;
  readonly name: string;
  readonly displayPath: string;
  readonly chatOnly: boolean;
  /** The status snapshot both clients draw (mode, effort, model, location…); absent before a session opens. */
  readonly snapshot?: StatusWire;
  readonly session: { readonly id?: string; readonly resumed: boolean; readonly draftFrom?:string };
  readonly transcript: readonly TranscriptItemWire[];
  /** Pass as `before` to `/transcript` for older items; absent when the first page holds them all. */
  readonly transcriptBefore?: string;
  /** While a turn runs: open the stream with `x-fv-last-event: startSeq - 1` (§2.8). */
  readonly turn?: { readonly active: true; readonly startSeq: number };
  readonly pending: readonly PromptWire[];
  readonly queue: readonly QueuedItemWire[];
  /** The welcome card (P14); absent before a session opens. */
  readonly welcome?: WelcomeWire;
  readonly lastSeq: number;
}

/** `POST /projects/:pid/files` (§2.4, P02): the `@` word to replace and the project entries that match. */
export interface FileCompleteResponse {
  readonly replace: { readonly from: number; readonly to: number };
  readonly items: readonly { readonly label: string; readonly value: string; readonly protected: boolean }[];
}

export interface TranscriptPage {
  readonly items: readonly TranscriptItemWire[];
  /** Pass as `before` for the next older page; absent on the oldest one. */
  readonly before?: string;
}

export type InputAcceptedWire = ({ readonly accepted: "run" } | { readonly accepted: "queued"; readonly position: number }) & {readonly draftPending?: true};

/* ───────────────────────── Hub stream (§2.7 HostEvent) ───────────────────────── */

export type HostEventWire =
  | { readonly type: "projects"; readonly items: readonly ProjectSummary[] }
  | { readonly type: "prompt-open"; readonly prompt: PromptWire }
  | { readonly type: "prompt-closed"; readonly id: string; readonly value: string; readonly by: "client" | "cancel" | "expired" }
  | { readonly type: "project-opened"; readonly pid: string; readonly promptId?: string; readonly chain?: string }
  | { readonly type: "project-open-failed"; readonly reason: "cancelled" | "locked" | "refused" | "limit" | "failed"; readonly promptId?: string; readonly chain?: string; readonly heldBy?: HeldBy }
  | { readonly type: "restart"; readonly pid: string; readonly when: "now" | "after-turn" | "done" }
  | { readonly type: "shutdown" }
  /** S7 IA local "Descargar": a running `ollama pull` (§8.3); phase `success` or `failed` ends it. */
  | { readonly type: "local-progress"; readonly pct: number; readonly phase: string }
  | { readonly type: "reset" };

/* ───────────────────────── What the client reads of the project stream (§2.7, §5.3) ─────────────────────────
 * The browser cannot import core types, so these are the parts it renders, written out. They are
 * supersets-by-subset of the core shapes: tests/web-protocol-compat.test.ts assigns each core type to its
 * wire type, so a core change that breaks the client fails the typecheck.
 */

export type PermissionModeWire = "ask" | "auto-edit" | "auto" | "full" | "accept-all" | "plan";
export type EffortWire = "low" | "medium" | "high" | "max";

export interface AnswerOriginWire {
  readonly provider: string;
  readonly model: string;
  readonly served?: string;
}

/** The footer's snapshot (agent/service/status.ts StatusSnapshot), the parts the page shows. */
export interface StatusWire {
  readonly vision?:true;
  readonly model: string;
  readonly mode: PermissionModeWire;
  readonly effort?: EffortWire;
  /** Absent: the agent runs on this computer; else the sandbox with or without internet. */
  readonly sandbox?: "online" | "offline";
  readonly chatOnly: boolean;
  readonly running: boolean;
  readonly turnRequests: number;
  readonly sessionCostUsd?: number;
  readonly budgetUsd?: number;
  readonly context?: { readonly estimate: number; readonly limit?: number };
  readonly last?: { readonly origin: AnswerOriginWire; readonly privacy: string };
  readonly facts?: { readonly name?: string; readonly isFree: boolean };
  /** P76: each ready provider's first usage meter; the page shows those near their limit, as the TUI footer does. */
  readonly meters?: readonly StatusMeterWire[];
  /** R2: the team is off and no free model was ready: the Modelo control says «Sin modelo», whatever `model` holds. */
  readonly noModel?: true;
}

export interface UsageMeterWire {
  readonly unit: string;
  readonly window: string;
  readonly model?: string;
  readonly used: number;
  readonly limit?: number;
  readonly remaining?: number;
  readonly resetsAt?: number;
  readonly basis: "live" | "freevibe-only" | "estimate";
  readonly shared: boolean;
  /** S8-R2-01 (the TUI's meterText / resetText): where the limit and the reset came from, and when it was read live. */
  readonly limitBasis?: "live" | "catalog";
  readonly resetBasis?: "header" | "body" | "catalog-calendar";
  readonly observedAt?: number;
  /** The catalog quota's scope (who else spends it) and its reset rule. */
  readonly scope?: "key" | "account" | "organization" | "project" | "ip";
  readonly resetRule?: "rolling" | "calendar-utc" | "calendar-pacific";
}

/** One provider's first usage meter on the status line. */
export interface StatusMeterWire {
  readonly provider: string;
  readonly meter: UsageMeterWire;
}

export interface DiffLineWire {
  readonly kind: "context" | "add" | "remove";
  readonly line: number;
  readonly text: string;
}

export interface FileDiffWire {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly isNewFile: boolean;
  readonly lines: readonly DiffLineWire[];
}

export interface ToolResultWire {
  readonly ok: boolean;
  readonly summary: WireLocalized;
  readonly reason?: WireLocalized;
  readonly diff?: FileDiffWire;
}

export interface TurnSummaryWire {
  readonly requests: number;
  readonly filesChanged: readonly { readonly path: string; readonly added: number; readonly removed: number }[];
  readonly commandsRun: number;
  readonly ms: number;
  readonly stoppedBy?: string;
}

/* ───────────────────────── Session tools and composer controls (§2.4, S6) ───────────────────────── */

/** `GET /sessions` (P17): one stored session of the project (session-store SessionSummary). */
export interface SessionSummaryWire {
  readonly activity?:SessionActivity;
  readonly id: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly firstPrompt: string;
  readonly requests: number;
}

/** `POST /resume`, `POST /continue`: how the session action ended (`none`: nothing earlier to continue). */
export type ResumeWire =
  | { readonly status: "resumed"; readonly id: string }
  | { readonly status: "refused"; readonly code: string }
  | { readonly status: "none" };

/** A service action's answer (§1.4 ActionResult). */
export type ActionResultWire =
  | { readonly status: "applied" }
  | { readonly status: "awaiting-consent"; readonly promptId: string }
  | { readonly status: "refused"; readonly code: string }
  | { readonly status: "needs-key"; readonly provider: string };

/** `POST /mode/cycle` (D18): the action and the mode the session is in after it. */
export interface ModeCycleWire {
  readonly result: ActionResultWire;
  readonly mode?: PermissionModeWire;
}

/** `GET /changes` (P21): `index` is opaque, issued once per file and never reused (F13). */
export interface ChangedFileWire {
  /** A ticket for the current text after reopening. There is no historical diff for this entry. */
  readonly current?:string;
  readonly index: number;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export interface UndoPlanFileWire {
  readonly rel: string;
  readonly state: "unchanged" | "changed" | "missing" | "blocked";
  readonly action: "restore" | "remove";
}

/** `GET /undo` (P22). */
export type UndoPlanWire =
  | { readonly id: string; readonly createdAt: number; readonly files: readonly UndoPlanFileWire[] }
  | { readonly unavailable: "sandbox" | "none" | "chat-only" };

/** `GET /context` (P20). */
export interface ContextWire {
  readonly usedTokens: number;
  readonly window?: number;
  readonly percent?: number;
  readonly compactable: boolean;
}

/** `POST /compact` (P19). */
export type CompactWire =
  | { readonly status: "compacted"; readonly beforeTokens: number; readonly afterTokens: number }
  | { readonly status: "failed" }
  | { readonly status: "refused"; readonly code: string };

/** `GET /thoughts` (P09): redacted and terminal-stripped. */
export interface ThoughtWire {
  readonly index: number;
  readonly total: number;
  readonly text: string;
  readonly chars: number;
  readonly ms: number;
}

/** `GET /thoughts`: a thought, or none yet (S6-R1-12: 200, so the browser logs no error). */
export type ThoughtAnswerWire = ThoughtWire | { readonly thought: null; readonly total: 0 };

/** `GET /security` (P67's facts). */
export type SecurityWire =
  | { readonly kind: "host" }
  | { readonly kind: "sandbox"; readonly tier: string; readonly grade: string; readonly network: "none" | "bridge" };

/** `GET /loops` (P34). */
export interface LoopsWire {
  readonly detectors: readonly string[];
  readonly autoAdvisor: boolean;
  readonly advisorModel?: string;
}

/** An info card line (`card` frames, S6). */
export interface InfoCardLineWire {
  readonly label?: WireLocalized;
  readonly text: WireLocalized;
  readonly tone?: "warn" | "ok";
}

/** `card` frames: what a typed /seguridad, /loops, /salida, /estadisticas or /contexto answers. */
export interface InfoCardWire {
  readonly kind: string;
  readonly title: WireLocalized;
  readonly lines: readonly InfoCardLineWire[];
  readonly text?: string;
}
