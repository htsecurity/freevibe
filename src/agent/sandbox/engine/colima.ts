/**
 * src/agent/sandbox/engine/colima.ts — freevibe's dedicated Colima VM (spec §15.6 "The dedicated VM",
 * S17 rounds 2–3, A15.1).
 *
 * - **Own Colima home.** Every colima and limactl call runs through host-spawn.ts, which sets
 *   `COLIMA_HOME=~/.freevibe/colima` (`LIMA_HOME=<it>/_lima` for limactl) and refuses when that folder
 *   is missing or a symlink. `ensureColimaHome` creates it (0700, never through a symlink) before the
 *   first start. The user's `~/.colima` is never read or written.
 * - **Config written before every start.** `colima.yaml` (sshConfig, forwardAgent and rosetta off, no
 *   port forwarder, fixed DNS, the firewall `provision` entries) and Lima's `override.yaml` (no guest
 *   port forwards, host resolver off). Colima rewrites `colima.yaml` itself, so it is never hashed;
 *   P2 and P14 read the result instead.
 * - **Firewall.** `fw.nft` (full) and `fw-pull.nft` (C8 pull window) are written by the provision
 *   script; `setFirewall` swaps them with one `nft -f`.
 * - **P2 reads.** `lima.yaml` and `colima.yaml` through lstat, an O_NOFOLLOW open and zod.
 * - **VM identity.** Host agent pid (`ha.pid`), its start time (`ps -o lstart=`) and the kernel boot id.
 *   Pids come from files only as integers above 1: pid 0 would signal freevibe's own process group.
 * - **Status** from `colima list` (freevibe's home lists only freevibe's profile).
 * - **Recovery** after a host-agent death: kill freevibe's orphaned ssh mux, then `stop --force`. A
 *   failed `ps` is reported, so the caller knows the mux kill was skipped.
 */
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { z } from "zod";
import type { VmIdentity } from "../types.js";
import type { HostSpawner, SpawnKind } from "../host-spawn.js";
import { outcomeToResult, type DockerResult } from "./docker-cli.js";

export const COLIMA_PROFILE = "freevibe";
/** The fixed resolvers of the C8 pull window (`network.dns`, §15.6). */
export const VM_RESOLVERS = Object.freeze(["1.1.1.1", "1.0.0.1"] as const);

/** Full rules: only loopback and replies to connections opened from outside leave the VM (§15.6). */
export const FW_RULES = `table inet freevibe
delete table inet freevibe
table inet freevibe {
  chain output {
    type filter hook output priority filter - 10; policy drop;
    oifname "lo" accept
    ct direction reply ct state established,related accept
  }
  chain forward {
    type filter hook forward priority filter - 10; policy drop;
  }
}
`;

/**
 * Online rules ("persistent sandbox, internet on"): the pull rules plus the forward accepts a
 * container needs. Docker containers leave through the FORWARD chain, which the full and pull
 * tables drop outright, so package installs hung with no error until this chain accepted them.
 * Only DNS to the fixed resolvers and public IPv4 TCP 443 leave; private ranges stay dropped.
 */
export const FW_ONLINE_RULES = `table inet freevibe
delete table inet freevibe
table inet freevibe {
  set resolvers4 {
    type ipv4_addr
    elements = { ${VM_RESOLVERS.join(", ")} }
  }
  set nonpublic4 {
    type ipv4_addr
    flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 }
  }
  chain output {
    type filter hook output priority filter - 10; policy drop;
    oifname "lo" accept
    ct direction reply ct state established,related accept
    ip daddr @nonpublic4 drop
    ip daddr @resolvers4 meta l4proto { tcp, udp } th dport 53 accept
    meta nfproto ipv4 tcp dport 443 accept
  }
  chain forward {
    type filter hook forward priority filter - 10; policy drop;
    ct state established,related accept
    ip daddr @nonpublic4 drop
    ip daddr @resolvers4 meta l4proto { tcp, udp } th dport 53 accept
    meta nfproto ipv4 tcp dport 443 accept
  }
}
`;

