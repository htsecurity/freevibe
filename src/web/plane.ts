/**
 * AppPlane (web spec §1.1, §3.2 step 3): every `/app/*` request, dispatched by the gateway before its
 * CORS and token code, and mounted only by `serve`/`start` (SC-20). The pipeline runs in this order:
 *   1. OPTIONS → 403; unknown route → 404 (static route table);
 *   2. Host must be the canonical IP literal (421, D29);
 *   3. Fetch Metadata (403) and Origin (403), except the CLI mint route, which must carry no Origin,
 *      Cookie or Sec-Fetch-* header (SC-2);
 *   4. JSON body, size-capped, strict schemas in the handlers;
 *   5. app session (cookie fv_app + header x-fv-app of the same session, SC-3; header only in the D4
 *      fallback), never the gateway's Authorization or x-api-key (SC-5);
 *   6. the per-session bucket for mutating requests (SC-22);
 *   7. the handler. Errors use the envelope; unexpected ones are logged redacted and answer 500.
 */
import { REAL_SANDBOX_VM, type SandboxVmPort } from "./sandbox-vm.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { redactWith } from "../agent/fs/secret-set.js";
import { updateConfig } from "../lib/config.js";
import { freevibeHome } from "../lib/paths.js";
import { createAppAuth, randomToken, type AppAuth, type AppSession, type CookieMode } from "./auth.js";
import { auditModeChange, auditSandbox, createAuditLog } from "./audit.js";
import {
  appTokenHeader, checkCanonicalHost, checkFetchMetadata, checkMintHeaders, checkOrigin, cookieValues, PlaneError, readJsonBody, sendError, WEB_MAX_BODY_BYTES,
} from "./pipeline.js";
import type { MetaFeatures, WireLang } from "./protocol.js";
import { createTokenBucket, createWindowCounter } from "./rate-limit.js";
import { AUTH_ROUTES } from "./routes/auth.js";
import { CONNECTION_ROUTES } from "./routes/connection.js";
import { META_ROUTES } from "./routes/meta.js";
import { PROMPT_ROUTES } from "./routes/prompts.js";
import { SETTINGS_ROUTES } from "./routes/settings.js";
import { createConsentDesk } from "./consent.js";
import { createFolderPicker, type FolderPicker } from "./fs-pick.js";
import { createAgentHub, type AgentHub, type HubOptions } from "./hub.js";
import { createHubEvents, type HostEvent } from "./hub-events.js";
import { EVENT_ROUTES } from "./routes/events.js";
import { FS_ROUTES } from "./routes/fs.js";
import { PROJECT_ROUTES } from "./routes/projects.js";
import { PARALLEL_ROUTES } from "./routes/parallel.js";
import { DRAFT_ROUTES } from "./routes/drafts.js";
import { ADDON_ROUTES, sweepAddons } from "./routes/addons.js";
import { STAR_ROUTES } from "./routes/star.js";
import { PANEL_ROUTES } from "./routes/panel.js";
import { DIRECT_ROUTES } from "./routes/direct.js";
import { PROPOSAL_ROUTES } from "./routes/proposals.js";
import { GUARDIAN_ROUTES } from "./routes/guardian.js";
import { FILE_ROUTES } from "./routes/files.js";
import { SESSION_ROUTES } from "./routes/session.js";
import { SESSION_TOOL_ROUTES } from "./routes/session-tools.js";
import { SPENDING_ROUTES } from "./routes/spending.js";
import { createModelConsentStore, type ModelConsents } from "./model-consents.js";
import { MODEL_ROUTES } from "./routes/models.js";
import { LOCAL_ROUTES } from "./routes/local.js";
import { LOCAL_SETUP_ROUTES } from "./routes/local-setup.js";
import { createLocalPulls, ollamaFreeDisk } from "./local-pull.js";
import { LOOPS_ROUTES, restartLiveProjects } from "./routes/agent-settings.js";
import type { RestartReason } from "../agent/service/session-lifecycle.js";
import { CATALOG_ROUTES } from "./routes/catalog.js";
import { createCatalogUpdates } from "./catalog-updates.js";
import type { UpdateResult } from "../commands/update.js";
import { SANDBOX_ROUTES } from "./routes/sandbox.js";
import { ARENA_ROUTES } from "./routes/arena.js";
import { createArenaService, type ArenaServiceOptions } from "./arena/service.js";
import { createSseRegistry, type SseOptions } from "./sse.js";
import { promptWire } from "./wire.js";
import { registerFrameSource } from "./static.js";
import type { AdminOptions } from "./admin.js";
import { createAdminServices } from "./admin-services.js";
import { ADMIN_ROUTES } from "./routes/admin-routes.js";
import type { PlaneLimits, PlaneServices, RouteSpec } from "./routes/types.js";
import { redirectFileSchema } from "./schemas.js";

