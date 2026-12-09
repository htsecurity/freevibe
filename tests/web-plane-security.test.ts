/**
 * App plane pipeline on the real gateway (web spec §3.2, SC-2..SC-6, SC-22, D4, D13, D29): OPTIONS and
 * unknown routes, 421 on any Host other than the canonical IP literal, Fetch Metadata and `navigate`
 * rejection, the exact Origin rule with the CLI mint exception, JSON-only bodies with caps, and the
 * credential tests T-SEC-A2, T-SEC-4/5 and T-SEC-COOKIE. Every request is an exact raw request.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appHeaders, bootPlane, challenge, exchange, GATEWAY_TOKEN, hmac, mint, signIn, type PlaneRig } from "./helpers/app-plane.js";
import { jsonOf, rawRequest, setCookies, without } from "./helpers/raw-http.js";

let dir: string;
let rigs: PlaneRig[] = [];

async function boot(...args: Parameters<typeof bootPlane> extends [string, ...infer Rest] ? Rest : never): Promise<PlaneRig> {
  const rig = await bootPlane(join(dir, "app-audit.jsonl"), ...args);
  rigs = [...rigs, rig];
  return rig;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-plane-sec-"));
});
afterEach(async () => {
  await Promise.all(rigs.map((rig) => rig.close()));
  rigs = [];
  await rm(dir, { recursive: true, force: true });
});

describe("routing (§3.2 step 3.1)", () => {
  it("OPTIONS on any /app path is 403 with no CORS header", async () => {
    const rig = await boot();
    for (const path of ["/app/api/meta", "/app/auth/mint", "/app/nope"]) {
      const response = await rawRequest(rig.port, { method: "OPTIONS", path, headers: { origin: "http://localhost:5173", "access-control-request-method": "POST" } });
      expect(response.status, path).toBe(403);
      expect(response.headers["access-control-allow-origin"], path).toBeUndefined();
    }
  });

  it("an unknown /app route is 404 in the envelope, no-store", async () => {
    const rig = await boot();
    const response = await rawRequest(rig.port, { path: "/app/api/nope" });
    expect(response.status).toBe(404);
    expect(jsonOf(response)).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("without options.app nothing under /app exists", async () => {
    const rig = await boot({}, { app: undefined });
    expect((await rawRequest(rig.port, { path: `/app/auth/challenge?n=${"n".repeat(43)}` })).status).toBe(404);
  });

  it("every response carries the base security headers", async () => {
    const rig = await boot();
    const response = await rawRequest(rig.port, { path: "/health" });
    expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(response.headers["permissions-policy"]).toContain("camera=()");
    expect(response.headers["x-frame-options"]).toBe("DENY");
  });
});

describe("Host (§3.2 steps 2 and 3.3, D29)", () => {
  it("the app plane answers only the canonical IP literal: localhost and [::1] get 421", async () => {
    const rig = await boot();
    for (const host of [`localhost:${rig.port}`, `[::1]:${rig.port}`]) {
      const response = await rawRequest(rig.port, { path: `/app/auth/challenge?n=${"n".repeat(43)}`, headers: { host } });
      expect(response.status, host).toBe(421);
      expect(jsonOf(response)).toMatchObject({ ok: false, error: { code: "wrong-host" } });
    }
    expect((await rawRequest(rig.port, { path: `/app/auth/challenge?n=${"n".repeat(43)}` })).status).toBe(200);
  });

  it("a Host outside the loopback allow-list is 421 everywhere", async () => {
    const rig = await boot();
    for (const path of ["/", "/app/api/meta", "/v1/models"]) {
      expect((await rawRequest(rig.port, { path, headers: { host: "evil.example" } })).status, path).toBe(421);
    }
  });
});

describe("Fetch Metadata and Origin (§3.2 steps 3.4, 3.5)", () => {
  it("Sec-Fetch-Site other than same-origin is 403", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    for (const site of ["same-site", "cross-site", "none"]) {
      const response = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session, { "sec-fetch-site": site }) });
      expect(response.status, site).toBe(403);
    }
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session) })).status).toBe(200);
  });

  it("a top-level navigation (Sec-Fetch-Mode: navigate) never drives the API", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const response = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session, { "sec-fetch-mode": "navigate" }) });
    expect(response.status).toBe(403);
  });

  it("a POST needs Origin equal to the canonical origin; allowedOrigins and localhost do not count", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const post = (origin: string | undefined): Promise<number> => {
      const rest = without({ ...appHeaders(rig, session), "content-type": "application/json" }, "origin");
      return rawRequest(rig.port, { method: "POST", path: "/app/api/tools/connection/token", headers: origin === undefined ? rest : { ...rest, origin }, body: '{"purpose":"page"}' }).then((r) => r.status);
    };
    expect(await post(undefined)).toBe(403);
    expect(await post("http://localhost:5173")).toBe(403);
    expect(await post(`http://localhost:${rig.port}`)).toBe(403);
    expect(await post(`http://[::1]:${rig.port}`)).toBe(403);
    expect(await post(rig.origin)).toBe(200);
  });

  it("a GET with a present Origin must match it too", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session, { origin: "http://127.0.0.1:5173" }) })).status).toBe(403);
    const noOrigin = without(appHeaders(rig, session), "origin");
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: noOrigin })).status).toBe(200);
  });
});

describe("mint (SC-2): the CLI's route", () => {
  it("refuses any Origin, Cookie or Sec-Fetch-* header, so a browser can never call it", async () => {
    const rig = await boot();
    const { serverNonce } = await challenge(rig);
    const good = hmac(rig.plane.auth.mintSecret, `fv-mint:${serverNonce}`);
    for (const extra of [{ origin: rig.origin }, { cookie: "a=b" }, { "sec-fetch-mode": "cors" }, { "sec-fetch-site": "same-origin" }, { "sec-fetch-dest": "empty" }]) {
      const response = await rawRequest(rig.port, { method: "POST", path: "/app/auth/mint", headers: { "content-type": "application/json", "x-fv-mint": good, ...extra }, body: JSON.stringify({ serverNonce }) });
      expect(response.status, JSON.stringify(extra)).toBe(403);
    }
    const fetched = await fetch(`${rig.origin}/app/auth/mint`, { method: "POST", headers: { "content-type": "application/json", "x-fv-mint": good }, body: JSON.stringify({ serverNonce }) });
    expect(fetched.status).toBe(403);
  });

  it("a wrong or missing x-fv-mint is 403; the right one returns a code", async () => {
    const rig = await boot();
    const { serverNonce } = await challenge(rig);
    const post = (headers: Record<string, string>): Promise<number> =>
      rawRequest(rig.port, { method: "POST", path: "/app/auth/mint", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ serverNonce }) }).then((r) => r.status);
    expect(await post({})).toBe(403);
    expect(await post({ "x-fv-mint": hmac("A".repeat(43), `fv-mint:${serverNonce}`) })).toBe(403);
    expect(await post({ "x-fv-mint": hmac(rig.plane.auth.mintSecret, `fv-mint:${serverNonce}`) })).toBe(200);
    expect(await post({ "x-fv-mint": hmac(rig.plane.auth.mintSecret, `fv-mint:${serverNonce}`) })).toBe(409);
  });

  it("the challenge proof verifies with the secret", async () => {
    const rig = await boot();
    const { proof } = await challenge(rig);
    expect(proof).toBe(hmac(rig.plane.auth.mintSecret, `fv-challenge:${"n".repeat(43)}`));
  });
});

describe("bodies (§2.1, SC-22)", () => {
  it("JSON only (415), capped (413), parsed strictly (400 naming the field, never the value)", async () => {
    const rig = await boot();
    const code = await mint(rig);
    const headers = { origin: rig.origin, "sec-fetch-site": "same-origin" };
    const send = (body: string, type = "application/json") => rawRequest(rig.port, { method: "POST", path: "/app/auth/exchange", headers: { ...headers, "content-type": type }, body });
    expect((await send(JSON.stringify({ code }), "text/plain")).status).toBe(415);
    expect((await send(`{"code":"${"x".repeat(20_000)}"}`)).status).toBe(413);
    expect((await send("{not json")).status).toBe(400);
    const planted = "sk-or-v1-planted-0123456789abcdef";
    const strict = await send(JSON.stringify({ code, [planted]: planted }));
    expect(strict.status).toBe(400);
    expect(strict.text).not.toContain(planted);
    expect((await send(JSON.stringify({ code }))).status).toBe(200);
  });
});

describe("credentials (SC-3, SC-5)", () => {
  it("exchange sets fv_app HttpOnly, SameSite=Strict, Path=/app/, without Secure", async () => {
    const rig = await boot();
    const response = await exchange(rig, await mint(rig));
    const cookie = setCookies(response).find((line) => line.startsWith("fv_app="));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/; HttpOnly/u);
    expect(cookie).toMatch(/; SameSite=Strict/u);
    expect(cookie).toMatch(/; Path=\/app\//u);
    expect(cookie).not.toMatch(/Secure/u);
    expect(jsonOf(response)).toMatchObject({ ok: true, data: { appToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u) } });
  });

  it("T-SEC-A2: the cookie without the header is 401; a stolen header from another port's origin is 403", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { cookie: session.cookie } })).status).toBe(401);
    const otherPort = `http://127.0.0.1:${rig.port + 1}`;
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { ...appHeaders(rig, session), origin: otherPort, "sec-fetch-site": "same-site" } })).status).toBe(403);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { ...appHeaders(rig, session), origin: otherPort } })).status).toBe(403);
  });

  it("T-SEC-4/5: the gateway token opens nothing on /app, and the app credential opens nothing on /v1", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const browser = without(appHeaders(rig, session), "cookie", "x-fv-app");
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { ...browser, authorization: `Bearer ${GATEWAY_TOKEN}` } })).status).toBe(401);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { ...browser, "x-api-key": GATEWAY_TOKEN } })).status).toBe(401);
    expect((await rawRequest(rig.port, { path: "/v1/models", headers: { cookie: session.cookie, "x-fv-app": session.appToken } })).status).toBe(401);
    expect((await rawRequest(rig.port, { path: "/v1/models", headers: { authorization: `Bearer ${session.appToken}` } })).status).toBe(401);
    expect((await rawRequest(rig.port, { path: "/api/status", headers: { authorization: `Bearer ${session.appToken}` } })).status).toBe(401);
    expect((await rawRequest(rig.port, { path: "/v1/models", headers: { authorization: `Bearer ${GATEWAY_TOKEN}` } })).status).toBe(200);
  });

  it("T-SEC-COOKIE: a shadow fv_app does not cause a 401 loop; session A's cookie with session B's token is 401", async () => {
    const rig = await boot();
    const a = await signIn(rig);
    const b = await signIn(rig);
    const shadow = await rawRequest(rig.port, {
      path: "/app/api/meta",
      rawHeaders: [["origin", rig.origin], ["x-fv-app", a.appToken], ["cookie", "fv_app=shadow-from-another-port"], ["cookie", a.cookie]],
    });
    expect(shadow.status).toBe(200);
    const sameLine = await rawRequest(rig.port, { path: "/app/api/meta", headers: { ...appHeaders(rig, a), cookie: `fv_app=shadow; ${a.cookie}` } });
    expect(sameLine.status).toBe(200);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { ...appHeaders(rig, a), "x-fv-app": b.appToken } })).status).toBe(401);
  });

  it("logout ends the session and clears the cookie", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const out = await rawRequest(rig.port, { method: "POST", path: "/app/auth/logout", headers: { ...appHeaders(rig, session), "content-type": "application/json" }, body: "{}" });
    expect(out.status).toBe(200);
    expect(setCookies(out).some((line) => line.startsWith("fv_app=;") && /Max-Age=0/u.test(line))).toBe(true);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session) })).status).toBe(401);
  });

  it("D4 fallback: header-only mode sets no cookie and accepts the header token alone", async () => {
    const rig = await boot({ cookieMode: "header-only" });
    const response = await exchange(rig, await mint(rig));
    expect(setCookies(response).filter((line) => line.startsWith("fv_app="))).toEqual([]);
    const appToken = (jsonOf(response).data as { appToken: string }).appToken;
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { origin: rig.origin, "x-fv-app": appToken } })).status).toBe(200);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: { origin: rig.origin } })).status).toBe(401);
  });

  it("an error message is Localized and never carries the request body", async () => {
    const rig = await boot();
    const response = await rawRequest(rig.port, { path: "/app/api/meta" });
    expect(response.status).toBe(401);
    expect(jsonOf(response)).toMatchObject({ ok: false, error: { code: "auth", message: { es: expect.any(String), en: expect.any(String) } } });
  });
});

describe("audit (SC-18)", () => {
  it("records mint, exchange, logout and token show without any secret", async () => {
    const rig = await boot();
    const session = await signIn(rig);
    const show = await rawRequest(rig.port, { method: "POST", path: "/app/api/tools/connection/token", headers: { ...appHeaders(rig, session), "content-type": "application/json" }, body: '{"purpose":"show"}' });
    expect(show.status).toBe(200);
    await rawRequest(rig.port, { method: "POST", path: "/app/auth/logout", headers: { ...appHeaders(rig, session), "content-type": "application/json" }, body: "{}" });
    await rig.plane.flush();
    const text = await readFile(join(dir, "app-audit.jsonl"), "utf8");
    const events = text.trim().split("\n").map((line) => (JSON.parse(line) as { event: string }).event);
    expect(events).toEqual(["auth.mint", "auth.exchange", "token.show", "auth.logout"]);
    for (const secret of [rig.plane.auth.mintSecret, session.appToken, session.sid, GATEWAY_TOKEN]) expect(text).not.toContain(secret);
  });
});
