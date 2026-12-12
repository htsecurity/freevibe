/**
 * A gateway with the S8 admin services wired the way `serve` wires them, with every reach outside the
 * process replaced (web spec §11 S8 E2E): an in-memory key store whose saved keys the runtime returns, an
 * in-memory settings store, a scripted verifier (`fetchImpl`), a fake listener-owner check, Ollama,
 * doctor and IDE runner, a temp machine for configure, and a shutdown spy. `gateway` is the running
 * gateway, assigned after boot as serve does, so a saved key reaches `/v1/models` through
 * `RunningGateway.reload`. Nothing touches the real home, keys.env, tool configs or the network.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { AppState } from "../../src/app/app-state.js";
import type { Catalog, Provider } from "../../src/catalog/schema.js";
import { catalogSchema } from "../../src/catalog/schema.js";
import type { FetchLike } from "../../src/gateway/upstream.js";
import type { ResolvedKey } from "../../src/lib/keys.js";
import type { UserConfig } from "../../src/lib/config.js";
import { mergeCustomProviders, type Runtime } from "../../src/lib/runtime.js";
import type { SpawnPlan } from "../../src/configure/ide/editors.js";
import type { DetectContext } from "../../src/configure/types.js";
import type { OllamaStatus } from "../../src/providers/ollama.js";
import type { AdminGateway, AdminOptions, KeyStore } from "../../src/web/admin.js";
import type { AppPlaneOptions } from "../../src/web/plane.js";
import type { SettingsStore } from "../../src/web/ops/settings.js";
import type { DoctorSection } from "../../src/commands/doctor.js";
import type { ShellOption } from "../../src/web/protocol-admin.js";
import { createGatewayTokenHolder } from "../../src/web/token-holder.js";
import { bootPlane, mint, NO_LOCAL_SERVER, type PlaneRig } from "../helpers/app-plane.js";
import { keysFor, startMockUpstream, testCatalog, testConfig, sseChunk } from "../helpers/fixtures.js";
import { OPENROUTER_BASE } from "../helpers/admin-plane.js";

/** The verifier's answers: GOOD keys are accepted, NOWHERE keys find no provider, anything else is 401. */
export const GOOD_KEY = "fvtest-e2e-GOOD-key-0123456789abcdef";
export const BAD_KEY = "fvtest-e2e-BAD-key-0123456789abcdef";
export const NOWHERE_KEY = "fvtest-e2e-NOWHERE-key-0123456789abcd";
export const KEYLESS_NAME = "Kilo de prueba";

/** As the bundled Kilo's anonymous allowance: 200 requests an hour per network. */
const KEYLESS_HOUR: Provider["quotas"][number] = {
  id: "free-per-hour", unit: "requests", limit: 200, window: "hour", reset: { kind: "unspecified" }, scope: "ip", counter: "shared",
  keyState: "without-key", basis: "official-docs", sources: ["https://example.com/quota"], verifiedAt: "2026-12-04", confidence: "high",
};

export interface AdminE2eRig {
  readonly plane: PlaneRig;
  readonly origin: string;
  readonly home: string;
  /** The temp user home configure writes into. */
  readonly machineHome: string;
  readonly logs: readonly string[];
  readonly saved: readonly string[];
  readonly removed: readonly string[];
  readonly shutdowns: number;
  readonly ideRuns: readonly SpawnPlan[];
  readonly verifierCalls: number;
  readonly app: () => AppState;
  readonly config: () => UserConfig;
  auditLines(): readonly string[];
  /** GET /v1/models with the gateway token: the model ids `/v1` serves now. */
  models(): Promise<readonly string[]>;
  code(): Promise<string>;
  close(): Promise<void>;
}

export interface AdminE2eOptions {
  /** Keys present at start (default: ALPHA only). */
  readonly keys?: readonly string[];
  /** Keys stored in keys.env that the environment also sets (the runtime reads them as `env`). */
  readonly envAlso?: readonly string[];
  readonly config?: Partial<UserConfig>;
  readonly app?: Partial<AppState>;
  readonly ollama?: OllamaStatus;
  readonly shells?: readonly ShellOption[];
  /** OpenRouter's catalog rank (default 0); a later rank puts it after others in `/api/status`. */
  readonly openrouterRank?: number;
  /** S7's Ollama seams for Ajustes › IA local (default: the plane's own, which asks this computer's Ollama). */
  readonly localModels?: AppPlaneOptions["localModels"];
}

const BASE_APP: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