export const DEFAULT_PLANE_LIMITS: PlaneLimits = {
  mutating: { ratePerSecond: 30, burst: 90 },
  mintPerMinute: 20,
  exchangeFailuresPerMinute: 60,
  exchangeFailureDelayMs: 1_000,
  tokenShowPerMinute: 5,
  tokenPagePerMinute: 30,
};

const MINUTE_MS = 60_000;
const SWEEP_INTERVAL_MS = 30_000;

const COPY = {
  forbidden: { es: "Petición no permitida.", en: "Request not allowed." },
  notFound: { es: "No existe esa ruta.", en: "No such route." },
  auth: {
    es: "Para trabajar con tus proyectos, abre el panel desde la terminal: `freevibe web`.",
    en: "To work with your projects, open the panel from the terminal: `freevibe web`.",
  },
  ended: {
    es: "La sesión del panel ha terminado. Vuelve a abrirlo desde la terminal: `freevibe web`.",
    en: "The panel session ended. Open it again from the terminal: `freevibe web`.",
  },
  tooMany: { es: "Demasiadas peticiones; espera un momento.", en: "Too many requests; wait a moment." },
  internal: { es: "freevibe ha tenido un error interno. Revisa el registro.", en: "freevibe hit an internal error. Check the log." },
} as const;

/** Every app-plane route, matched in this order (the first spec for a method and path wins). */
export const ROUTES: readonly RouteSpec[] = [
  ...AUTH_ROUTES, ...META_ROUTES, ...CONNECTION_ROUTES, ...SETTINGS_ROUTES, ...PROMPT_ROUTES,
  ...PROJECT_ROUTES, ...FS_ROUTES, ...SESSION_ROUTES, ...FILE_ROUTES, ...GUARDIAN_ROUTES, ...PROPOSAL_ROUTES, ...DIRECT_ROUTES, ...PANEL_ROUTES, ...STAR_ROUTES, ...ADDON_ROUTES, ...PARALLEL_ROUTES, ...DRAFT_ROUTES, ...EVENT_ROUTES, ...ADMIN_ROUTES,
  ...SESSION_TOOL_ROUTES,
  ...SPENDING_ROUTES, ...MODEL_ROUTES, ...LOCAL_ROUTES, ...LOCAL_SETUP_ROUTES, ...CATALOG_ROUTES, ...LOOPS_ROUTES,
  ...SANDBOX_ROUTES, ...ARENA_ROUTES,
];

/** What the plane hands the hub it builds: the hub broker, the hub stream, the language and the log. */
export type HubDeps = Pick<HubOptions, "broker" | "events" | "lang" | "log" | "modeChanged" | "modelConsents" | "appPort" | "sandboxAudit">;

export interface AppPlaneOptions {
  readonly version: string;
  /** `~/.freevibe/app-audit.jsonl` (SC-18). */
  readonly auditFile: string;
  /** The gateway token, read on every use so a later rotation is seen at once. */
  readonly gatewayToken: () => string;
  /** Saves and swaps in a new gateway token (serve's token holder, F11); without it rotation is 404. */
  readonly rotateGatewayToken?: () => Promise<unknown>;
  readonly lang: () => WireLang;
  /** Saves `config.lang` (default: config.json under its cross-process lock). */
  readonly saveLang?: (lang: WireLang) => Promise<void>;
  readonly features: () => Promise<MetaFeatures>;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** D4: `header-only` is the WebKit fallback decided by T-SEC-WEBKIT. */
  readonly cookieMode?: CookieMode;
  readonly limits?: Partial<PlaneLimits>;
  readonly log?: (line: string) => void;
  /** Other secrets the plane's redactor hides (provider keys); the mint secret and gateway token always are. */
  readonly extraSecrets?: () => readonly string[];
  /** Where `freevibe web` writes launch redirect files (default `~/.freevibe/run`). */
  readonly runDir?: string;
  /** Builds the hub (S5); the default runs real embedded gateways. Tests point them at a mock upstream. */
  readonly hub?: (deps: HubDeps) => AgentHub;
  /** The native folder dialog (default: the platform's, §6.1). */
  readonly picker?: FolderPicker;
  readonly desktopDrafts?: boolean;
  readonly sse?: SseOptions;
  /** S8: providers, keys, settings, tools, system and onboarding (serve/start); absent → those routes 404. */
  readonly admin?: AdminOptions;
  /** S7: the fake Ollama and owner check of tests (default: 127.0.0.1:11434 and the real owner check). */
  readonly localModels?: PlaneServices["localModels"];
  /** S7: free disk bytes for "Descargar" (tests inject it; default: statfs of Ollama's model folder). */
  readonly localDisk?: PlaneServices["localDisk"];
  /** S7: the hub's "Conectar … y activar" consents (S8's key route consumes them). */
  readonly modelConsents?: ModelConsents;
  /** S7: the catalog download behind "Actualizar catálogo" (tests inject a stub; default: commands/update.ts). */
  readonly updateCatalog?: () => Promise<UpdateResult>;
  /** S9: freevibe's sandbox VM (state, other users, stop); tests inject a fake, default the real Colima. */
  readonly sandboxVm?: SandboxVmPort;
  /** Arena: the gateway, live models and preview server of web runs (tests inject mock upstreams). */
  readonly arena?: ArenaServiceOptions;
}

