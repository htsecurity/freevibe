/**
 * SC-24 / F9: who owns the listener on a loopback address and port. Another user of this computer can
 * bind 127.0.0.1:11434 (or a custom provider's port) before the user's own server starts; such an
 * endpoint must never count as local or private.
 *
 * - macOS: `netstat -anv -p tcp` lists every user's listeners with the owning pid (a non-root `lsof` lists
 *   only the user's own); `ps -o pid=,uid=` gives each pid's uid. Only the output format with a
 *   `process:pid` column (recorded on macOS 27) is understood. A netstat started by Node can come back
 *   without its Internet section (seen on macOS 27: the same command from a shell lists it); then the
 *   user's own listeners come from `lsof` and anything else that accepts a connection is `other`.
 * - Linux: the uid column of the LISTEN rows in /proc/net/tcp and /proc/net/tcp6.
 * - Elsewhere (Windows): `unknown`.
 *
 * An exact bind on the address wins over a wildcard one (the kernel delivers to the most specific
 * socket); with several candidates, any other owner makes the answer `other`. Answers are cached 30 s.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { endianness } from "node:os";
import type { LoopbackIp } from "./loopback.js";

export type ListenerOwner = "me" | "other" | "none" | "unknown";
export type OwnerCheck = (host: LoopbackIp, port: number) => Promise<ListenerOwner>;
type Family = "tcp4" | "tcp6" | "tcp46";

export interface DarwinListener {
  readonly family: Family;
  /** "127.0.0.1", "::1", "*" or another address. */
  readonly address: string;
  readonly port: number;
  readonly pid: number;
}

export interface LinuxListener {
  readonly family: "tcp4" | "tcp6";
  readonly address: string;
  readonly port: number;
  readonly uid: number;
}

export interface OwnerDeps {
  readonly platform: NodeJS.Platform;
  readonly uid: () => number | undefined;
  readonly now: () => number;
  /** Runs a program; its stdout, or undefined when it fails. */
  readonly run: (file: string, args: readonly string[]) => Promise<string | undefined>;
  readonly readText: (file: string) => Promise<string | undefined>;
  /** Whether something accepts a TCP connection on host:port right now. */
  readonly connect: (host: LoopbackIp, port: number) => Promise<"open" | "refused" | "error">;
}

export const OWNER_CACHE_MS = 30_000;
const RUN_TIMEOUT_MS = 3_000;
const RUN_MAX_BYTES = 16 * 1024 * 1024;
const SAFE_ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" };

/* ───────────────────────── macOS ───────────────────────── */

const DARWIN_ROW = /^(tcp4|tcp6|tcp46)\s+\d+\s+\d+\s+(\S+)\s+\S+\s+LISTEN\s+\d+\s+\d+\s+\d+\s+\d+\s+.*:(\d+)\s+[0-9a-f]{5}\s/u;

/** `127.0.0.1.8021` → ["127.0.0.1", 8021]; `*.58890` → ["*", 58890]. */
function splitAddress(local: string): readonly [string, number] | undefined {
  const dot = local.lastIndexOf(".");
  const port = Number(local.slice(dot + 1));
  return dot > 0 && Number.isInteger(port) ? [local.slice(0, dot), port] : undefined;
}

/** LISTEN rows of `netstat -anv -p tcp`; undefined when the header is not the known format. */
export function parseDarwinListeners(text: string): readonly DarwinListener[] | undefined {
  const lines = text.split("\n");
  const header = lines.find((line) => line.startsWith("Proto"));
  if (!header?.includes("process:pid")) return undefined;
  return lines.flatMap((line) => {
    const match = DARWIN_ROW.exec(line);
    const local = match?.[2] === undefined ? undefined : splitAddress(match[2]);
    if (!match || !local) return [];
    return [{ family: match[1] as Family, address: local[0], port: local[1], pid: Number(match[3]) }];
  });
}

