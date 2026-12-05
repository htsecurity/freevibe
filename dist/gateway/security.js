import { timingSafeEqual } from "node:crypto";
export function allowedHosts(port) {
    return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}
export function ownOrigins(port) {
    return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`]);
}
export function checkHostAndOrigin(req, config) {
    const host = req.headers.host?.toLowerCase();
    if (!host || !allowedHosts(config.port).has(host)) {
        return { ok: false, status: 421, message: "freevibe only answers on 127.0.0.1 / localhost." };
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !isAllowedOrigin(origin, config)) {
        return { ok: false, status: 403, message: `Origin ${origin} is not allowed. Add it to allowedOrigins in ~/.freevibe/config.json if you trust it.` };
    }
    return { ok: true };
}
export function isAllowedOrigin(origin, config) {
    const normalized = origin.toLowerCase().replace(/\/+$/, "");
    if (ownOrigins(config.port).has(normalized))
        return true;
    return config.allowedOrigins.some((item) => item.toLowerCase().replace(/\/+$/, "") === normalized);
}
export function isExtraOrigin(origin, config) {
    if (!origin)
        return false;
    return !ownOrigins(config.port).has(origin.toLowerCase()) && isAllowedOrigin(origin, config);
}
/** Reads the token from `Authorization: Bearer …` or `x-api-key` (some tools use the latter). */
export function presentedToken(req) {
    const auth = req.headers.authorization;
    if (auth) {
        const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
        if (match?.[1])
            return match[1].trim();
    }
    const apiKey = req.headers["x-api-key"];
    if (typeof apiKey === "string" && apiKey.trim().length > 0)
        return apiKey.trim();
    return undefined;
}
export function tokenMatches(presented, expected) {
    if (!presented)
        return false;
    const a = Buffer.from(presented);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}
