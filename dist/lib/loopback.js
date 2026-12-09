export function loopbackHost(url) {
    let parsed;
    try {
        parsed = typeof url === "string" ? new URL(url) : url;
    }
    catch {
        return undefined;
    }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password)
        return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost")
        return "127.0.0.1";
    if (host === "[::1]")
        return "::1";
    return undefined;
}
/** The URL with a `localhost` host replaced by 127.0.0.1 (text otherwise unchanged); other URLs as given. */
export function viaLoopbackIp(url) {
    let parsed;
    try {
        parsed = new URL(url);
    }
    catch {
        return url;
    }
    if (parsed.hostname.toLowerCase() !== "localhost" || loopbackHost(parsed) === undefined)
        return url;
    return url.replace(/^(https?:\/\/)localhost(?=[:/?#]|$)/iu, "$1127.0.0.1");
}
/** The TCP port a URL connects to (its explicit port, else 80 or 443). */
export function urlPort(url) {
    if (url.port)
        return Number(url.port);
    return url.protocol === "https:" ? 443 : 80;
}
