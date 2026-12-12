/**
 * An app plane with the S8 admin services wired to in-memory doubles: a fixed runtime (the test catalog
 * plus an OpenRouter row), a recording key store and settings store, a scripted fetch and captured logs.
 * Nothing reaches the real home, keys.env or the network.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AppState } from "../../src/app/app-state.js";
import type { Catalog } from "../../src/catalog/schema.js";
import type { FetchLike } from "../../src/gateway/upstream.js";
import type { ResolvedKey } from "../../src/lib/keys.js";
import type { UserConfig } from "../../src/lib/config.js";
import type { Runtime } from "../../src/lib/runtime.js";
import type { AdminOptions, KeyStore } from "../../src/web/admin.js";
import type { SettingsStore } from "../../src/web/ops/settings.js";
import { appHeaders, bootPlane, signIn, type PlaneRig, type SignedIn } from "./app-plane.js";
import { testCatalog, testConfig } from "./fixtures.js";
import { jsonOf, rawRequest, type RawResponse } from "./raw-http.js";

export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

export function adminCatalog(): Catalog {
  const base = testCatalog({ alpha: "https://alpha.example.com/v1", beta: "https://beta.example.com/v1" });
  const alpha = base.providers.find((provider) => provider.id === "alpha");
  if (alpha === undefined) throw new Error("fixture without alpha");
  const openrouter = { ...alpha, id: "openrouter", name: "OpenRouter", baseUrl: OPENROUTER_BASE, keyEnv: "OPENROUTER_API_KEY", rank: 0 };
  return { ...base, providers: [openrouter, ...base.providers] };
}

export interface AdminRig {
  readonly rig: PlaneRig;
  readonly session: SignedIn;
  readonly logs: readonly string[];
  readonly saved: readonly { readonly provider: string; readonly values: Readonly<Record<string, string>> }[];
  readonly removed: readonly string[];
  readonly app: () => AppState;
  readonly config: () => UserConfig;
  readonly auditText: () => Promise<string>;
  send(method: string, path: string, body?: unknown): Promise<RawResponse>;
  answer(promptId: string, value: string): Promise<RawResponse>;
  close(): Promise<void>;
}

export interface AdminRigOptions {
  readonly dir: string;
  readonly fetchImpl?: FetchLike;
  readonly keys?: Readonly<Record<string, ResolvedKey>>;
  readonly config?: Partial<UserConfig>;
  readonly keyStore?: Partial<KeyStore>;
  readonly admin?: Partial<AdminOptions>;
  readonly catalog?: Catalog;
}

const BASE_APP: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

export async function bootAdmin(options: AdminRigOptions): Promise<AdminRig> {
  let logs: string[] = [];
  let saved: { provider: string; values: Readonly<Record<string, string>> }[] = [];
  let removed: string[] = [];
  let app: AppState = BASE_APP;
  let config: UserConfig = testConfig(options.config ?? {});
  const catalog = options.catalog ?? adminCatalog();
  const settings: SettingsStore = {
    readApp: () => Promise.resolve(app),
    readConfig: () => Promise.resolve(config),
    updateApp: (change) => Promise.resolve((app = change(app))),
    updateConfig: (change) => Promise.resolve((config = change(config))),
  };
  const keyStore: KeyStore = {
    save: async (provider, values) => void (saved = [...saved, { provider: provider.id, values }]),
    remove: async (provider) => {
      removed = [...removed, provider.id];
      return { removed: [provider.keyEnv ?? ""], fromEnv: [] };
    },
    saveCustom: async (env, value) => void (saved = [...saved, { provider: env, values: { [env]: value } }]),
    removeCustom: async (env) => void (removed = [...removed, env]),
    storedNames: () => Promise.resolve(new Set(Object.entries(options.keys ?? {}).filter(([, key]) => key.source === "file").map(([name]) => name))),
    ...options.keyStore,
  };
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog, config, keys: options.keys ?? {} });
  const auditFile = join(options.dir, "app-audit.jsonl");
  const rig = await bootPlane(auditFile, {
    log: (line) => void (logs = [...logs, line]),
    admin: { runtime, keyStore, settings, shells: () => Promise.resolve([]), ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}), ...options.admin },
  });
  const session = await signIn(rig);
  // Content-Length always: Node's client does not frame a DELETE body by itself (browsers do).
  const send = (method: string, path: string, body?: unknown): Promise<RawResponse> => {
    const text = body !== undefined ? JSON.stringify(body) : undefined;
    return rawRequest(rig.port, {
      method,
      path,
      headers: { ...appHeaders(rig, session), ...(text !== undefined ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } : {}) },
      ...(text !== undefined ? { body: text } : {}),
    });
  };
  return {
    rig,
    session,
    get logs() {
      return logs;
    },
    get saved() {
      return saved;
    },
    get removed() {
      return removed;
    },
    app: () => app,
    config: () => config,
    auditText: () => readFile(auditFile, "utf8").catch(() => ""),
    send,
    answer: (promptId, value) => send("POST", `/app/api/prompts/${promptId}/answer`, { value }),
    close: () => rig.close(),
  };
}

export const dataOf = <T>(response: RawResponse): T => (jsonOf(response) as { data: T }).data;
export const errorOf = (response: RawResponse): { code: string; message: { es: string; en: string }; detail?: Record<string, unknown> } =>
  (jsonOf(response) as { error: { code: string; message: { es: string; en: string }; detail?: Record<string, unknown> } }).error;
