/**
 * S4-R1-01: a second sign-in in the same browser must not log out the other tabs, and the re-entry
 * screen blames a restart only when the token did not come from this process.
 * - Server: a 401 for a token this process issued (logged out, idle, evicted, or its cookie replaced by a
 *   newer sign-in) is `session-ended`; a token from another process (a restart) stays `auth`.
 * - Client (web/api.ts): on a 401 it adopts a newer token another tab stored and retries once; it
 *   removes `freevibe.app` only while it still holds the token that failed (compare-and-delete).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppAuth } from "../src/web/auth.js";
import { appHeaders, bootPlane, signIn, type PlaneRig } from "./helpers/app-plane.js";
import { jsonOf, rawRequest } from "./helpers/raw-http.js";

describe("server: which 401 (S4-R1-01)", () => {
  let dir: string;
  let rigs: PlaneRig[] = [];
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "fv-session-loss-"));
  });
  afterEach(async () => {
    await Promise.all(rigs.map((rig) => rig.close()));
    rigs = [];
    await rm(dir, { recursive: true, force: true });
  });
  const boot = async (): Promise<PlaneRig> => {
    const rig = await bootPlane(join(dir, `audit-${rigs.length}.jsonl`));
    rigs = [...rigs, rig];
    return rig;
  };

  it("a token issued here whose cookie a newer sign-in replaced is session-ended, not a restart", async () => {
    const rig = await boot();
    const first = await signIn(rig);
    const second = await signIn(rig);
    const stale = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, { ...first, cookie: second.cookie }) });
    expect(stale.status).toBe(401);
    expect(jsonOf(stale)).toMatchObject({ ok: false, error: { code: "session-ended" } });
    const fresh = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, second) });
    expect(fresh.status).toBe(200);
  });

  it("a logged-out token is session-ended; a token from another process (restart) is auth", async () => {
    const rig = await boot();
    const other = await boot();
    const session = await signIn(rig);
    const fromOther = await signIn(other);
    const foreign = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, fromOther) });
    expect(jsonOf(foreign)).toMatchObject({ ok: false, error: { code: "auth" } });
    expect((await rawRequest(rig.port, { method: "POST", path: "/app/auth/logout", headers: { ...appHeaders(rig, session), "content-type": "application/json" }, body: "{}" })).status).toBe(200);
    const after = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session) });
    expect(after.status).toBe(401);
    expect(jsonOf(after)).toMatchObject({ ok: false, error: { code: "session-ended" } });
  });

  it("S4-R1-06: a fv_app cookie overwritten by another loopback port is session-ended for the token that lost it", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const clobbered = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, { ...session, cookie: "fv_app=overwritten" }) });
    expect(clobbered.status).toBe(401);
    expect(jsonOf(clobbered)).toMatchObject({ ok: false, error: { code: "session-ended" } });
  });

  it("issued tokens keep the 32-byte shape and are recognised only by the process that issued them", () => {
    const auth = createAppAuth();
    const other = createAppAuth();
    const code = auth.mintLocal();
    const result = auth.exchange(code);
    if (!result.ok) throw new Error("exchange failed");
    expect(result.appToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(auth.issuedHere(result.appToken)).toBe(true);
    expect(other.issuedHere(result.appToken)).toBe(false);
    expect(auth.issuedHere("A".repeat(43))).toBe(false);
    expect(auth.issuedHere("short")).toBe(false);
  });
});

/* ───────────────────────── client ───────────────────────── */

const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);
const KEY = "freevibe.app";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

/**
 * The part of web/api.ts these tests drive. It is loaded through a variable specifier so the node
 * typecheck (no DOM lib) does not compile the browser module; tsconfig.web.json checks it.
 */
interface Api {
  hasAppSession(): boolean;
  onSessionLost(listener: (reason: string) => void): void;
  planeGet<T>(path: string, check: (data: unknown) => T | undefined): Promise<{ readonly ok: boolean }>;
  openPlaneStream(path: string, lastEvent: number | undefined, signal: AbortSignal): Promise<Response | number>;
}
const API_MODULE = "../web/api.js";

interface ClientRig {
  readonly storage: MemoryStorage;
  readonly sent: (string | undefined)[];
  readonly api: Api;
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const META_OK = { ok: true, data: { fine: true } };
const unauthorized = (code: string): Response => reply(401, { ok: false, error: { code, message: { es: "x", en: "x" } } });

/** Loads web/api.ts fresh with `stored` in localStorage; `answer` gets the x-fv-app header of each request. */
async function loadClient(stored: string | undefined, answer: (token: string | undefined) => Response | Promise<Response>): Promise<ClientRig> {
  vi.resetModules();
  const storage = new MemoryStorage();
  if (stored !== undefined) storage.setItem(KEY, stored);
  const sent: (string | undefined)[] = [];
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const token = (init.headers as Record<string, string>)["x-fv-app"];
    sent.push(token);
    return answer(token);
  });
  const api = (await import(API_MODULE)) as Api;
  return { storage, sent, api };
}