export interface AppPlane {
  readonly auth: AppAuth;
  /** Random per process: app-mint-<port>.json's `instanceId` and the static path segment of the shell (SC-23). */
  readonly instanceId: string;
  /** Handles a request whose path is `/app` or under `/app/`. */
  handle(req: IncomingMessage, res: ServerResponse, appOrigin: string): Promise<void>;
  /** The plane's redactor (F18: the mint secret is in it). */
  redact(text: string): string;
  /** Drops expired launch codes and deletes their redirect files (also run every 30 s). */
  sweep(): Promise<void>;
  /** Waits for pending audit writes (tests, shutdown). */
  flush(): Promise<void>;
  /** The live projects. */
  readonly hub: AgentHub;
  /** §1.7 shutdown: every live project closes, every stream ends (before the server closes). */
  shutdown(): Promise<void>;
  close(): void;
}

interface FoundRoute {
  readonly route: RouteSpec;
  readonly params: readonly string[];
}

function findRoute(method: string, path: string): FoundRoute | undefined {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    if (typeof route.path === "string") {
      if (route.path === path) return { route, params: [] };
      continue;
    }
    const match = route.path.exec(path);
    if (match !== null) return { route, params: match.slice(1).map((value) => value ?? "") };
  }
  return undefined;
}

/** Removes `<runDir>/<name>` when it is a plain file of this user; anything else is left alone. */
async function removeRedirect(runDir: string, name: string): Promise<void> {
  if (!redirectFileSchema.safeParse(name).success) return;
  const file = join(runDir, name);
  try {
    const info = await lstat(file);
    if (info.isFile() && (process.getuid === undefined || info.uid === process.getuid())) await unlink(file);
  } catch {
    // Already gone, or never written: nothing to delete.
  }
}

/** The language as saved from this plane, else the daemon's own (P80). */
function liveLang(options: AppPlaneOptions): Pick<PlaneServices, "lang" | "saveLang"> {
  const persist = options.saveLang ?? (async (lang: WireLang) => void (await updateConfig({ lang })));
  let saved: WireLang | undefined;
  return {
    lang: () => saved ?? options.lang(),
    saveLang: async (lang) => {
      await persist(lang);
      saved = lang;
    },
  };
}

/** F11: the rotate service, keeping the retired token for the redactor. */
function rotation(options: AppPlaneOptions, retire: (token: string) => void): Pick<PlaneServices, "rotateGatewayToken"> {
  const rotate = options.rotateGatewayToken;
  if (rotate === undefined) return {};
  return {
    rotateGatewayToken: async () => {
      const old = options.gatewayToken();
      await rotate();
      retire(old);
    },
  };
}

interface SecretHooks {
  readonly redact: (text: string) => string;
  readonly retire: (token: string) => void;
  readonly learn: (values: readonly string[]) => void;
  /** SC-15: the app's own port (S9). */
  readonly appPort: () => number | undefined;
}