/* ───────────────────────── Linux ───────────────────────── */

const LISTEN_STATE = "0A";

function ipv4FromHex(hex: string, order: "LE" | "BE"): string {
  const bytes = [0, 2, 4, 6].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return (order === "LE" ? bytes.reverse() : bytes).join(".");
}

function linuxAddress(hex: string, family: "tcp4" | "tcp6", order: "LE" | "BE"): string {
  if (/^0+$/u.test(hex)) return "*";
  if (family === "tcp4") return ipv4FromHex(hex, order);
  if (hex === (order === "LE" ? "00000000000000000000000001000000" : "00000000000000000000000000000001")) return "::1";
  const mapped = order === "LE" ? "0000000000000000FFFF0000" : "00000000000000000000FFFF";
  return hex.toUpperCase().startsWith(mapped) ? ipv4FromHex(hex.slice(24), order) : hex;
}

/** LISTEN rows of /proc/net/tcp or /proc/net/tcp6 with their uid. */
export function parseLinuxListeners(text: string, family: "tcp4" | "tcp6", order: "LE" | "BE"): readonly LinuxListener[] {
  return text.split("\n").slice(1).flatMap((line) => {
    const fields = line.trim().split(/\s+/u);
    const [local, state, uid] = [fields[1], fields[3], fields[7]];
    if (!local || state !== LISTEN_STATE || uid === undefined) return [];
    const [hex = "", portHex = ""] = local.split(":");
    const port = Number.parseInt(portHex, 16);
    return Number.isInteger(port) ? [{ family, address: linuxAddress(hex, family, order), port, uid: Number(uid) }] : [];
  });
}

/* ───────────────────────── Matching ───────────────────────── */

interface Candidate {
  readonly family: Family;
  readonly address: string;
  readonly port: number;
}

/** The listeners that would take a connection to host:port: the exact binds, else the wildcards. */
function serving<T extends Candidate>(listeners: readonly T[], host: LoopbackIp, port: number): readonly T[] {
  const onPort = listeners.filter((listener) => listener.port === port);
  const exact = onPort.filter((listener) => listener.address === host);
  if (exact.length > 0) return exact;
  const families: readonly Family[] = host === "::1" ? ["tcp6", "tcp46"] : ["tcp4", "tcp46"];
  return onPort.filter((listener) => listener.address === "*" && families.includes(listener.family));
}

function verdict(owners: readonly (number | undefined)[], me: number | undefined): ListenerOwner {
  if (owners.length === 0) return "none";
  if (me === undefined) return "unknown";
  if (owners.some((uid) => uid !== undefined && uid !== me)) return "other";
  return owners.every((uid) => uid === me) ? "me" : "unknown";
}

/** The addresses this user's own processes listen on for `port` (`lsof -Fn`), or undefined when lsof fails. */
export function parseLsofNames(text: string): readonly string[] {
  return text.split("\n").flatMap((line) => {
    if (!line.startsWith("n")) return [];
    const name = line.slice(1);
    const colon = name.lastIndexOf(":");
    const address = name.slice(0, colon);
    return [address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address];
  });
}

/**
 * Without netstat's view: the user's own listener on the exact address (or, failing that, a wildcard one)
 * is `me`; with none, anything that accepts a connection belongs to someone else (`other`).
 * Residual: an own wildcard listener hides another user's exact bind (`me`).
 */
async function darwinOwnerFromLsof(deps: OwnerDeps, host: LoopbackIp, port: number): Promise<ListenerOwner> {
  const lsof = await deps.run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"]);
  if (lsof === undefined) return "unknown";
  const own = parseLsofNames(lsof);
  if (own.includes(host) || own.includes("*")) return "me";
  const reached = await deps.connect(host, port);
  return reached === "open" ? "other" : reached === "refused" ? "none" : "unknown";
}

