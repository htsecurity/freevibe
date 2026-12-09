/**
 * T-OWNER-1 (web spec SC-24, F9): who owns the listener on a loopback port. On macOS a non-root `lsof`
 * cannot see other users' sockets, so `netstat -anv` gives the pid and `ps` its uid; on Linux the uid is
 * a column of /proc/net/tcp*. Only `other` changes behaviour: such an endpoint is never treated as local
 * or private, so freevibe sends it nothing.
 */
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  createOwnerCheck, defaultOwnerDeps, listenerOwner, parseDarwinListeners, parseLinuxListeners, type OwnerDeps,
} from "../src/lib/loopback-owner.js";

const NETSTAT = await readFile(new URL("./fixtures/netstat-macos-27.txt", import.meta.url), "utf8");
const ME = 501;
/** launchd (root) listens here on the Mac these tests were written on (netstat -anv from a shell). */
const LAUNCHD_PORT = 8021;

function darwinDeps(netstat: string, uids: Readonly<Record<number, number>>, now: () => number = () => 0): OwnerDeps & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    platform: "darwin",
    uid: () => ME,
    now,
    readText: async () => undefined,
    connect: async () => "error",
    run: async (file, args) => {
      calls.push(`${file} ${args.join(" ")}`);
      if (file.endsWith("netstat")) return netstat;
      const pids = (args.at(-1) ?? "").split(",").map(Number);
      return pids.filter((pid) => uids[pid] !== undefined).map((pid) => `${pid} ${uids[pid]}`).join("\n");
    },
  };
}

describe("parseDarwinListeners (recorded on macOS 27)", () => {
  it("reads family, address, port and pid, even for process names with spaces", () => {
    const listeners = parseDarwinListeners(NETSTAT) ?? [];
    expect(listeners).toContainEqual({ family: "tcp4", address: "127.0.0.1", port: 6463, pid: 61_293 });
    expect(listeners).toContainEqual({ family: "tcp6", address: "::1", port: 5432, pid: 16_910 });
    expect(listeners).toContainEqual({ family: "tcp46", address: "*", port: 58_890, pid: 884 });
    expect(listeners).toContainEqual({ family: "tcp4", address: "127.0.0.1", port: 8021, pid: 1 });
    expect(listeners.some((listener) => listener.port === 50_829)).toBe(false);
  });

  it("gives up on an output format it does not know", () => {
    expect(parseDarwinListeners("Proto Recv-Q Send-Q Local Address Foreign Address (state) pid\ntcp4 0 0 127.0.0.1.1 *.* LISTEN 5\n")).toBeUndefined();
  });
});

describe("listenerOwner on macOS (fixture)", () => {
  it("me, other, none", async () => {
    const check = createOwnerCheck(darwinDeps(NETSTAT, { 61_293: ME, 16_910: ME, 884: ME, 1: 0 }));
    expect(await check("127.0.0.1", 6463)).toBe("me");
    expect(await check("::1", 5432)).toBe("me");
    expect(await check("127.0.0.1", 8021)).toBe("other");
    expect(await check("127.0.0.1", 11_434)).toBe("none");
    expect(await check("::1", 6463)).toBe("none");
  });

  it("a wildcard listener serves loopback when nothing binds the exact address", async () => {
    const check = createOwnerCheck(darwinDeps(NETSTAT, { 884: 502 }));
    expect(await check("127.0.0.1", 58_890)).toBe("other");
    expect(await check("::1", 58_890)).toBe("other");
    expect(await check("::1", 52_287)).toBe("other");
  });

  it("an exact bind wins over a wildcard on the same port", async () => {
    const lines = `${NETSTAT.trimEnd()}\ntcp46      0      0  *.6463                 *.*                    LISTEN                 0            0  131072  131072            evil:777    00100 00000006 0000000000000001 00000000 00000800      1      0 000000\n`;
    const check = createOwnerCheck(darwinDeps(lines, { 61_293: ME, 777: 502 }));
    expect(await check("127.0.0.1", 6463)).toBe("me");
    expect(await check("::1", 6463)).toBe("other");
  });

  it("unknown when a pid's owner cannot be read, or when neither netstat nor lsof runs", async () => {
    expect(await createOwnerCheck(darwinDeps(NETSTAT, {}))("127.0.0.1", 6463)).toBe("unknown");
    const failing: OwnerDeps = { ...darwinDeps(NETSTAT, {}), run: async () => undefined };
    expect(await createOwnerCheck(failing)("127.0.0.1", 6463)).toBe("unknown");
  });

  it("without netstat's Internet section, own listeners come from lsof and anything else that answers is other", async () => {
    const noInternet = "Active LOCAL (UNIX) domain sockets\nAddress Type Recv-Q Send-Q Inode Conn Refs Nextref Addr\n";
    const lsof: Readonly<Record<number, string>> = { 4111: "p1551\nf107\nn127.0.0.1:4111\nf108\nn[::1]:4111\n", 7000: "p1040\nf9\nn*:7000\n" };
    const open = new Set([4111, 7000, 8021]);
    const deps: OwnerDeps = {
      ...darwinDeps(noInternet, {}),
      run: async (file, args) => (file.endsWith("netstat") ? noInternet : lsof[Number(/TCP:(\d+)/u.exec(args.join(" "))?.[1])] ?? ""),
      connect: async (_host, port) => (open.has(port) ? "open" : port === 9 ? "error" : "refused"),
    };
    const check = createOwnerCheck(deps);
    expect(await check("127.0.0.1", 4111)).toBe("me");
    expect(await check("::1", 4111)).toBe("me");
    expect(await check("127.0.0.1", 7000)).toBe("me");
    expect(await check("127.0.0.1", 8021)).toBe("other");
    expect(await check("127.0.0.1", 11_434)).toBe("none");
    expect(await check("127.0.0.1", 9)).toBe("unknown");
  });

  it("caches an answer for 30 s per address and port", async () => {
    let now = 0;
    const deps = darwinDeps(NETSTAT, { 61_293: ME }, () => now);
    const check = createOwnerCheck(deps);
    await check("127.0.0.1", 6463);
    await check("127.0.0.1", 6463);
    expect(deps.calls.filter((call) => call.includes("netstat"))).toHaveLength(1);
    now = 30_001;
    await check("127.0.0.1", 6463);
    expect(deps.calls.filter((call) => call.includes("netstat"))).toHaveLength(2);
  });
});

