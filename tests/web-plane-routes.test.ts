/**
 * App plane routes of this part: meta, the gateway connection token (D13, T-SEC-TOKEN), the SC-22
 * limits on the auth routes and on app sessions, and T-SEC-FLOOD (another client's challenges, bad
 * mints and bad exchanges never stop a real sign-in).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTO_MODE_DETAIL } from "../src/agent/service/copy.js";
import { HELP_COMMAND_IDS } from "../src/agent/service/parity.js";
import { ACCEPT_ALL_MODE_DETAIL, FULL_MODE_DETAIL } from "../src/app/views/help.js";
import { PERMISSION_KEY_GUARD_MS, TYPING_KEY_GUARD_MS, TYPING_PAUSE_MS } from "../src/agent/service/prompt-guard.js";
import type { MetaResponse } from "../src/web/protocol.js";
import { appHeaders, bootPlane, challenge, exchange, GATEWAY_TOKEN, hmac, mint, signIn, type PlaneRig } from "./helpers/app-plane.js";
import type { ReloadContext } from "../src/gateway/reload.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";
import { jsonOf, rawRequest } from "./helpers/raw-http.js";

let dir: string;
let rigs: PlaneRig[] = [];

async function boot(...args: Parameters<typeof bootPlane> extends [string, ...infer Rest] ? Rest : never): Promise<PlaneRig> {
  const rig = await bootPlane(join(dir, "app-audit.jsonl"), ...args);
  rigs = [...rigs, rig];
  return rig;
}

function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let at = Date.now();
  return { now: () => at, advance: (ms) => { at += ms; } };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-plane-routes-"));
});
afterEach(async () => {
  await Promise.all(rigs.map((rig) => rig.close()));
  rigs = [];
  await rm(dir, { recursive: true, force: true });
});

function tokenRequest(rig: PlaneRig, session: Awaited<ReturnType<typeof signIn>>, purpose: string): Promise<number> {
  return rawRequest(rig.port, { method: "POST", path: "/app/api/tools/connection/token", headers: { ...appHeaders(rig, session), "content-type": "application/json" }, body: JSON.stringify({ purpose }) }).then((r) => r.status);
}

describe("GET /app/api/meta", () => {
  it("lists every command with its web parity, the mode cycle and the prompt guard", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const response = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session) });
    expect(response.status).toBe(200);
    const meta = jsonOf(response).data as MetaResponse;
    expect(meta.commands.map((command) => command.id).sort()).toEqual([...HELP_COMMAND_IDS].sort());
    expect(meta.commands.find((command) => command.id === "/modelo")?.paletteRank).toBe(0);
    expect(meta.modeCycle).toEqual(["ask", "auto-edit", "plan"]);
    expect(meta.promptGuard).toEqual({ keyGuardMs: PERMISSION_KEY_GUARD_MS, typingPauseMs: TYPING_PAUSE_MS, typingKeyGuardMs: TYPING_KEY_GUARD_MS });
    expect(meta.appOrigin).toBe(rig.origin);
    expect(meta.lang).toBe("es");
    expect(meta.features).toEqual({ nativePicker: false, sandboxEngine: "none", webShell: true });
    // P44, S6-R1-08: the Modo menu's lines are copy.ts / help.ts's, the same the TUI /modo picker shows.
    expect(meta.modeDetails.auto).toEqual(AUTO_MODE_DETAIL);
    expect(meta.modeDetails.full).toEqual(FULL_MODE_DETAIL);
    expect(meta.modeDetails["accept-all"]).toEqual(ACCEPT_ALL_MODE_DETAIL);
    expect(Object.keys(meta.modeDetails).sort()).toEqual(["accept-all", "ask", "auto", "auto-edit", "full", "plan"]);
  });
});

describe("D13 and T-SEC-TOKEN: the gateway token", () => {
  it("GET / carries no token by default when the app plane is mounted", async () => {
    const rig = await boot();
    const page = await rawRequest(rig.port, { path: "/" });
    expect(page.status).toBe(200);
    expect(page.text).not.toContain(GATEWAY_TOKEN);
    expect(page.text).not.toContain('name="fv-gateway-token"');
    expect(page.text).toContain(`<meta name="fv-app-origin" content="${rig.origin}">`);
  });

  it("the opt-in dashboardTokenInPage puts it back", async () => {
    const rig = await boot({}, { config: testConfig({ port: 0, dashboardTokenInPage: true }) });
    expect((await rawRequest(rig.port, { path: "/" })).text).toContain(`<meta name="fv-gateway-token" content="${GATEWAY_TOKEN}">`);
  });

  it("S8: the opt-in saved later applies on the next page load after a gateway reload, and back off", async () => {
    const rig = await boot();
    const ctx = (dashboardTokenInPage: boolean): ReloadContext => ({ catalog: testCatalog({ alpha: rig.upstream.url, beta: rig.upstream.url }), config: testConfig({ port: 0, dashboardTokenInPage }), keys: {} });
    rig.gateway.reload(ctx(true));
    expect((await rawRequest(rig.port, { path: "/" })).text).toContain(`<meta name="fv-gateway-token" content="${GATEWAY_TOKEN}">`);
    rig.gateway.reload(ctx(false));
    expect((await rawRequest(rig.port, { path: "/" })).text).not.toContain(GATEWAY_TOKEN);
  });

  it("an app session gets it from /tools/connection/token; /tools/connection shows it masked", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const token = await rawRequest(rig.port, { method: "POST", path: "/app/api/tools/connection/token", headers: { ...appHeaders(rig, session), "content-type": "application/json" }, body: '{"purpose":"page"}' });
    expect(jsonOf(token)).toEqual({ ok: true, data: { token: GATEWAY_TOKEN } });
    expect(token.headers["cache-control"]).toBe("no-store");
    const info = await rawRequest(rig.port, { path: "/app/api/tools/connection", headers: appHeaders(rig, session) });
    const data = jsonOf(info).data as { baseUrl: string; tokenMasked: string };
    expect(data.baseUrl).toBe(`${rig.origin}/v1`);
    expect(data.tokenMasked).not.toContain(GATEWAY_TOKEN.slice(9, 15));
    expect(info.text).not.toContain(GATEWAY_TOKEN);
  });

  it("without a session the token route is 401", async () => {
    const rig = await boot();
    const response = await rawRequest(rig.port, { method: "POST", path: "/app/api/tools/connection/token", headers: { origin: rig.origin, "content-type": "application/json" }, body: '{"purpose":"page"}' });
    expect(response.status).toBe(401);
    expect(response.text).not.toContain(GATEWAY_TOKEN);
  });
});

describe("SC-22 limits", () => {
  it("token show: 5 a minute per session; page: 30 a minute", async () => {
    const clock = fakeClock();
    const rig = await boot({ clock: clock.now });
    const session = await signIn(rig);
    const shows = [];
    for (let index = 0; index < 6; index += 1) shows.push(await tokenRequest(rig, session, "show"));
    expect(shows).toEqual([200, 200, 200, 200, 200, 429]);
    const pages = [];
    for (let index = 0; index < 31; index += 1) pages.push(await tokenRequest(rig, session, "page"));
    expect(pages.filter((status) => status === 429)).toHaveLength(1);
    clock.advance(60_001);
    expect(await tokenRequest(rig, session, "show")).toBe(200);
  });

  it("mutating requests: a bucket per app session (burst, then 429)", async () => {
    const rig = await boot({ limits: { mutating: { ratePerSecond: 1, burst: 3 }, tokenPagePerMinute: 100 } });
    const session = await signIn(rig);
    const statuses = [];
    for (let index = 0; index < 4; index += 1) statuses.push(await tokenRequest(rig, session, "page"));
    expect(statuses).toEqual([200, 200, 200, 429]);
    const other = await signIn(rig);
    expect(await tokenRequest(rig, other, "page")).toBe(200);
  });

  it("mint: only valid-HMAC requests count (20 a minute); invalid ones are 403 and count for nothing", async () => {
    const rig = await boot();
    for (let index = 0; index < 50; index += 1) {
      const { serverNonce } = await challenge(rig);
      const bad = await rawRequest(rig.port, { method: "POST", path: "/app/auth/mint", headers: { "content-type": "application/json", "x-fv-mint": "b".repeat(43) }, body: JSON.stringify({ serverNonce }) });
      expect(bad.status).toBe(403);
    }
    for (let index = 0; index < 20; index += 1) await mint(rig);
    const { serverNonce } = await challenge(rig);
    const over = await rawRequest(rig.port, { method: "POST", path: "/app/auth/mint", headers: { "content-type": "application/json", "x-fv-mint": hmac(rig.plane.auth.mintSecret, `fv-mint:${serverNonce}`) }, body: JSON.stringify({ serverNonce }) });
    expect(over.status).toBe(429);
  });

  it("exchange: past 60 failures a minute each failure waits 1 s; a live code always passes", async () => {
    const waits: number[] = [];
    const rig = await boot({ sleep: (ms) => { waits.push(ms); return Promise.resolve(); } });
    for (let index = 0; index < 60; index += 1) expect((await exchange(rig, "z".repeat(43))).status).toBe(401);
    expect(waits).toEqual([]);
    expect((await exchange(rig, "z".repeat(43))).status).toBe(401);
    expect(waits).toEqual([1_000]);
    expect((await exchange(rig, await mint(rig))).status).toBe(200);
    expect(waits).toEqual([1_000]);
  });
});

describe("T-SEC-FLOOD", () => {
  it("a loop of challenges, bad mints and bad exchanges from another client does not stop a real sign-in", async () => {
    const rig = await boot({ sleep: () => Promise.resolve() });
    for (let index = 0; index < 200; index += 1) await challenge(rig);
    for (let index = 0; index < 40; index += 1) {
      const { serverNonce } = await challenge(rig);
      await rawRequest(rig.port, { method: "POST", path: "/app/auth/mint", headers: { "content-type": "application/json", "x-fv-mint": "q".repeat(43) }, body: JSON.stringify({ serverNonce }) });
    }
    for (let index = 0; index < 120; index += 1) await exchange(rig, `${String(index).padStart(3, "0")}${"z".repeat(40)}`);
    const session = await signIn(rig);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session) })).status).toBe(200);
  });
});
