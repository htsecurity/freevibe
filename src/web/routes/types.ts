/**
 * The app plane's static route table entries (web spec §3.2 step 3.1). plane.ts runs the pipeline in
 * order and calls `handle` only after every check passed; `access` decides steps 3.5 and 3.7.
 */
import type { SandboxVmPort } from "../sandbox-vm.js";
import type { CatalogUpdates } from "../catalog-updates.js";
import type { LocalPulls } from "../local-pull.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppAuth, AppSession } from "../auth.js";
import type { AuditLog } from "../audit.js";
import type { TokenBucket, WindowCounter } from "../rate-limit.js";
import type { MetaFeatures, WireLang } from "../protocol.js";
import type { ConsentDesk } from "../consent.js";
import type { FolderPicker } from "../fs-pick.js";
import type { AgentHub } from "../hub.js";
import type { HostEvent, HubEvents } from "../hub-events.js";
import type { SseRegistry } from "../sse.js";
import type { AdminServices } from "../admin.js";
import type { LocalModelsDeps } from "../../agent/service/local-models.js";
import type { ModelConsents } from "../model-consents.js";
import type { ArenaService } from "../arena/service.js";

/** `public`: no credential (challenge, exchange); `mint`: the CLI's HMAC route (SC-2); `session`: SC-3. */
export type RouteAccess = "public" | "mint" | "session";

export interface PlaneLimits {
  /** Mutating requests per app session (SC-22: 30/s, burst 90). */
  readonly mutating: { readonly ratePerSecond: number; readonly burst: number };
  /** Mints with a valid x-fv-mint, process-wide. */
  readonly mintPerMinute: number;
  /** Failed exchanges, process-wide, before each further failure waits `exchangeFailureDelayMs`. */
  readonly exchangeFailuresPerMinute: number;
  readonly exchangeFailureDelayMs: number;
  readonly tokenShowPerMinute: number;
  readonly tokenPagePerMinute: number;
}

/** Per-process services every handler may use. */
export interface PlaneServices {
  readonly auth: AppAuth;
  readonly audit: AuditLog;
  readonly limits: PlaneLimits;
  readonly counters: {
    readonly mint: WindowCounter;
    readonly exchangeFailures: WindowCounter;
    readonly tokenShow: WindowCounter;
    readonly tokenPage: WindowCounter;
  };
  readonly mutating: TokenBucket;
  readonly sleep: (ms: number) => Promise<void>;
  readonly version: string;
  readonly lang: () => WireLang;
  /** Saves `config.lang` under the config lock; `lang()` answers it from then on (P80). */
  readonly saveLang: (lang: WireLang) => Promise<void>;
  readonly features: () => Promise<MetaFeatures>;
  readonly gatewayToken: () => string;
  /** Hub-scope consent from a click (§2.9): `confirm/token-rotate` in this slice. */
  readonly consent: ConsentDesk;
  /** Saves and swaps in a new gateway token (F11); undefined when this gateway cannot rotate. */
  readonly rotateGatewayToken?: () => Promise<void>;
  /** Deletes a launch redirect file by its bare name (SC-1); never throws. */
  readonly removeRedirectFile: (name: string) => Promise<void>;
  /** The plane's redactor (mint secret, gateway tokens, provider keys): every hub frame passes it. */
  readonly redact: (text: string) => string;
  /** The live projects (S5). */
  readonly hub: AgentHub;
  /** `/app/api/events` (hub scope). */
  readonly hubEvents: HubEvents;
  readonly sse: SseRegistry;
  readonly picker: FolderPicker;
  readonly desktopDrafts?: boolean;
  /** The outcome of a `freevibe web <folder>` launch, kept for the app session's first hub stream. */
  readonly launches: LaunchOutcomes;
  /** S8: providers, keys, settings, tools, system and onboarding; absent when the plane has no admin. */
  readonly admin?: AdminServices;
  /** S7: how `/models/local` reaches Ollama (tests inject a fake one and the owner check). */
  readonly localModels: Pick<LocalModelsDeps, "fetchImpl" | "owner">;
  /** S7: the hub's single-use consents for "Conectar … y activar" (§8.4 step 5). */
  readonly modelConsents: ModelConsents;
  /** S7: "Actualizar catálogo" (P29, P100): one download at a time and its last outcome. */
  readonly catalog: CatalogUpdates;
  /** S7: IA local "Descargar" (§8.3): one `ollama pull` at a time, its progress and last outcome. */
  readonly localPulls: LocalPulls;
  /** S7: free bytes where Ollama keeps its models (undefined when the disk cannot be read). */
  readonly localDisk: () => Promise<number | undefined>;
  /** S9: freevibe's sandbox VM (availability, Apagar la VM). */
  readonly sandboxVm: SandboxVmPort;
  /** Arena: web runs, their gateway and the preview server. */
  readonly arena: ArenaService;
}

export interface LaunchOutcomes {
  set(sessionKey: string, event: Extract<HostEvent, { readonly type: "project-opened" | "project-open-failed" }>): void;
  take(sessionKey: string): HostEvent | undefined;
}

export interface RouteContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  /** The canonical origin (D29), e.g. `http://127.0.0.1:4141`. */
  readonly appOrigin: string;
  /** The parsed JSON body (`{}` for GET and for an empty body); handlers validate it with their schema. */
  readonly body: unknown;
  /** The capture groups of a pattern route (`path` as a RegExp). */
  readonly params: readonly string[];
  /** Set on `session` routes. */
  readonly session: AppSession | undefined;
  readonly services: PlaneServices;
}

export interface RouteSpec {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  /** An exact path, or a pattern whose capture groups become `params`. */
  readonly path: string | RegExp;
  readonly access: RouteAccess;
  /** Body cap; the default is WEB_MAX_BODY_BYTES. */
  readonly bodyLimit?: number;
  readonly handle: (context: RouteContext) => Promise<void>;
}