describe("listenerOwner on Linux (/proc/net)", () => {
  const TCP = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 0100007F:2CAA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 1 1 0 100 0 0 10 0",
    "   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2 1 0 100 0 0 10 0",
    "   2: 0100007F:1F91 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1001        0 3 1 0 100 0 0 10 0",
  ].join("\n");
  const TCP6 = [
    "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 00000000000000000000000001000000:1F92 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4 1 0 100 0 0 10 0",
  ].join("\n");

  it("parses LISTEN rows with their uid", () => {
    expect(parseLinuxListeners(TCP, "tcp4", "LE")).toEqual([
      { family: "tcp4", address: "127.0.0.1", port: 11_434, uid: 1001 },
      { family: "tcp4", address: "*", port: 8080, uid: 1000 },
    ]);
    expect(parseLinuxListeners(TCP6, "tcp6", "LE")).toEqual([{ family: "tcp6", address: "::1", port: 8082, uid: 1000 }]);
  });

  it("me, other, none from the uid column", async () => {
    const deps: OwnerDeps = {
      platform: "linux",
      uid: () => 1000,
      now: () => 0,
      run: async () => undefined,
      connect: async () => "error",
      readText: async (file) => (file.endsWith("tcp6") ? TCP6 : TCP),
    };
    const check = createOwnerCheck(deps);
    expect(await check("127.0.0.1", 11_434)).toBe("other");
    expect(await check("127.0.0.1", 8080)).toBe("me");
    expect(await check("::1", 8082)).toBe("me");
    expect(await check("127.0.0.1", 8081)).toBe("none");
  });
});

describe("other platforms", () => {
  it("answer unknown", async () => {
    const deps: OwnerDeps = { platform: "win32", uid: () => undefined, now: () => 0, run: async () => undefined, readText: async () => undefined, connect: async () => "open" };
    expect(await createOwnerCheck(deps)("127.0.0.1", 11_434)).toBe("unknown");
  });
});

describe.runIf(process.platform === "darwin")("listenerOwner live on this Mac (T-OWNER-1)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  it("an own listener is me, a free port is none", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    expect(await listenerOwner("127.0.0.1", port)).toBe("me");
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    const fresh = createOwnerCheck();
    expect(await fresh("127.0.0.1", port)).toBe("none");
  });

  it("launchd's listener (root, 127.0.0.1:8021 on the Mac this was written on), when present, is other", async (context) => {
    const deps = defaultOwnerDeps();
    const netstat = await deps.run("/usr/sbin/netstat", ["-anv", "-p", "tcp"]);
    const listed = parseDarwinListeners(netstat ?? "")?.find((listener) => listener.pid === 1 && listener.address === "127.0.0.1")?.port;
    const port = listed ?? LAUNCHD_PORT;
    if ((await deps.connect("127.0.0.1", port)) !== "open") context.skip();
    expect(await createOwnerCheck()("127.0.0.1", port)).toBe("other");
  });
});
