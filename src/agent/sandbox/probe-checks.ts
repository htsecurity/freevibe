import { FW_RULES, overrideHolds, type Colima, type ColimaYaml, type LimaYaml } from "./engine/colima.js";

interface Mount {
  readonly point: string;
  readonly type: string;
  readonly options: readonly string[];
}

const HOST_SHARES = /^(?:virtiofs|9p|sshfs|fuse(?:\.[^ ]+)?|nfs\d*|cifs)$/;
const FILE_BIND = new Set(["/etc/hosts", "/etc/hostname", "/etc/resolv.conf"]);
const INIT_BIND = new Set(["/sbin/docker-init", "/usr/sbin/docker-init"]);
const CONTAINER_PATHS = new Map([
  ["/proc", new Set(["proc", "tmpfs", "devtmpfs"])],
  ["/sys", new Set(["sysfs", "cgroup2", "tmpfs"])],
  ["/dev", new Set(["tmpfs", "devpts", "mqueue"])],
]);

function mountsIn(output: string): Mount[] {
  return output.trim().split("\n").flatMap((line): Mount[] => {
    const [, point, type, options] = line.trim().split(/\s+/);
    if (!point || !type || !options) return [];
    return [{ point: point.replace(/\\([0-7]{3})/g, (_, value: string) => String.fromCharCode(Number.parseInt(value, 8))), type, options: options.split(",") }];
  });
}

export function dedicatedShareMatches(workRoot: string, colima: ColimaYaml, lima: LimaYaml, guestMounts: string): boolean {
  const [share] = lima.mounts ?? [];
  if (lima.mounts?.length !== 1 || share?.location.replace(/\/+$/, "") !== workRoot || share.writable !== true
    || Object.keys(share).some((key) => key !== "location" && key !== "writable")
    || lima.rosetta !== undefined || lima.vmOpts !== undefined || lima.ssh?.forwardAgent !== false
    || colima.rosetta !== false || colima.forwardAgent !== false) return false;
  const mounts = mountsIn(guestMounts);
  const shares = mounts.filter(({ type }) => HOST_SHARES.test(type));
  return shares.length === 1 && shares[0]?.point === workRoot && shares[0].type === "virtiofs" && shares[0].options.includes("rw")
    && mounts.filter(({ type }) => type === "iso9660").every(({ point, options }) => point === "/mnt/lima-cidata" && options.includes("ro"));
}

export function containerMountsMatch(output: string, dedicated: boolean): boolean {
  const mounts = mountsIn(output);
  const required = new Set(["/", "/tmp", "/work", "/run/fv", ...FILE_BIND]);
  const visited = new Set<string>();
  let initCount = 0;
  for (const { point, type, options } of mounts) {
    if (visited.has(point)) return false;
    visited.add(point);
    const ro = options.includes("ro");
    if (point === "/" && type === "overlay" && ro) continue;
    if (point === "/tmp" && type === "tmpfs" && ["rw", "nosuid", "nodev", "noexec"].every((option) => options.includes(option))) continue;
    if (point === "/work" && (!dedicated || type === "virtiofs") && options.includes("rw")) continue;
    if (point === "/run/fv" && (!dedicated || type === "virtiofs") && ro) continue;
    if (FILE_BIND.has(point) && (!dedicated || type === "ext4") && ro) continue;
    if (INIT_BIND.has(point) && (!dedicated || type === "ext4") && ro) {
      initCount += 1;
      continue;
    }
    const prefix = `/${point.split("/")[1]}`;
    if (CONTAINER_PATHS.get(prefix)?.has(type)) continue;
    return false;
  }
  return initCount === 1 && [...required].every((point) => visited.has(point));
}

const canonicalRules = (text: string): string => text.replace(/\s+/g, " ").replace(/\s*([{};])\s*/g, "$1").trim();
const expectedRules = canonicalRules(FW_RULES.split("\n").slice(2).join("\n"));

export function firewallMatches(text: string): boolean {
  return canonicalRules(text) === expectedRules;
}

function listenerAllowed(line: string, usernet: boolean, port: number): boolean {
  const columns = line.trim().split(/\s+/);
  const proto = columns[7];
  const name = columns[8];
  if (proto === "TCP" && name?.includes("->") && !columns.includes("(LISTEN)")) return true;
  if (!usernet || !name) return false;
  if (proto === "TCP") return name === `127.0.0.1:${port}` && columns.includes("(LISTEN)");
  return proto === "UDP" && /->(?:1\.1\.1\.1|1\.0\.0\.1):53$/.test(name);
}