function buildServices(options: AppPlaneOptions, auth: AppAuth, secrets: SecretHooks): PlaneServices {
  const { redact, retire, appPort } = secrets;
  const clock = options.clock ?? Date.now;
  const limits = { ...DEFAULT_PLANE_LIMITS, ...(options.limits ?? {}) };
  const runDir = options.runDir ?? join(freevibeHome(), "run");
  const perMinute = (limit: number) => createWindowCounter({ limit, windowMs: MINUTE_MS }, clock);
  const log = (line: string): void => options.log?.(redact(line));
  const redactor = { redact };
  const hubEvents = createHubEvents(redactor, clock);
  const consent = createConsentDesk({
    clock,
    onActionError: (error) => log(`consent action: ${String(error)}`),
    onOpen: (prompt) => hubEvents.publish({ type: "prompt-open", prompt: promptWire(prompt, redactor) }),
    emit: (event) => hubEvents.publish(event),
  });
  const lang = liveLang(options);
  const audit = createAuditLog({ file: options.auditFile, redact, clock, onError: (error) => log(`audit: ${String(error)}`) });
  const modelConsents = options.modelConsents ?? createModelConsentStore();
  const hubDeps: HubDeps = { broker: consent.broker, events: hubEvents, lang: lang.lang, log, modeChanged: (pid, change) => auditModeChange(audit, pid, change), modelConsents, appPort, sandboxAudit: (pid, line) => auditSandbox(audit, pid, line) };
  const hub = options.hub?.(hubDeps) ?? createAgentHub(hubDeps);
  return {
    auth,
    audit,
    limits,
    counters: {
      mint: perMinute(limits.mintPerMinute),
      exchangeFailures: perMinute(limits.exchangeFailuresPerMinute),
      tokenShow: perMinute(limits.tokenShowPerMinute),
      tokenPage: perMinute(limits.tokenPagePerMinute),
    },
    mutating: createTokenBucket(limits.mutating, clock),
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    version: options.version,
    ...lang,
    features: options.features,
    gatewayToken: options.gatewayToken,
    consent,
    ...rotation(options, retire),
    removeRedirectFile: (name) => removeRedirect(runDir, name),
    redact,
    hub,
    hubEvents,
    sse: createSseRegistry(options.sse),
    picker: options.picker ?? createFolderPicker(),
    desktopDrafts: options.desktopDrafts===true,
    launches: createLaunchOutcomes(),
    ...(options.admin !== undefined ? { admin: createAdminServices({ auditFile: options.auditFile, restartProjects: liveRestart(hub), modelConsents, switchModel: connectedSwitch(hub), ...options.admin }, { clock, learnSecrets: secrets.learn, redact }) } : {}),
    localModels: options.localModels ?? {},
    modelConsents,
    catalog: createCatalogUpdates(options.updateCatalog, redact),
    localPulls: createLocalPulls({ ...(options.localModels ?? {}), clock, publish: (event) => hubEvents.publish(event) }),
    localDisk: options.localDisk ?? ollamaFreeDisk,
    sandboxVm: options.sandboxVm ?? REAL_SANDBOX_VM,
    arena: createArenaService(options.arena),
  };
}

/** §1.7 steps 1–2 for S8's admin routes: the hub's live projects restart as D21 says (S7's rule, §13 join). */
function liveRestart(hub: AgentHub): (reason: RestartReason) => Promise<"now" | "after-turn"> {
  return (reason) => Promise.resolve(restartLiveProjects(hub, reason) === "after-turn" ? "after-turn" : "now");
}

/**
 * §8.4 step 5 joined (S7 + S8): the key route consumed a consentId bound to {pid, ref} after saving the key;
 * that live project switches to exactly that model once the restart the save started has run (D21: a busy
 * project keeps its model for the running turn and switches after it, so the answer is "switched" then
 * too). A project no longer live, or a switch that fails, answers false ("unavailable"), never a 500.
 */
function connectedSwitch(hub: AgentHub): (pid: string, ref: string) => Promise<boolean> {
  return async (pid, ref) => {
    const project = hub.liveProjects().find((live) => live.pid === pid);
    if (project === undefined) return false;
    const service = project.session.service;
    const apply = async (): Promise<boolean> => {
      await service.restarted().catch(() => undefined);
      return (await service.applyConnectedModel(ref)).status === "applied";
    };
    if (service.activity() === undefined) return apply().catch(() => false);
    void apply().catch(() => false);
    return true;
  };
}

/** The port of the app's canonical origin (the scheme's default when the origin names none). */
function portOf(url: URL): number | undefined {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined;
}

/** Launch outcomes by app session (a few at most: one per `freevibe web <folder>` exchange). */
function createLaunchOutcomes(): PlaneServices["launches"] {
  let kept = new Map<string, HostEvent>();
  return {
    set: (key, event) => { kept = new Map([...kept, [key, event]]); },
    take(key) {
      const event = kept.get(key);
      kept = new Map([...kept].filter(([other]) => other !== key));
      return event;
    },
  };
}

/**
 * SC-3. A 401 for a token this process issued is `session-ended` (logged out, idle, evicted, or its
 * cookie replaced by a newer sign-in in the same browser); any other is `auth` (a restart, or no token).
 */
function authenticate(req: IncomingMessage, services: PlaneServices): AppSession {
  const token = appTokenHeader(req);
  const session = services.auth.authenticate(cookieValues(req), token);
  if (session !== undefined) return session;
  if (token !== undefined && services.auth.issuedHere(token)) throw new PlaneError(401, "session-ended", COPY.ended);
  throw new PlaneError(401, "auth", COPY.auth);
}

