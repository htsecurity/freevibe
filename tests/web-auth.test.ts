/**
 * App-plane credentials (web spec SC-2, SC-3, D4, D5, F10, F18): the HMAC mint challenge with stateless
 * server nonces, single-use launch codes, and app sessions whose cookie id and header token must belong
 * to the same session. Everything runs on a fake clock.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { APP_SESSION_IDLE_MS, LAUNCH_CODE_TTL_MS, MAX_APP_SESSIONS, SERVER_NONCE_TTL_MS, createAppAuth, type AppAuth } from "../src/web/auth.js";

const N = "n".repeat(43);

function fakeClock(start = 1_765_000_000_000): { now: () => number; advance: (ms: number) => void } {
  let at = start;
  return { now: () => at, advance: (ms) => { at += ms; } };
}

function hmac(secret: string, text: string): string {
  return createHmac("sha256", Buffer.from(secret, "base64url")).update(text).digest("base64url");
}

function mintCode(auth: AppAuth, folder?: string): string {
  const { serverNonce } = auth.challenge(N);
  const result = auth.mint(serverNonce, hmac(auth.mintSecret, `fv-mint:${serverNonce}`), folder === undefined ? {} : { folder });
  if (!result.ok) throw new Error(`mint failed: ${result.reason}`);
  return result.code;
}

describe("mint challenge (SC-2)", () => {
  it("the proof is HMAC(mintSecret, fv-challenge:n), and the secret is 32 random bytes", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    expect(Buffer.from(auth.mintSecret, "base64url")).toHaveLength(32);
    const { proof } = auth.challenge(N);
    expect(proof).toBe(hmac(auth.mintSecret, `fv-challenge:${N}`));
    expect(createAppAuth({ clock: fakeClock().now }).mintSecret).not.toBe(auth.mintSecret);
  });

  it("a mint header that is not HMAC(mintSecret, fv-mint:nonce) is refused as bad-proof", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const { serverNonce } = auth.challenge(N);
    expect(auth.mint(serverNonce, hmac("A".repeat(43), `fv-mint:${serverNonce}`))).toEqual({ ok: false, reason: "bad-proof" });
  });

  it("server nonces are stateless, valid 30 s and single use once a valid mint consumed them", () => {
    const clock = fakeClock();
    const auth = createAppAuth({ clock: clock.now });
    const { serverNonce } = auth.challenge(N);
    const header = hmac(auth.mintSecret, `fv-mint:${serverNonce}`);
    expect(auth.mint(serverNonce, header).ok).toBe(true);
    expect(auth.mint(serverNonce, header)).toEqual({ ok: false, reason: "nonce-used" });
    const late = auth.challenge(N).serverNonce;
    clock.advance(SERVER_NONCE_TTL_MS + 1);
    expect(auth.mint(late, hmac(auth.mintSecret, `fv-mint:${late}`))).toEqual({ ok: false, reason: "nonce-expired" });
  });

  it("a nonce another process forged (wrong MAC) is refused even with a valid mint header for it", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const forged = `${Date.now().toString(36)}.${"a".repeat(22)}.${"b".repeat(43)}`;
    expect(auth.mint(forged, hmac(auth.mintSecret, `fv-mint:${forged}`))).toEqual({ ok: false, reason: "nonce-expired" });
  });
});

describe("launch codes (SC-1)", () => {
  it("a code is 32 random bytes, exchanged once, and binds the folder it was minted for", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const code = mintCode(auth, "/Users/x/proyecto");
    expect(Buffer.from(code, "base64url")).toHaveLength(32);
    const first = auth.exchange(code);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.launchFolder).toBe("/Users/x/proyecto");
    expect(auth.exchange(code)).toEqual({ ok: false });
  });

  it("a code expires 120 s after the mint", () => {
    const clock = fakeClock();
    const auth = createAppAuth({ clock: clock.now });
    const code = mintCode(auth);
    clock.advance(LAUNCH_CODE_TTL_MS + 1);
    expect(auth.exchange(code)).toEqual({ ok: false });
  });

  it("knows a live code without consuming it (the exchange limiter never counts it)", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const code = mintCode(auth);
    expect(auth.isLiveCode(code)).toBe(true);
    expect(auth.isLiveCode("x".repeat(43))).toBe(false);
    expect(auth.exchange(code).ok).toBe(true);
    expect(auth.isLiveCode(code)).toBe(false);
  });
});

describe("app sessions (SC-3, F18)", () => {
  function signIn(auth: AppAuth): { sid: string; appToken: string } {
    const result = auth.exchange(mintCode(auth));
    if (!result.ok) throw new Error("exchange failed");
    return { sid: result.sid, appToken: result.appToken };
  }

  it("needs the cookie id and the header token of the same session", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const a = signIn(auth);
    const b = signIn(auth);
    expect(auth.authenticate([a.sid], a.appToken)).toBeDefined();
    expect(auth.authenticate([a.sid], b.appToken)).toBeUndefined();
    expect(auth.authenticate([], a.appToken)).toBeUndefined();
    expect(auth.authenticate([a.sid], undefined)).toBeUndefined();
  });

  it("tries every fv_app value, so a shadow cookie cannot lock the user out", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const a = signIn(auth);
    expect(auth.authenticate(["shadow-value", a.sid], a.appToken)).toBeDefined();
  });

  it("header-only mode (the D4 WebKit fallback) accepts the token alone", () => {
    const auth = createAppAuth({ clock: fakeClock().now, cookieMode: "header-only" });
    const a = signIn(auth);
    expect(auth.authenticate([], a.appToken)).toBeDefined();
    expect(auth.authenticate([], "y".repeat(43))).toBeUndefined();
  });

  it("expires after 12 h idle, and use keeps it alive", () => {
    const clock = fakeClock();
    const auth = createAppAuth({ clock: clock.now });
    const a = signIn(auth);
    clock.advance(APP_SESSION_IDLE_MS - 1_000);
    expect(auth.authenticate([a.sid], a.appToken)).toBeDefined();
    clock.advance(APP_SESSION_IDLE_MS - 1_000);
    expect(auth.authenticate([a.sid], a.appToken)).toBeDefined();
    clock.advance(APP_SESSION_IDLE_MS + 1);
    expect(auth.authenticate([a.sid], a.appToken)).toBeUndefined();
  });

  it("keeps at most 8 sessions, dropping the least recently used", () => {
    const clock = fakeClock();
    const auth = createAppAuth({ clock: clock.now });
    const sessions = Array.from({ length: MAX_APP_SESSIONS }, () => {
      clock.advance(1);
      return signIn(auth);
    });
    const [oldest, second] = sessions;
    if (!oldest || !second) throw new Error("no sessions");
    clock.advance(1);
    expect(auth.authenticate([oldest.sid], oldest.appToken)).toBeDefined();
    clock.advance(1);
    signIn(auth);
    expect(auth.authenticate([oldest.sid], oldest.appToken)).toBeDefined();
    expect(auth.authenticate([second.sid], second.appToken)).toBeUndefined();
  });

  it("logout ends the session", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const a = signIn(auth);
    const session = auth.authenticate([a.sid], a.appToken);
    if (!session) throw new Error("no session");
    expect(auth.hasLiveSession(session.key)).toBe(true);
    auth.logout(session);
    expect(auth.hasLiveSession(session.key)).toBe(false);
    expect(auth.authenticate([a.sid], a.appToken)).toBeUndefined();
  });

  it("stores hashes only: no secret value appears in the auth's own state dump", () => {
    const auth = createAppAuth({ clock: fakeClock().now });
    const code = mintCode(auth);
    const a = auth.exchange(code);
    if (!a.ok) throw new Error("exchange failed");
    const dump = JSON.stringify(auth.debugState());
    for (const secret of [code, a.sid, a.appToken]) expect(dump).not.toContain(secret);
  });
});