async function darwinOwner(deps: OwnerDeps, host: LoopbackIp, port: number): Promise<ListenerOwner> {
  const netstat = await deps.run("/usr/sbin/netstat", ["-anv", "-p", "tcp"]);
  const listeners = netstat === undefined ? undefined : parseDarwinListeners(netstat);
  if (!listeners) return darwinOwnerFromLsof(deps, host, port);
  const pids = [...new Set(serving(listeners, host, port).map((listener) => listener.pid))];
  if (pids.length === 0) return "none";
  const ps = await deps.run("/bin/ps", ["-o", "pid=,uid=", "-p", pids.join(",")]);
  if (ps === undefined) return "unknown";
  const uidOf = new Map(ps.split("\n").flatMap((line) => {
    const [pid, uid] = line.trim().split(/\s+/u).map(Number);
    return pid !== undefined && uid !== undefined && Number.isInteger(pid) && Number.isInteger(uid) ? [[pid, uid] as const] : [];
  }));
  return verdict(pids.map((pid) => uidOf.get(pid)), deps.uid());
}

async function linuxOwner(deps: OwnerDeps, host: LoopbackIp, port: number): Promise<ListenerOwner> {
  const order = endianness();
  const [v4, v6] = await Promise.all([deps.readText("/proc/net/tcp"), deps.readText("/proc/net/tcp6")]);
  if (v4 === undefined && v6 === undefined) return "unknown";
  const rows = [...parseLinuxListeners(v4 ?? "", "tcp4", order), ...parseLinuxListeners(v6 ?? "", "tcp6", order)];
  // A v6 wildcard that is not v6-only also takes IPv4: treat it like macOS's tcp46.
  const listeners = rows.map((row) => (row.family === "tcp6" && row.address === "*" ? { ...row, family: "tcp46" as const } : row));
  return verdict(serving(listeners, host, port).map((listener) => listener.uid), deps.uid());
}

/* ───────────────────────── Public API ───────────────────────── */

const CONNECT_TIMEOUT_MS = 1_000;

function probeConnect(host: LoopbackIp, port: number): Promise<"open" | "refused" | "error"> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const finish = (result: "open" | "refused" | "error"): void => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => finish("error"));
    socket.once("connect", () => finish("open"));
    socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code === "ECONNREFUSED" ? "refused" : "error"));
  });
}

export function defaultOwnerDeps(): OwnerDeps {
  return {
    platform: process.platform,
    uid: () => process.getuid?.(),
    now: Date.now,
    run: (file, args) => new Promise((resolve) => {
      execFile(file, [...args], { timeout: RUN_TIMEOUT_MS, maxBuffer: RUN_MAX_BYTES, env: SAFE_ENV }, (error, stdout) => {
        // A non-zero exit still reports (lsof exits 1 when it finds nothing); a failed start or a timeout does not.
        const exited = error === null || (typeof error.code === "number" && error.killed !== true);
        resolve(exited ? stdout : undefined);
      });
    }),
    readText: (file) => readFile(file, "utf8").catch(() => undefined),
    connect: probeConnect,
  };
}

/** An owner check with its own 30 s cache (per address and port). */
export function createOwnerCheck(deps: OwnerDeps = defaultOwnerDeps()): OwnerCheck {
  let cache: ReadonlyMap<string, { readonly at: number; readonly owner: ListenerOwner }> = new Map();
  return async (host, port) => {
    const key = `${host}|${port}`;
    const hit = cache.get(key);
    if (hit && deps.now() - hit.at <= OWNER_CACHE_MS) return hit.owner;
    const owner = deps.platform === "darwin" ? await darwinOwner(deps, host, port)
      : deps.platform === "linux" ? await linuxOwner(deps, host, port)
        : "unknown";
    cache = new Map([...cache, [key, { at: deps.now(), owner }]]);
    return owner;
  };
}

/** The process-wide check (cached 30 s per address and port). */
export const listenerOwner: OwnerCheck = createOwnerCheck();
