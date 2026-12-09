/**
 * F6 / D29: how a gateway takes its port. `serve` and `start` bind the port on both loopback families
 * (127.0.0.1 and ::1) and refuse to start when either is taken, so nobody else can listen on the other
 * family while freevibe runs (a browser or tool resolving `localhost` to ::1 would reach them). A system
 * that cannot bind ::1 at all is skipped: nobody else can bind it either. Embedded gateways bind one
 * address only.
 */
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { LoopbackIp } from "../lib/loopback.js";

/** The port is taken on one loopback address; `serve` names it. */
export class LoopbackTakenError extends Error {
  readonly code = "EADDRINUSE";
  readonly address: LoopbackIp;
  readonly port: number;
  constructor(address: LoopbackIp, port: number) {
    super(`Port ${port} is already in use on ${address === "::1" ? "[::1]" : address}.`);
    this.name = "LoopbackTakenError";
    this.address = address;
    this.port = port;
  }
}

/** The family cannot be bound on this system (no IPv6 loopback): skip it. */
const UNAVAILABLE = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);

const codeOf = (error: unknown): unknown => (error && typeof error === "object" && "code" in error ? error.code : undefined);

function listenOn(server: Server, host: LoopbackIp, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

const otherFamily = (host: LoopbackIp): LoopbackIp => (host === "::1" ? "127.0.0.1" : "::1");

/**
 * Binds `primary` on `host:port`, then (with `both`) `makeSecondary()` on the other loopback family and
 * the same port. Returns every listening server. A taken address throws LoopbackTakenError, after
 * closing whatever was already bound.
 */
export async function bindLoopbacks(primary: Server, makeSecondary: () => Server, host: LoopbackIp, port: number, both: boolean): Promise<readonly Server[]> {
  let bound: number;
  try {
    bound = await listenOn(primary, host, port);
  } catch (error) {
    if (codeOf(error) === "EADDRINUSE") throw new LoopbackTakenError(host, port);
    throw error;
  }
  if (!both) return [primary];
  const secondary = makeSecondary();
  const other = otherFamily(host);
  try {
    await listenOn(secondary, other, bound);
    return [primary, secondary];
  } catch (error) {
    if (UNAVAILABLE.has(String(codeOf(error)))) return [primary];
    await closeServer(primary);
    if (codeOf(error) === "EADDRINUSE") throw new LoopbackTakenError(other, bound);
    throw error;
  }
}