/** Pull rules (C8 only): the full rules plus DNS to the fixed resolvers and public IPv4 TCP 443. */
export const FW_PULL_RULES = `table inet freevibe
delete table inet freevibe
table inet freevibe {
  set resolvers4 {
    type ipv4_addr
    elements = { ${VM_RESOLVERS.join(", ")} }
  }
  set nonpublic4 {
    type ipv4_addr
    flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 }
  }
  chain output {
    type filter hook output priority filter - 10; policy drop;
    oifname "lo" accept
    ct direction reply ct state established,related accept
    ip daddr @nonpublic4 drop
    ip daddr @resolvers4 meta l4proto { tcp, udp } th dport 53 accept
    meta nfproto ipv4 tcp dport 443 accept
  }
  chain forward {
    type filter hook forward priority filter - 10; policy drop;
  }
}
`;

/** Lima's per-home override: no guest port reaches the Mac, and Lima's host resolver is off (P14). */
export const OVERRIDE_YAML = `# Written by freevibe. Do not edit: freevibe rewrites it before every start.
portForwards:
  - guestIP: 127.0.0.1
    guestPortRange: [1, 65535]
    proto: any
    ignore: true
  - guestIP: 0.0.0.0
    guestIPMustBeZero: false
    guestPortRange: [1, 65535]
    proto: any
    ignore: true
hostResolver:
  enabled: false
`;

const FW_SERVICE = `[Unit]
Description=freevibe VM firewall, applied before any network comes up
DefaultDependencies=no
After=local-fs.target
Before=network-pre.target
Wants=network-pre.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/freevibe/fw.nft
ExecStart=/bin/echo freevibe-fw: applied by freevibe-fw.service
[Install]
WantedBy=sysinit.target
`;

/** The provision script, registered with modes boot, dependency and system (§15.6 "VM firewall"). */
export const PROVISION_SCRIPT = `#!/bin/sh
set -eu
if ! command -v nft >/dev/null 2>&1; then
  echo "freevibe-fw: nft is not installed; VM egress is NOT filtered" >&2
  exit 1
fi
mkdir -p /etc/freevibe
cat >/etc/freevibe/fw.nft <<'EOF'
${FW_RULES}EOF
cat >/etc/freevibe/fw-pull.nft <<'EOF'
${FW_PULL_RULES}EOF
cat >/etc/freevibe/fw-online.nft <<'EOF'
${FW_ONLINE_RULES}EOF
nft -f /etc/freevibe/fw.nft
cat >/etc/systemd/system/freevibe-fw.service <<'EOF'
${FW_SERVICE}EOF
systemctl enable freevibe-fw.service >/dev/null 2>&1 || echo "freevibe-fw: could not enable freevibe-fw.service" >&2
echo "freevibe-fw: applied"
`;

export interface ColimaPaths {
  readonly home: string;
  readonly configDir: string;
  readonly colimaYaml: string;
  readonly socket: string;
  readonly limaHome: string;
  readonly limaDir: string;
  readonly haPid: string;
  readonly limaYaml: string;
  readonly override: string;
  readonly sshSock: string;
  /** freevibe's usernet daemon (P14 b): `_lima/_networks/user-v2/usernet_user-v2.pid`. */
  readonly usernetPid: string;
}

/** Every path follows from freevibe's own Colima home (§15.5 layout, §15.6). */
export function colimaPaths(colimaHome: string): ColimaPaths {
  const limaHome = path.join(colimaHome, "_lima");
  const limaDir = path.join(limaHome, `colima-${COLIMA_PROFILE}`);
  const configDir = path.join(colimaHome, COLIMA_PROFILE);
  return Object.freeze({
    home: colimaHome,
    configDir,
    colimaYaml: path.join(configDir, "colima.yaml"),
    socket: path.join(configDir, "docker.sock"),
    limaHome,
    limaDir,
    haPid: path.join(limaDir, "ha.pid"),
    limaYaml: path.join(limaDir, "lima.yaml"),
    override: path.join(limaHome, "_config", "override.yaml"),
    sshSock: path.join(limaDir, "ssh.sock"),
    usernetPid: path.join(limaHome, "_networks", "user-v2", "usernet_user-v2.pid"),
  });
}

/* ───────────────────────── Config files ───────────────────────── */

export interface VmConfigInput {
  /** freevibeWorkRoot(): the VM's only mount. */
  readonly workRoot: string;
  /** A cached Colima disk image, passed with -i to avoid a download. */
  readonly diskImage?: string;
}

/**
 * colima.yaml as freevibe writes it: key for key the file S17 rounds 2–3 proved (`s17-colima.sh
 * write-config`, checked by tests/sandbox-engine-client.test.ts), with the work root and the disk image
 * as inputs. `diskImage` is empty when no cached image is passed, which lets Colima download its own.
 */
