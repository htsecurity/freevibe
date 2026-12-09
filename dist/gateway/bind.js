/** The port is taken on one loopback address; `serve` names it. */
export class LoopbackTakenError extends Error {
    code = "EADDRINUSE";
    address;
    port;
    constructor(address, port) {
        super(`Port ${port} is already in use on ${address === "::1" ? "[::1]" : address}.`);
        this.name = "LoopbackTakenError";
        this.address = address;
        this.port = port;
    }
}
/** The family cannot be bound on this system (no IPv6 loopback): skip it. */
const UNAVAILABLE = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);
const codeOf = (error) => (error && typeof error === "object" && "code" in error ? error.code : undefined);
function listenOn(server, host, port) {
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
            server.off("error", reject);
            resolve(server.address().port);
        });
    });
}
export function closeServer(server) {
    return new Promise((resolve) => {
        if (!server.listening) {
            resolve();
            return;
        }
        server.close(() => resolve());
        server.closeAllConnections();
    });
}
const otherFamily = (host) => (host === "::1" ? "127.0.0.1" : "::1");
/**
 * Binds `primary` on `host:port`, then (with `both`) `makeSecondary()` on the other loopback family and
 * the same port. Returns every listening server. A taken address throws LoopbackTakenError, after
 * closing whatever was already bound.
 */
export async function bindLoopbacks(primary, makeSecondary, host, port, both) {
    let bound;
    try {
        bound = await listenOn(primary, host, port);
    }
    catch (error) {
        if (codeOf(error) === "EADDRINUSE")
            throw new LoopbackTakenError(host, port);
        throw error;
    }
    if (!both)
        return [primary];
    const secondary = makeSecondary();
    const other = otherFamily(host);
    try {
        await listenOn(secondary, other, bound);
        return [primary, secondary];
    }
    catch (error) {
        if (UNAVAILABLE.has(String(codeOf(error))))
            return [primary];
        await closeServer(primary);
        if (codeOf(error) === "EADDRINUSE")
            throw new LoopbackTakenError(other, bound);
        throw error;
    }
}