/** Steps 2–6 for `route`; returns the parsed body and the session. */
async function admit(req: IncomingMessage, route: RouteSpec, appOrigin: string, services: PlaneServices): Promise<{ body: unknown; session: AppSession | undefined }> {
  checkCanonicalHost(req, appOrigin);
  if (route.access === "mint") checkMintHeaders(req);
  else {
    checkFetchMetadata(req);
    checkOrigin(req, appOrigin);
  }
  // Large, opt-in attachment payloads must be authenticated *before* allocation.
  // Check again after reading in case access was revoked while bytes arrived.
  if(route.access==="session"&&(route.bodyLimit??0)>WEB_MAX_BODY_BYTES)authenticate(req,services);
  const body = route.method === "GET" ? {} : await readJsonBody(req, route.bodyLimit ?? WEB_MAX_BODY_BYTES);
  if (route.access !== "session") return { body, session: undefined };
  const session = authenticate(req, services);
  if (route.method !== "GET" && !services.mutating.take(session.key)) throw new PlaneError(429, "rate-limit", COPY.tooMany);
  return { body, session };
}

export function createAppPlane(options: AppPlaneOptions): AppPlane {
  const auth = createAppAuth({ ...(options.clock ? { clock: options.clock } : {}), ...(options.cookieMode ? { cookieMode: options.cookieMode } : {}) });
  let retired: readonly string[] = [];
  // SC-12: every value submitted as a provider key stays redacted for the life of the process.
  let learned: readonly string[] = [];
  const redact = (text: string): string => redactWith(text, [auth.mintSecret, options.gatewayToken(), ...retired, ...learned, ...(options.extraSecrets?.() ?? [])]);
  // SC-15: the app's own port, from the canonical origin it serves (a sandbox must find it closed). Never from a
  // request's URL: an absolute-form request line names any port, before any check (S9a-R1-08).
  let appPort: number | undefined;
  const services = buildServices(options, auth, {
    redact,
    retire: (token) => {
      retired = [...retired, token];
    },
    learn: (values) => {
      learned = [...new Set([...learned, ...values.filter((value) => value.length > 0)])];
    },
    appPort: () => appPort,
  });
  const sweep = async (): Promise<void> => {
    sweepAddons(services);
    const files = auth.sweep().flatMap((binding) => (binding.redirectFile !== undefined ? [binding.redirectFile] : []));
    await Promise.all(files.map((name) => services.removeRedirectFile(name)));
  };
  const sweepTimer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
  sweepTimer.unref();
  // The shell of this instance allows frames from the arena's preview server once it runs (static.ts).
  const instanceId = randomToken(16);
  const unregisterFrames = registerFrameSource(instanceId, () => services.arena.frameOrigin());

  async function dispatch(req: IncomingMessage, res: ServerResponse, appOrigin: string): Promise<void> {
    const method = req.method ?? "GET";
    if (method === "OPTIONS") throw new PlaneError(403, "forbidden", COPY.forbidden);
    appPort = portOf(new URL(appOrigin));
    const url = new URL(req.url ?? "/", appOrigin);
    const found = findRoute(method === "HEAD" ? "GET" : method, url.pathname);
    if (found === undefined) throw new PlaneError(404, "not-found", COPY.notFound);
    const { body, session } = await admit(req, found.route, appOrigin, services);
    await found.route.handle({ req, res, url, appOrigin, body, params: found.params, session, services });
  }

  return {
    auth,
    instanceId,
    redact,
    async handle(req, res, appOrigin) {
      try {
        await dispatch(req, res, appOrigin);
      } catch (error: unknown) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error instanceof PlaneError) {
          sendError(res, error);
          return;
        }
        options.log?.(redact(`app plane error: ${error instanceof Error ? error.message : String(error)}`));
        sendError(res, new PlaneError(500, "internal", COPY.internal));
      }
    },
    sweep,
    flush: () => services.audit.flush(),
    hub: services.hub,
    async shutdown() {
      await Promise.all([services.hub.shutdown(), services.arena.shutdown()]);
      services.sse.closeAll();
    },
    close: () => {
      clearInterval(sweepTimer);
      unregisterFrames();
      sweepAddons(services, true);
      services.consent.close();
      services.localPulls.close();
    },
  };
}

/** The plane's route table, read-only (the parity gate checks every P-row's API path against it, §4 (d)). */
export const PLANE_ROUTES: readonly RouteSpec[] = ROUTES;