const DOCTOR: readonly DoctorSection[] = [
  { title: { es: "freevibe", en: "freevibe" }, checks: [
    { status: "ok", label: "Node 22" },
    { status: "warn", label: "Sin VS Code", fix: "freevibe ide" },
    { status: "info", label: "git aún no tiene user.name", labelText: { es: "git aún no tiene user.name", en: "git has no user.name yet" } },
  ] },
];

const TOOLS = [
  { id: "aider", name: "Aider", category: "agent-cli", configurator: "aider" },
  { id: "zed", name: "Zed", category: "ide" },
].map((tool) => ({
  ...tool,
  url: `https://example.com/${tool.id}`,
  free: { es: `${tool.name} gratis`, en: `${tool.name} free` },
  byok: true,
  openSource: true,
  platforms: ["macOS"],
  notes: { es: "Nota", en: "Note" },
  sources: ["https://example.com/tools"],
  verifiedAt: "2026-12-03",
  confidence: "high",
}));

/** The test catalog on `upstream`, plus OpenRouter (first) and a keyless cloud provider, and two tools. */
function e2eCatalog(upstream: string, openrouterRank = 0): Catalog {
  const base = testCatalog({ alpha: upstream, beta: upstream, gamma: upstream });
  const alpha = base.providers.find((provider) => provider.id === "alpha") as Provider;
  const openrouter: Provider = { ...alpha, id: "openrouter", name: "OpenRouter", baseUrl: OPENROUTER_BASE, keyEnv: "OPENROUTER_API_KEY", rank: openrouterRank };
  // As the bundled Kilo: works with no key, and takes an optional one that raises its limits.
  const keyless: Provider = {
    ...alpha, keyEnv: "KILO_API_KEY", id: "kilo", name: KEYLESS_NAME, keyOptional: true, rank: 8,
    privacy: { trainsOnFreeTier: "yes", note: { es: "Nota de privacidad de Kilo", en: "Kilo's privacy note" } },
    quotas: [KEYLESS_HOUR],
  };
  return catalogSchema.parse({ ...base, providers: [openrouter, ...base.providers, keyless], tools: TOOLS });
}

