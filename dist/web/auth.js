/**
 * App-plane credentials (web spec SC-1, SC-2, SC-3, D4, D5, F10, F18). All in memory: a process restart
 * invalidates every code and session.
 *
 * - Mint secret: 32 random bytes per process, written only to the 0600 app-mint-<port>.json. The CLI proves it
 *   holds it with `x-fv-mint = HMAC(secret, "fv-mint:" + serverNonce)`; the server proves it with the
 *   challenge `proof = HMAC(secret, "fv-challenge:" + n)`, so neither side sends the secret.
 * - Server nonces are stateless: `ts.random.HMAC(nonceKey, ts.random)`, valid 30 s. Only nonces consumed
 *   by a mint with a valid header enter the used-set, which nobody without the secret can fill.
 * - Launch codes: 32 random bytes, single use, 120 s, stored as a hash with the folder they bind.
 * - App sessions: a cookie id (32 random bytes) and a header token (24 random bytes and an 8-byte HMAC tag
 *   under a per-process key, so a 401 can tell "this process issued it, the session ended" from "another
 *   process issued it", i.e. a restart; S4-R1-01), both stored as hashes; a request
 *   passes only when both belong to the same session (F18), and every cookie value is tried. Idle expiry
 *   12 h, at most 8 (the least recently used goes). `header-only` is the D4 WebKit fallback.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
export const SERVER_NONCE_TTL_MS = 30_000;
export const LAUNCH_CODE_TTL_MS = 120_000;
export const APP_SESSION_IDLE_MS = 12 * 60 * 60 * 1_000;
export const MAX_APP_SESSIONS = 8;
/** Clock skew accepted on a nonce from the future (the server minted it, so only its own clock counts). */
const NONCE_FUTURE_SKEW_MS = 1_000;
const MAX_LIVE_CODES = 64;
const TOKEN_RANDOM_BYTES = 24;
const TOKEN_TAG_BYTES = 8;
/** More fv_app values than this in one request are not tried (cookie tossing needs only a few). */
const MAX_COOKIE_VALUES = 16;
export function randomToken(bytes = 32) {
    return randomBytes(bytes).toString("base64url");
}
export function sha256(text) {
    return createHash("sha256").update(text).digest("hex");
}
export function hmacBase64url(secret, text) {
    return createHmac("sha256", secret).update(text).digest("base64url");
}
/** Constant-time comparison after a length check. */
export function safeEqual(a, b) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}
function withoutKey(map, keep) {
    return new Map([...map].filter(([, value]) => keep(value)));
}
export function createAppAuth(options = {}) {
    const clock = options.clock ?? Date.now;
    const cookieMode = options.cookieMode ?? "cookie+header";
    const secret = randomBytes(32);
    const nonceKey = randomBytes(32);
    const tokenKey = randomBytes(32);
    let usedNonces = new Map();
    let codes = new Map();
    let sessions = new Map();
    const nonceMac = (body) => hmacBase64url(nonceKey, body);
    const tokenTag = (random) => createHmac("sha256", tokenKey).update("fv-app-token:").update(random).digest().subarray(0, TOKEN_TAG_BYTES);
    function issueAppToken() {
        const random = randomBytes(TOKEN_RANDOM_BYTES);
        return Buffer.concat([random, tokenTag(random)]).toString("base64url");
    }
    function issuedHere(token) {
        if (!/^[A-Za-z0-9_-]{43}$/u.test(token))
            return false;
        const raw = Buffer.from(token, "base64url");
        if (raw.length !== TOKEN_RANDOM_BYTES + TOKEN_TAG_BYTES)
            return false;
        return timingSafeEqual(raw.subarray(TOKEN_RANDOM_BYTES), tokenTag(raw.subarray(0, TOKEN_RANDOM_BYTES)));
    }
    function nonceFresh(serverNonce) {
        const [ts, random, mac] = serverNonce.split(".");
        if (ts === undefined || random === undefined || mac === undefined)
            return false;
        if (!safeEqual(mac, nonceMac(`${ts}.${random}`)))
            return false;
        const age = clock() - Number.parseInt(ts, 36);
        return age <= SERVER_NONCE_TTL_MS && age >= -NONCE_FUTURE_SKEW_MS;
    }
    function issueCode(binding) {
        const now = clock();
        codes = withoutKey(codes, (record) => record.expiresAt > now);
        if (codes.size >= MAX_LIVE_CODES)
            codes = new Map([...codes].slice(1));
        const code = randomToken();
        codes.set(sha256(code), { ...binding, expiresAt: now + LAUNCH_CODE_TTL_MS });
        return code;
    }
    function liveRecord(code) {
        const record = codes.get(sha256(code));
        return record !== undefined && record.expiresAt > clock() ? record : undefined;
    }
    function startSession(record) {
        const now = clock();
        sessions = withoutKey(sessions, (session) => now - session.lastUsedAt < APP_SESSION_IDLE_MS);
        if (sessions.size >= MAX_APP_SESSIONS) {
            const oldest = [...sessions.values()].reduce((a, b) => (b.lastUsedAt < a.lastUsedAt ? b : a));
            sessions = withoutKey(sessions, (session) => session.key !== oldest.key);
        }
        const sid = randomToken();
        const appToken = issueAppToken();
        const key = sha256(sid);
        sessions.set(key, { key, tokenHash: sha256(appToken), createdAt: now, lastUsedAt: now, ...(record.folder !== undefined ? { launchFolder: record.folder } : {}) });
        return {
            ok: true, sid, key, appToken, expiresAt: now + APP_SESSION_IDLE_MS,
            ...(record.folder !== undefined ? { launchFolder: record.folder } : {}),
            ...(record.redirectFile !== undefined ? { redirectFile: record.redirectFile } : {}),
        };
    }
    function touch(session) {
        const next = { ...session, lastUsedAt: clock() };
        sessions.set(session.key, next);
        return next;
    }
    function live(session) {
        return session !== undefined && clock() - session.lastUsedAt < APP_SESSION_IDLE_MS;
    }
    function byCookie(cookieIds, tokenHash) {
        for (const id of cookieIds.slice(0, MAX_COOKIE_VALUES)) {
            const session = sessions.get(sha256(id));
            if (live(session) && safeEqual(session.tokenHash, tokenHash))
                return session;
        }
        return undefined;
    }
    function byToken(tokenHash) {
        return [...sessions.values()].find((session) => live(session) && safeEqual(session.tokenHash, tokenHash));
    }
    return {
        mintSecret: secret.toString("base64url"),
        cookieMode,
        challenge(n) {
            const body = `${clock().toString(36)}.${randomToken(16)}`;
            return { proof: hmacBase64url(secret, `fv-challenge:${n}`), serverNonce: `${body}.${nonceMac(body)}` };
        },
        validMintHeader: (serverNonce, header) => safeEqual(header, hmacBase64url(secret, `fv-mint:${serverNonce}`)),
        mint(serverNonce, header, binding = {}) {
            if (!safeEqual(header, hmacBase64url(secret, `fv-mint:${serverNonce}`)))
                return { ok: false, reason: "bad-proof" };
            if (!nonceFresh(serverNonce))
                return { ok: false, reason: "nonce-expired" };
            const now = clock();
            usedNonces = withoutKey(usedNonces, (expires) => expires > now);
            if (usedNonces.has(serverNonce))
                return { ok: false, reason: "nonce-used" };
            usedNonces.set(serverNonce, now + SERVER_NONCE_TTL_MS + NONCE_FUTURE_SKEW_MS);
            return { ok: true, code: issueCode(binding) };
        },
        mintLocal: (binding = {}) => issueCode(binding),
        isLiveCode: (code) => liveRecord(code) !== undefined,
        exchange(code) {
            const record = liveRecord(code);
            if (record === undefined)
                return { ok: false };
            codes.delete(sha256(code));
            return startSession(record);
        },
        authenticate(cookieIds, headerToken) {
            if (headerToken === undefined)
                return undefined;
            const tokenHash = sha256(headerToken);
            const found = cookieMode === "header-only" ? byToken(tokenHash) : byCookie(cookieIds, tokenHash);
            return found === undefined ? undefined : touch(found);
        },
        issuedHere,
        hasLiveSession(key) {
            return live(sessions.get(key));
        },
        logout(session) {
            sessions = withoutKey(sessions, (item) => item.key !== session.key);
        },
        sweep() {
            const now = clock();
            const expired = [...codes.values()].filter((record) => record.expiresAt <= now);
            codes = withoutKey(codes, (record) => record.expiresAt > now);
            return expired.map(({ folder, redirectFile }) => ({ ...(folder !== undefined ? { folder } : {}), ...(redirectFile !== undefined ? { redirectFile } : {}) }));
        },
        debugState: () => ({ codes: [...codes.entries()], sessions: [...sessions.values()], usedNonces: usedNonces.size }),
    };
}