const anyData = (data: unknown): unknown => data;

describe("client: a second sign-in in the same browser (S4-R1-01)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("an old tab adopts the newer token another tab stored and retries once; nothing is wiped", async () => {
    const rig = await loadClient(TOKEN_A, (token) => (token === TOKEN_B ? reply(200, META_OK) : unauthorized("session-ended")));
    const losses: string[] = [];
    rig.api.onSessionLost((reason) => losses.push(reason));
    rig.storage.setItem(KEY, TOKEN_B); // tab B signed in
    const result = await rig.api.planeGet("/app/api/meta", anyData);
    expect(result.ok).toBe(true);
    expect(rig.sent).toEqual([TOKEN_A, TOKEN_B]);
    expect(rig.storage.getItem(KEY)).toBe(TOKEN_B);
    expect(losses).toEqual([]);
    expect(rig.api.hasAppSession()).toBe(true);
  });

  it("two requests that fail together both adopt the newer token; neither wipes it", async () => {
    const rig = await loadClient(TOKEN_A, (token) => (token === TOKEN_B ? reply(200, META_OK) : unauthorized("session-ended")));
    rig.storage.setItem(KEY, TOKEN_B);
    const [one, two] = await Promise.all([rig.api.planeGet("/app/api/meta", anyData), rig.api.planeGet("/app/api/meta", anyData)]);
    expect(one.ok && two.ok).toBe(true);
    expect(rig.storage.getItem(KEY)).toBe(TOKEN_B);
  });

  it("a 401 for this tab's own token removes it and says the session ended (not a restart)", async () => {
    const rig = await loadClient(TOKEN_A, () => unauthorized("session-ended"));
    const losses: string[] = [];
    rig.api.onSessionLost((reason) => losses.push(reason));
    const result = await rig.api.planeGet("/app/api/meta", anyData);
    expect(result.ok).toBe(false);
    expect(rig.sent).toEqual([TOKEN_A]);
    expect(rig.storage.getItem(KEY)).toBeNull();
    expect(losses).toEqual(["ended"]);
  });

  it("only a token this process does not know (code auth) reads as a restart", async () => {
    const rig = await loadClient(TOKEN_A, () => unauthorized("auth"));
    const losses: string[] = [];
    rig.api.onSessionLost((reason) => losses.push(reason));
    await rig.api.planeGet("/app/api/meta", anyData);
    expect(losses).toEqual(["expired"]);
  });

  it("does not retry a second time: the adopted token failing too ends the session once", async () => {
    const rig = await loadClient(TOKEN_A, () => unauthorized("session-ended"));
    const losses: string[] = [];
    rig.api.onSessionLost((reason) => losses.push(reason));
    rig.storage.setItem(KEY, TOKEN_B);
    await rig.api.planeGet("/app/api/meta", anyData);
    expect(rig.sent).toEqual([TOKEN_A, TOKEN_B]);
    expect(rig.storage.getItem(KEY)).toBeNull();
    expect(losses).toEqual(["ended"]);
  });

  it("a failure that arrives after another request adopted a newer token leaves that token alone", async () => {
    let releaseSlow: (() => void) | undefined;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let calls = 0;
    const rig = await loadClient(TOKEN_A, async (token) => {
      calls += 1;
      if (token === TOKEN_B) return reply(200, META_OK);
      if (calls === 1) {
        await slowGate;
        return unauthorized("session-ended");
      }
      return unauthorized("session-ended");
    });
    const slow = rig.api.planeGet("/app/api/meta", anyData);
    rig.storage.setItem(KEY, TOKEN_B);
    expect((await rig.api.planeGet("/app/api/meta", anyData)).ok).toBe(true);
    releaseSlow?.();
    expect((await slow).ok).toBe(true);
    expect(rig.storage.getItem(KEY)).toBe(TOKEN_B);
  });
});

describe("client: the event stream's 401 says why, as a request's does (UI-03, PAR-113)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([["session-ended", "ended"], ["auth", "expired"]])("a stream 401 with code %s is a loss of %s", async (code, reason) => {
    // An evicted session, or a browser restart that dropped the session cookie, is this process's token: session-ended.
    const rig = await loadClient(TOKEN_A, () => unauthorized(code));
    const losses: string[] = [];
    rig.api.onSessionLost((lost) => losses.push(lost));
    expect(await rig.api.openPlaneStream("/app/api/events", undefined, new AbortController().signal)).toBe(401);
    expect(rig.storage.getItem(KEY)).toBeNull();
    expect(losses).toEqual([reason]);
  });
});