export function colimaConfig(input: VmConfigInput): Readonly<Record<string, unknown>> {
  return Object.freeze({
    cpu: 2,
    disk: 20,
    memory: 3,
    arch: "aarch64",
    runtime: "docker",
    modelRunner: "docker",
    hostname: `colima-${COLIMA_PROFILE}`,
    kubernetes: { enabled: false, version: "v1.35.0+k3s1", k3sArgs: ["--disable=traefik"], port: 0 },
    autoActivate: false,
    network: { address: false, mode: "shared", interface: "en0", preferredRoute: false, dns: [...VM_RESOLVERS], dnsHosts: {}, hostAddresses: false, gatewayAddress: "192.168.5.2" },
    forwardAgent: false,
    docker: {},
    vmType: "vz",
    portForwarder: "none",
    rosetta: false,
    binfmt: true,
    nestedVirtualization: false,
    mountType: "virtiofs",
    mountInotify: false,
    cpuType: "",
    provision: ["boot", "dependency", "system"].map((mode) => ({ mode, script: PROVISION_SCRIPT })),
    sshConfig: false,
    sshPort: 0,
    mounts: [{ location: input.workRoot, writable: true }],
    diskImage: input.diskImage ?? "",
    forceDiskImage: false,
    rootDisk: 20,
    env: {},
  });
}

/** `colima start` argv after the binary (§15.6). */
export function startArgs(input: VmConfigInput): readonly string[] {
  const image = input.diskImage === undefined ? [] : ["-i", input.diskImage];
  return Object.freeze([
    "start", "-p", COLIMA_PROFILE, "-V", `${input.workRoot}:w`, "--activate=false", "--port-forwarder", "none",
    "--cpus", "2", "--memory", "3", "--disk", "20", "--vm-type", "vz", "--mount-type", "virtiofs", ...image,
  ]);
}

/** Creates `folder` (0700) and checks it is a real folder afterwards: a symlink planted there is refused. */
async function ensureRealFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const stat = await lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${folder} is not a real folder: refusing to use it.`);
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, text, { mode: 0o600, flag: "wx" });
  await rename(temp, file);
}

/** Creates freevibe's Colima home (0700, not a symlink) and the two folders the config files live in. */
export async function ensureColimaHome(paths: ColimaPaths): Promise<void> {
  await ensureRealFolder(paths.home);
  await ensureRealFolder(paths.configDir);
  await ensureRealFolder(paths.limaHome);
  await ensureRealFolder(path.dirname(paths.override));
}

/** Writes colima.yaml and override.yaml, as every start after a delete needs (§15.6). */
export async function writeVmConfig(paths: ColimaPaths, input: VmConfigInput): Promise<void> {
  await ensureColimaHome(paths);
  await writeAtomic(paths.colimaYaml, `# Written by freevibe. Do not edit: freevibe rewrites it before every start.\n${stringify(colimaConfig(input), { blockQuote: "literal", lineWidth: 0 })}`);
  await writeAtomic(paths.override, OVERRIDE_YAML);
}

/* ───────────────────────── P2 and P14 reads ───────────────────────── */

/** The lima.yaml fields P2 reads. */
export const limaYamlSchema = z.object({
  mounts: z.array(z.object({ location: z.string(), writable: z.boolean().optional() }).loose()).nullable().optional(),
  ssh: z.object({ forwardAgent: z.boolean().optional() }).loose().optional(),
  rosetta: z.unknown().optional(),
  vmOpts: z.unknown().optional(),
});
export type LimaYaml = z.infer<typeof limaYamlSchema>;

/** The colima.yaml fields P2 reads. */
export const colimaYamlSchema = z.object({ rosetta: z.boolean().optional(), forwardAgent: z.boolean().optional() });
export type ColimaYaml = z.infer<typeof colimaYamlSchema>;

/** Larger than any lima.yaml or colima.yaml Colima writes (S17: 15,853 bytes). */
const CONFIG_MAX_BYTES = 1024 * 1024;

export type ConfigRead<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: "missing" | "not-a-file" | "too-large" | "parse"; readonly detail: string };

/**
 * Reads one of Colima's YAML files for P2: lstat first (a symlink, FIFO or folder is refused), then an
 * O_NOFOLLOW open, an fstat size check and zod. Any failure is a refusal, never a pass.
 */