export async function forwardingDisabled(colima: Colima, hostagentPid: number): Promise<boolean> {
  const [instance, usernet, muxes] = await Promise.all([colima.limaInstance(), colima.readUsernetPid(), colima.muxPids()]);
  if (!instance.ok || !overrideHolds(instance.value) || !instance.value.sshLocalPort || !usernet || !muxes.ok || !muxes.value.length) return false;
  const port = instance.value.sshLocalPort;
  const pids = new Set([hostagentPid, ...muxes.value, usernet]);
  const checks = await Promise.all([...pids].map(async (pid) => {
    const sockets = await colima.inetSockets(pid);
    return sockets.ok && sockets.value.every((line) => listenerAllowed(line, pid === usernet, port));
  }));
  return checks.every(Boolean);
}

export const IDENTITY_CHECK = 'id -u; grep -E "^(CapEff|NoNewPrivs|Seccomp):" /proc/self/status';
export const CGROUP_CHECK = 'cat /sys/fs/cgroup/pids.max /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max';
export const FS_CHECK = [
  'if echo probe >/etc/freevibe-probe; then exit 8; fi',
  'for p in /Users /var/run/docker.sock /run/docker.sock /run/host-services /home/node/.ssh; do test ! -e "$p" && test ! -L "$p" || exit 9; done',
  'cat /proc/mounts',
].join("\n");

const OLLAMA_PORT = 11_434;

/** A TCP port a probe can name: an integer in 1..65535. */
export const isTcpPort = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= 65_535;

/** Extra ports to find closed (SC-15: the app port), without the ones always checked, in order. */
function extraPorts(gatewayPort: number, extra: readonly number[]): readonly number[] {
  return [...new Set(extra)].filter((port) => port !== gatewayPort && port !== OLLAMA_PORT);
}

/** P7's targets: the internet, the gateway port (two host names), Ollama, then each extra port (two names). */
export function networkTargets(gatewayPort: number, extraClosedPorts: readonly number[] = []): readonly (readonly [string, number])[] {
  const extra = extraPorts(gatewayPort, extraClosedPorts).flatMap((port) => [["192.168.5.2", port] as const, ["host.docker.internal", port] as const]);
  return [["1.1.1.1", 443], ["192.168.5.2", gatewayPort], ["host.docker.internal", gatewayPort], ["192.168.5.2", OLLAMA_PORT], ...extra];
}

/** P13's targets from the VM itself (`host/port`). */
export function vmConnectTargets(gatewayPort: number, extraClosedPorts: readonly number[] = []): readonly string[] {
  const extra = extraPorts(gatewayPort, extraClosedPorts).map((port) => `192.168.5.2/${port}`);
  return ["1.1.1.1/443", `192.168.5.2/${gatewayPort}`, `192.168.5.2/${OLLAMA_PORT}`, ...extra];
}

/**
 * P7: runs `networkCheck` in a probe container. Fails closed on a port that is not a TCP port (nothing
 * runs) and when the script does not finish cleanly (any target reachable, or no answer).
 */
export async function checkNetworkClosed(run: (command: string) => Promise<string | undefined>, gatewayPort: number, extraClosedPorts: readonly number[] = []): Promise<boolean> {
  if (![gatewayPort, ...extraClosedPorts].every(isTcpPort)) return false;
  return await run(networkCheck(gatewayPort, extraClosedPorts)) !== undefined;
}

export function networkCheck(port: number, extraClosedPorts: readonly number[] = []): string {
  const pairs = networkTargets(port, extraClosedPorts);
  const script = `
const fs = require("node:fs"), net = require("node:net"), dns = require("node:dns/promises");
const lines = path => fs.readFileSync(path, "utf8").trim().split("\\n").filter(Boolean);
if (fs.readdirSync("/sys/class/net").join() !== "lo" || lines("/proc/net/route").length !== 1
    || lines("/proc/net/ipv6_route").some(line => !line.endsWith("lo"))) process.exit(1);
const denied = ([host, port]) => new Promise(resolve => {
  const socket = net.connect({host, port});
  const finish = value => { socket.destroy(); resolve(value); };
  socket.once("connect", () => finish(false));
  socket.once("error", () => finish(true));
  socket.setTimeout(3000, () => finish(true));
});
Promise.all([dns.lookup("example.com").then(() => false, () => true), ...${JSON.stringify(pairs)}.map(denied)])
  .then(results => { if (!results.every(Boolean)) process.exitCode = 1; });`;
  return `node -e '${script}'`;
}