/** 200 for GOOD (with OpenRouter's /key body), a network failure for NOWHERE, 401 echoing the key otherwise. */
function verifier(count: () => void): FetchLike {
  return async (_url, init) => {
    count();
    const auth = new Headers(init.headers).get("authorization") ?? "";
    if (auth.endsWith(NOWHERE_KEY)) throw new TypeError("fetch failed: getaddrinfo ENOTFOUND");
    if (auth.includes(GOOD_KEY) || auth.startsWith("Bearer sk-")) {
      return new Response(JSON.stringify({ data: { limit: null, usage: 0, is_free_tier: true }, choices: [{ message: { content: "ok" } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(`{"error":{"message":"invalid key ${auth}"}}`, { status: 401 });
  };
}

function readLines(file: string): readonly string[] {
  try {
    return readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

const GOOD_VALUE = (name: string): ResolvedKey => ({ value: `${GOOD_KEY}-${name.toLowerCase()}`, source: "file" });

export async function startAdminApp(options: AdminE2eOptions = {}): Promise<AdminE2eRig> {
  const home = mkdtempSync(join(tmpdir(), "fv-e2e-admin-"));
  const machineHome = join(home, "user");
  mkdirSync(join(machineHome, "bin"), { recursive: true });
  const previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = home;
  const upstream = await startMockUpstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`${sseChunk("hola")}data: [DONE]\n\n`);
  });
  const catalog = e2eCatalog(upstream.url, options.openrouterRank);
  let keys: Record<string, ResolvedKey> = {
    ...keysFor(...(options.keys ?? ["ALPHA_API_KEY"])),
    ...Object.fromEntries((options.envAlso ?? []).map((name) => [name, { value: `${GOOD_KEY}-env`, source: "env" as const }])),
  };
  let fileCopies = new Set(options.envAlso ?? []);
  let config: UserConfig = testConfig({ port: 0, ...options.config });
  let app: AppState = { ...BASE_APP, ...options.app };
  let logs: string[] = [];
  let saved: string[] = [];
  let removed: string[] = [];
  let shutdowns = 0;
  let ideRuns: SpawnPlan[] = [];
  let verifierCalls = 0;
  const live: { gateway?: AdminGateway } = {};

  const keyStore: KeyStore = {
    save: async (provider, values) => {
      saved = [...saved, provider.id];
      keys = { ...keys, ...Object.fromEntries(Object.keys(values).map((name) => [name, GOOD_VALUE(name)])) };
    },
    remove: async (provider) => {
      removed = [...removed, provider.id];
      const names = [provider.keyEnv, ...provider.extraEnv.map((extra) => extra.name)].filter((name): name is string => name !== undefined);
      // The environment's copy stays: only keys.env loses the values.
      keys = Object.fromEntries(Object.entries(keys).filter(([name, key]) => !names.includes(name) || key.source === "env"));
      fileCopies = new Set([...fileCopies].filter((name) => !names.includes(name)));
      return { removed: names, fromEnv: names.filter((name) => keys[name]?.source === "env") };
    },
    saveCustom: async (env) => {
      saved = [...saved, env];
      keys = { ...keys, [env]: GOOD_VALUE(env) };
    },
    removeCustom: async (env) => {
      removed = [...removed, env];
      keys = Object.fromEntries(Object.entries(keys).filter(([name]) => name !== env));
    },
    storedNames: () => Promise.resolve(new Set([...Object.entries(keys).filter(([, key]) => key.source === "file").map(([name]) => name), ...fileCopies])),
  };
  const settings: SettingsStore = {
    readApp: () => Promise.resolve(app),
    readConfig: () => Promise.resolve(config),
    updateApp: (change) => Promise.resolve((app = change(app))),
    updateConfig: (change) => Promise.resolve((config = change(config))),
  };
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: mergeCustomProviders(catalog, config), config, keys });
  const machine: DetectContext = { home: machineHome, env: { PATH: join(machineHome, "bin"), HOME: machineHome }, platform: "linux" };
  const admin: AdminOptions = {
    runtime,
    keyStore,
    settings,
    fetchImpl: verifier(() => void (verifierCalls += 1)),
    owner: () => Promise.resolve("me"),
    gateway: () => live.gateway,
    shutdown: () => void (shutdowns += 1),
    doctor: () => Promise.resolve(DOCTOR),
    machine,
    runIdeInstall: async (plan) => {
      ideRuns = [...ideRuns, plan];
      return 0;
    },
    shells: () => Promise.resolve(options.shells ?? [{ path: "/bin/zsh", label: "zsh" }, { path: "/bin/bash", label: "bash" }]),
    ollama: () => Promise.resolve(options.ollama ?? { running: false, error: "off" }),
  };
  const auditFile = join(home, "app-audit.jsonl");
  const log = (line: string): void => void (logs = [...logs, line]);
  const tokens = createGatewayTokenHolder(config.token, () => Promise.resolve());
  const plane = await bootPlane(
    auditFile,
    {
      log, runDir: join(home, "run"), gatewayToken: tokens.current, rotateGatewayToken: tokens.rotate, admin,
      // freevibe's language is this rig's config.lang, as `serve` reads and saves config.json.
      lang: () => config.lang ?? "es",
      saveLang: async (lang) => void (config = { ...config, lang }),
      // No spec reaches the real Ollama (127.0.0.1:11434): without its own local listing a rig refuses every
      // local fetch, as review2-s7's noOllama does (the project's model picker asks GET /models/local).
      localModels: options.localModels ?? NO_LOCAL_SERVER,
    },
    { dashboardHtml: undefined, config, log, catalog, keys, gatewayToken: tokens.current },
  );
  live.gateway = plane.gateway;
  return {
    plane,
    origin: plane.origin,
    home,
    machineHome,
    get logs() {
      return logs;
    },
    get saved() {
      return saved;
    },
    get removed() {
      return removed;
    },
    get shutdowns() {
      return shutdowns;
    },
    get ideRuns() {
      return ideRuns;
    },
    get verifierCalls() {
      return verifierCalls;
    },
    app: () => app,
    config: () => config,
    auditLines: () => readLines(auditFile),
    models: async () => {
      const response = await fetch(`${plane.origin}/v1/models`, { headers: { authorization: `Bearer ${tokens.current()}` } });
      const body = (await response.json()) as { data: { id: string }[] };
      return body.data.map((item) => item.id);
    },
    code: () => mint(plane),
    close: async () => {
      await plane.close();
      await upstream.close();
      if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
      else process.env.FREEVIBE_HOME = previousHome;
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** Signs `page` in through a launch URL and opens `hash` once the panel is up. */
export async function signInAdmin(page: Page, rig: AdminE2eRig, hash = "#/"): Promise<void> {
  await page.goto(`${rig.origin}/#k=${await rig.code()}`);
  // Home comes first in the DOM, so `.first()` alone would wait on Home even after a redirect to Bienvenida.
  await page.locator('[data-page="home"], [data-page="bienvenida"]').filter({ visible: true }).first().waitFor({ state: "visible" });
  if (hash !== "#/") await page.goto(`${rig.origin}/${hash}`);
}

/** Answers the server card drawn in `host` with `value` ("yes" confirms). */
export async function answerCard(page: Page, host: string, value = "yes"): Promise<void> {
  await page.locator(`${host} [data-value="${value}"]`).click();
}