export async function readConfigYaml<T>(file: string, schema: z.ZodType<T>): Promise<ConfigRead<T>> {
  const stat = await lstat(file).catch(() => undefined);
  if (stat === undefined) return { ok: false, reason: "missing", detail: file };
  if (!stat.isFile()) return { ok: false, reason: "not-a-file", detail: file };
  const handle = await open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  if (handle === undefined) return { ok: false, reason: "not-a-file", detail: file };
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return { ok: false, reason: "not-a-file", detail: file };
    if (opened.size > CONFIG_MAX_BYTES) return { ok: false, reason: "too-large", detail: file };
    const parsed = schema.safeParse(parseYaml(await handle.readFile("utf8")));
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: "parse", detail: parsed.error.issues[0]?.message ?? "invalid" };
  } catch (error) {
    return { ok: false, reason: "parse", detail: error instanceof Error ? error.message : "invalid YAML" };
  } finally {
    await handle.close();
  }
}

const portForwardSchema = z.object({
  guestIP: z.string().optional(),
  guestIPMustBeZero: z.boolean().optional(),
  guestPortRange: z.tuple([z.number(), z.number()]).optional(),
  proto: z.string().optional(),
  ignore: z.boolean().nullable().optional(),
  guestSocket: z.string().nullable().optional(),
});
type PortForward = z.infer<typeof portForwardSchema>;

/** `limactl list colima-freevibe --json`: Lima's effective config, the part P14 (a) reads. */
export const limactlListSchema = z.object({
  name: z.string(),
  status: z.string().optional(),
  sshLocalPort: z.number().int().min(1).max(65_535).optional(),
  config: z.object({
    portForwards: z.array(portForwardSchema).nullable().optional(),
    hostResolver: z.object({ enabled: z.boolean().nullable().optional() }).optional(),
  }),
});
export type LimactlInstance = z.infer<typeof limactlListSchema>;

function ignoresAllPorts(rule: PortForward | undefined, ip: string): boolean {
  return rule?.guestIP === ip && rule.ignore === true && rule.proto === "any" && rule.guestPortRange?.[0] === 1 && rule.guestPortRange[1] === 65535;
}

/**
 * P14 (a): the first two rules ignore every port on 127.0.0.1 and on 0.0.0.0, the 0.0.0.0 one with
 * `guestIPMustBeZero: false` (Lima 2.2.0 fills in `true` otherwise, §15.6), and the host resolver is off.
 */
export function overrideHolds(instance: LimactlInstance): boolean {
  const rules = instance.config.portForwards ?? [];
  const loopback = ignoresAllPorts(rules[0], "127.0.0.1") && rules[0]?.guestIPMustBeZero !== true;
  const any = ignoresAllPorts(rules[1], "0.0.0.0") && rules[1]?.guestIPMustBeZero === false;
  return loopback && any && instance.config.hostResolver?.enabled === false;
}

/* ───────────────────────── Pids ───────────────────────── */

/** A pid freevibe may signal or inspect: a safe integer above 1 (0 is our own group, 1 is init/launchd). */
export function isUsablePid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1;
}

const PID_TEXT = /^[1-9]\d{0,9}$/;

/** A pid file's content as a usable pid; an empty, garbled or symlinked file gives undefined. */
export async function readPidFile(file: string): Promise<number | undefined> {
  const stat = await lstat(file).catch(() => undefined);
  if (stat === undefined || !stat.isFile() || stat.size > 64) return undefined;
  const text = (await readFile(file, "utf8").catch(() => "")).trim();
  const pid = PID_TEXT.test(text) ? Number(text) : Number.NaN;
  return isUsablePid(pid) ? pid : undefined;
}

