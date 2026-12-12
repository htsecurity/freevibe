/**
 * Boots a gateway with the app plane mounted (as `serve` does) on port 0 with a temp audit file, and signs
 * in through the real routes with exact raw requests (helpers/raw-http.ts).
 */
import { createHmac } from "node:crypto";
import { startGateway, type GatewayOptions, type RunningGateway } from "../../src/gateway/server.js";
import type { AppState } from "../../src/app/app-state.js";
import { createAgentHub } from "../../src/web/hub.js";
import { createAppPlane, type AppPlane, type AppPlaneOptions, type HubDeps } from "../../src/web/plane.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./fixtures.js";
import { jsonOf, rawRequest, setCookies, type RawResponse } from "./raw-http.js";


/** A local listing that refuses every request and owns no listener. */
export const NO_LOCAL_SERVER: NonNullable<AppPlaneOptions["localModels"]> = {
  fetchImpl: async (): Promise<Response> => { throw new Error("ECONNREFUSED (no local server in this rig)"); },
  owner: async () => "none",
};

export const GATEWAY_TOKEN = "fv-local-test-token-0123456789";

/** Nothing trusted: a folder gate in these rigs stops at its card and never reads or writes the real home. */
const UNTRUSTED: AppState = {
  trustedFolders: {}, privacyAck: false, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

/** The hub of a plane rig that runs no projects (tests that do pass their own, tests/helpers/web-api.ts). */
export function isolatedHub(deps: HubDeps): ReturnType<typeof createAgentHub> {
  return createAgentHub({
    ...deps,
    readState: async () => UNTRUSTED,
    trustFacts: async () => ({}),
    gatewayFactory: () => Promise.reject(new Error("this plane rig runs no project gateways")),
  });
}

export interface PlaneRig {
  readonly gateway: RunningGateway;
  readonly plane: AppPlane;
  readonly upstream: MockUpstream;
  readonly port: number;
  readonly origin: string;
  close(): Promise<void>;
}

export async function bootPlane(
  auditFile: string,
  planeOptions: Partial<AppPlaneOptions> = {},
  gatewayOptions: Partial<GatewayOptions> = {},
): Promise<PlaneRig> {
  const upstream = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("from alpha")));
  const config = testConfig({ port: 0, allowedOrigins: ["http://localhost:5173"], ...(gatewayOptions.config ?? {}) });
  const plane = createAppPlane({
    version: "test",
    auditFile,
    gatewayToken: () => config.token,
    lang: () => "es",
    features: () => Promise.resolve({ nativePicker: false, sandboxEngine: "none", webShell: true }),
    log: () => undefined,
    hub: isolatedHub,
    // Never the real Colima of the machine running the tests (S9b: Apagar la VM).
    sandboxVm: { status: async () => ({ status: "not-initialized" }), users: async () => [], stop: async () => false },
    // Never the real Ollama (127.0.0.1:11434) or another local server: a rig without its own local listing
    // refuses every local fetch (the project's model picker asks GET /models/local; Playwright has no fetch guard).
    localModels: NO_LOCAL_SERVER,
    ...planeOptions,
  });
  const gateway = await startGateway({
    catalog: testCatalog({ alpha: upstream.url, beta: upstream.url, gamma: upstream.url }),
    keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY"),
    version: "test",
    log: () => undefined,
    dashboardHtml: '<html><head><!--fv:meta--><script type="module" src="/app/static/{{V}}/boot.js"></script></head></html>',
    app: plane,
    ...gatewayOptions,
    config,
  });
  return {
    gateway, plane, upstream, port: gateway.port, origin: `http://127.0.0.1:${gateway.port}`,
    close: async () => {
      await plane.shutdown();
      // An audit line still being appended (S9B-R1-01: sandbox on/off from a settling enter) lands before the temp folder goes.
      await plane.flush();
      await gateway.close();
      await upstream.close();
      plane.close();
    },
  };
}

export function hmac(secret: string, text: string): string {
  return createHmac("sha256", Buffer.from(secret, "base64url")).update(text).digest("base64url");
}

export const NONCE_N = "n".repeat(43);

export async function challenge(rig: PlaneRig): Promise<{ proof: string; serverNonce: string }> {
  const response = await rawRequest(rig.port, { path: `/app/auth/challenge?n=${NONCE_N}` });
  if (response.status !== 200) throw new Error(`challenge ${response.status}: ${response.text}`);
  return jsonOf(response).data as { proof: string; serverNonce: string };
}

export async function mint(rig: PlaneRig, body: Record<string, unknown> = {}): Promise<string> {
  const { serverNonce } = await challenge(rig);
  const response = await rawRequest(rig.port, {
    method: "POST", path: "/app/auth/mint",
    headers: { "content-type": "application/json", "x-fv-mint": hmac(rig.plane.auth.mintSecret, `fv-mint:${serverNonce}`) },
    body: JSON.stringify({ serverNonce, ...body }),
  });
  if (response.status !== 200) throw new Error(`mint ${response.status}: ${response.text}`);
  return (jsonOf(response).data as { code: string }).code;
}

export function exchange(rig: PlaneRig, code: string): Promise<RawResponse> {
  return rawRequest(rig.port, {
    method: "POST", path: "/app/auth/exchange",
    headers: { "content-type": "application/json", origin: rig.origin, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" },
    body: JSON.stringify({ code }),
  });
}

export interface SignedIn {
  readonly sid: string;
  readonly appToken: string;
  /** `fv_app=<sid>` */
  readonly cookie: string;
}

export async function signIn(rig: PlaneRig): Promise<SignedIn> {
  const response = await exchange(rig, await mint(rig));
  if (response.status !== 200) throw new Error(`exchange ${response.status}: ${response.text}`);
  const appToken = (jsonOf(response).data as { appToken: string }).appToken;
  const cookie = setCookies(response).find((line) => line.startsWith("fv_app="))?.split(";")[0] ?? "";
  return { sid: cookie.slice("fv_app=".length), appToken, cookie };
}

/** Browser-shaped headers of a same-origin app request. */
export function appHeaders(rig: PlaneRig, session: SignedIn, extra: Record<string, string> = {}): Record<string, string> {
  return { origin: rig.origin, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", cookie: session.cookie, "x-fv-app": session.appToken, ...extra };
}