function pidAlive(pid: number): boolean {
  if (!isUsablePid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive, owned by someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/* ───────────────────────── Commands ───────────────────────── */

export type FirewallMode = "full" | "pull" | "online";

/** freevibe's profile in `colima list`: absent, or Lima's status mapped. */
export type ProfileStatus = "running" | "stopped" | "absent" | "other";

export interface RecoverResult {
  /** The orphaned muxes found and killed; an error when `ps` failed, so the kill was skipped. */
  readonly muxes: DockerResult<readonly number[]>;
  readonly stop: DockerResult<string>;
}

export interface Colima {
  readonly paths: ColimaPaths;
  start(input: VmConfigInput): Promise<DockerResult<string>>;
  stop(options?: { readonly force?: boolean }): Promise<DockerResult<string>>;
  /** `colima delete -p freevibe -f --data`: the data disk goes too (§15.6). */
  deleteWithData(): Promise<DockerResult<string>>;
  /** `colima list` row of freevibe's profile (in freevibe's own COLIMA_HOME). */
  status(): Promise<DockerResult<ProfileStatus>>;
  /** `colima ssh -p freevibe -- <argv>`. `search` selects P10's 180 s deadline. */
  ssh(argv: readonly string[], options?: { readonly search?: boolean }): Promise<DockerResult<string>>;
  setFirewall(mode: FirewallMode): Promise<DockerResult<string>>;
  readHostAgentPid(): Promise<number | undefined>;
  /** freevibe's usernet daemon pid (P14 b). */
  readUsernetPid(): Promise<number | undefined>;
  /** `ps -o lstart= -p <pid>`; undefined for an unusable pid (nothing spawned) or when ps finds none. */
  processStartedAt(pid: number): Promise<string | undefined>;
  readVmIdentity(): Promise<VmIdentity | undefined>;
  limaInstance(): Promise<DockerResult<LimactlInstance>>;
  /** P2's reads of freevibe's `lima.yaml` and `colima.yaml`. */
  readLimaYaml(): Promise<ConfigRead<LimaYaml>>;
  readColimaYaml(): Promise<ConfigRead<ColimaYaml>>;
  /** `lsof -nP -a -p <pid> -i`: the process's internet sockets, one line each (header dropped). An unusable or dead pid is an error. */
  inetSockets(pid: number): Promise<DockerResult<readonly string[]>>;
  /** Pids of ssh muxes on freevibe's own control path (`ssh: <limaDir>/ssh.sock [mux]`). A `ps` failure is an error, never "none". */
  muxPids(): Promise<DockerResult<readonly number[]>>;
  /** After a host-agent death: SIGKILL freevibe's orphaned muxes, then `colima stop --force`. */
  recover(): Promise<RecoverResult>;
}

type HostCall = (binary: "colima" | "limactl" | "lsof" | "ps", kind: SpawnKind, args: readonly string[]) => Promise<DockerResult<string>>;

const NOT_ALIVE: DockerResult<never> = Object.freeze({ ok: false, error: Object.freeze({ kind: "exit", code: null, stderr: "process not alive" }) });

function hostCall(spawner: HostSpawner): HostCall {
  return async (binary, kind, args) => {
    const file = spawner.resolve(binary);
    if (file === undefined) return { ok: false, error: { kind: "spawn", code: "ENOENT" } };
    return outcomeToResult(await spawner.run({ kind, file, args, cwd: "/" }));
  };
}

/** The `colima list` table (S17 r3/09): `PROFILE STATUS ARCH …`, one row per profile. */
export function profileStatus(table: string): ProfileStatus {
  const row = table.split("\n").map((line) => line.trim().split(/\s+/)).find((columns) => columns[0] === COLIMA_PROFILE);
  if (row === undefined) return "absent";
  return row[1] === "Running" ? "running" : row[1] === "Stopped" ? "stopped" : "other";
}

async function processStartedAt(call: HostCall, pid: number): Promise<string | undefined> {
  if (!isUsablePid(pid)) return undefined;
  const result = await call("ps", "ps", ["-o", "lstart=", "-p", String(pid)]);
  const text = result.ok ? result.value.replace(/\s+/g, " ").trim() : "";
  return text.length > 0 ? text : undefined;
}

async function inetSockets(call: HostCall, pid: number): Promise<DockerResult<readonly string[]>> {
  // An empty lsof for a dead pid is not a pass (§15.7 P14): the pid must be usable and alive before and after.
  if (!pidAlive(pid)) return NOT_ALIVE;
  const result = await call("lsof", "lsof", ["-nP", "-a", "-p", String(pid), "-i"]);
  if (!pidAlive(pid)) return NOT_ALIVE;
  // lsof exits 1 when a live process has no matching socket: that is an empty answer, not an error.
  if (!result.ok && result.error.kind === "exit" && result.error.code === 1 && result.error.stderr.trim() === "") return { ok: true, value: [] };
  return result.ok ? { ok: true, value: Object.freeze(result.value.split("\n").slice(1).filter((line) => line.trim().length > 0)) } : result;
}

async function muxPids(call: HostCall, sshSock: string): Promise<DockerResult<readonly number[]>> {
  const result = await call("ps", "ps", ["-axo", "pid=,command="]);
  if (!result.ok) return result;
  const wanted = `ssh: ${sshSock} [mux]`;
  const pids = result.value.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    return match && match[2]?.trim() === wanted ? [Number(match[1])] : [];
  });
  return { ok: true, value: Object.freeze(pids.filter(isUsablePid)) };
}

async function limaInstance(call: HostCall): Promise<DockerResult<LimactlInstance>> {
  const result = await call("limactl", "limactl", ["list", `colima-${COLIMA_PROFILE}`, "--json"]);
  if (!result.ok) return result;
  try {
    const parsed = limactlListSchema.safeParse(JSON.parse(result.value.trim().split("\n")[0] ?? ""));
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "parse", detail: "limactl list" } };
  } catch {
    return { ok: false, error: { kind: "parse", detail: "limactl list: not JSON" } };
  }
}

export function createColima(spawner: HostSpawner, paths: ColimaPaths = colimaPaths(spawner.colimaHome)): Colima {
  const call = hostCall(spawner);
  const colima = (kind: SpawnKind, args: readonly string[]): Promise<DockerResult<string>> => call("colima", kind, args);
  const ssh = (argv: readonly string[], options: { readonly search?: boolean } = {}): Promise<DockerResult<string>> =>
    colima(options.search ? "colima-ssh-search" : "colima-ssh", ["ssh", "-p", COLIMA_PROFILE, "--", ...argv]);
  const readHostAgentPid = (): Promise<number | undefined> => readPidFile(paths.haPid);
  return {
    paths,
    start: async (input) => {
      await writeVmConfig(paths, input);
      return colima("colima-start", startArgs(input));
    },
    stop: (options = {}) => colima("colima-stop", ["stop", "-p", COLIMA_PROFILE, ...(options.force ? ["--force"] : [])]),
    deleteWithData: () => colima("colima-delete", ["delete", "-p", COLIMA_PROFILE, "-f", "--data"]),
    status: async () => {
      const result = await colima("colima", ["list"]);
      return result.ok ? { ok: true, value: profileStatus(result.value) } : result;
    },
    ssh,
    setFirewall: (mode) => {
      if (mode !== "online") return ssh(["sudo", "nft", "-f", mode === "pull" ? "/etc/freevibe/fw-pull.nft" : "/etc/freevibe/fw.nft"]);
      // Written and applied in one call so a VM created by an older release also gets the rule file.
      const encoded = Buffer.from(FW_ONLINE_RULES, "utf8").toString("base64");
      return ssh(["sudo", "sh", "-c", `mkdir -p /etc/freevibe && echo ${encoded} | base64 -d > /etc/freevibe/fw-online.nft && nft -f /etc/freevibe/fw-online.nft`]);
    },
    readHostAgentPid,
    readUsernetPid: () => readPidFile(paths.usernetPid),
    processStartedAt: (pid) => processStartedAt(call, pid),
    readVmIdentity: async () => {
      const pid = await readHostAgentPid();
      if (pid === undefined) return undefined;
      const startedAt = await processStartedAt(call, pid);
      const boot = await ssh(["cat", "/proc/sys/kernel/random/boot_id"]);
      const bootId = boot.ok ? boot.value.trim() : "";
      if (startedAt === undefined || !/^[0-9a-f-]{36}$/.test(bootId)) return undefined;
      return Object.freeze({ hostagentPid: pid, hostagentStartedAt: startedAt, bootId });
    },
    limaInstance: () => limaInstance(call),
    readLimaYaml: () => readConfigYaml(paths.limaYaml, limaYamlSchema),
    readColimaYaml: () => readConfigYaml(paths.colimaYaml, colimaYamlSchema),
    inetSockets: (pid) => inetSockets(call, pid),
    muxPids: () => muxPids(call, paths.sshSock),
    recover: async () => {
      const muxes = await muxPids(call, paths.sshSock);
      for (const pid of muxes.ok ? muxes.value : []) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      return { muxes, stop: await colima("colima-stop", ["stop", "-p", COLIMA_PROFILE, "--force"]) };
    },
  };
}
