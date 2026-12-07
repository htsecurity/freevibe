import { posix } from "node:path";
import { IMAGE_PIN } from "./gate.js";
import type { ContainerInspect, ImageInspect } from "./engine/inspect-schema.js";

const MEMORY_BYTES = 2 * 1024 ** 3;
const TMPFS_OPTIONS = "rw,nosuid,nodev,noexec,size=256m";
const SHELL_ENTRY = 'mkdir -p "$HOME" && exec /bin/bash -c "$FREEVIBE_CMD"';
const BASE_ENV = Object.freeze({
  HOME: "/tmp/home",
  npm_config_cache: "/tmp/.npm",
  PATH: "/usr/local/bin:/usr/bin:/bin",
  GIT_TERMINAL_PROMPT: "0",
  PAGER: "cat",
  GIT_PAGER: "cat",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  FREEVIBE_AGENT: "1",
});

export interface ContainerInput {
  readonly id: string;
  readonly name: string;
  readonly imageId: string;
  readonly workspace: string;
  readonly runDir: string;
  readonly relativeCwd: string;
  readonly command: string;
  readonly timeoutMs: number;
  readonly network?: "none" | "bridge";
}

export interface ContainerArguments extends ContainerInput {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly workdir: string;
  readonly cmd: readonly string[];
  readonly networkMode: "none" | "bridge";
}

function mountField(field: string): string {
  return /[,"\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

function mount(source: string, target: string, readOnly: boolean): string {
  if (!posix.isAbsolute(source) || source.includes("\0")) throw new TypeError("A container mount requires an absolute host path.");
  return ["type=bind", mountField(`src=${source}`), `dst=${target}`, ...(readOnly ? ["readonly"] : [])].join(",");
}

export function containerArguments(input: ContainerInput): ContainerArguments {
  if (!/^[a-z0-9][a-z0-9_-]{0,80}$/i.test(input.id) || !/^[a-z0-9][a-z0-9_-]{0,100}$/i.test(input.name)) {
    throw new TypeError("Invalid sandbox container name.");
  }
  if (posix.isAbsolute(input.relativeCwd) || input.relativeCwd.split("/").includes("..") || input.relativeCwd.includes("\0")) {
    throw new TypeError("A container working folder must be relative to its workspace.");
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(input.imageId) || input.command.includes("\0") || !Number.isFinite(input.timeoutMs)) {
    throw new TypeError("Invalid sandbox command input.");
  }
  const workdir = posix.join("/work", input.relativeCwd);
  const seconds = Math.ceil(Math.min(600_000, Math.max(1, input.timeoutMs)) / 1_000) + 5;
  const cmd = ["/usr/bin/timeout", "-s", "KILL", String(seconds), "/bin/bash", "-c", SHELL_ENTRY];
  const env = { ...BASE_ENV, FREEVIBE_CMD: input.command };
  const networkMode: "none" | "bridge" = input.network === "bridge" ? "bridge" : "none";
  const netFlags = networkMode === "bridge" ? ["--network", "bridge", "--dns", "1.1.1.1", "--dns", "1.0.0.1"] : ["--network", "none"];
  const argv = [
    "create", "--name", input.name, "--label", `freevibe.sandbox=${input.id}`, "--label", "freevibe.kind=command",
    "--pull", "never", "--init", ...netFlags, "--user", "1000:1000", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges", "--read-only", "--log-driver", "none",
    "--tmpfs", `/tmp:${TMPFS_OPTIONS}`, "--pids-limit", "256", "--memory", "2g", "--memory-swap", "2g",
    "--cpus", "2", "--ulimit", "nofile=1024:1024",
    "--mount", mount(input.workspace, "/work", false), "--mount", mount(input.runDir, "/run/fv", true),
    "--workdir", workdir, ...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    input.imageId, ...cmd,
  ];
  return { ...input, argv, env, workdir, cmd, networkMode };
}

function sameList(left: readonly string[] | null | undefined, right: readonly string[]): boolean {
  return (left?.length ?? 0) === right.length && right.every((item, index) => left?.[index] === item);
}

function envMatches(values: readonly string[] | null | undefined, image: ImageInspect, args: ContainerArguments): boolean {
  const expected = new Set(Object.entries(args.env).map(([key, value]) => `${key}=${value}`));
  for (const key of IMAGE_PIN.imageEnvKeys) {
    if (key in args.env) continue;
    const value = image.Config.Env?.find((row) => row.startsWith(`${key}=`));
    if (!value) return false;
    expected.add(value);
  }
  return values?.length === expected.size && new Set(values).size === expected.size && values.every((row) => expected.has(row));
}

export function verifyContainer(container: ContainerInspect, image: ImageInspect, args: ContainerArguments): boolean {
  const { Config: config, HostConfig: host } = container;
  const mounts = host.Mounts ?? [];
  const workMount = mounts.find(({ Target }) => Target === "/work");
  const runMount = mounts.find(({ Target }) => Target === "/run/fv");
  const ulimit = host.Ulimits?.[0];
  return container.Image === args.imageId && image.Id === args.imageId && container.Name === `/${args.name}`
    && !container.State.Running && container.State.Status === "created"
    && config.User === "1000:1000" && config.WorkingDir === args.workdir
    && config.Labels?.["freevibe.sandbox"] === args.id && config.Labels["freevibe.kind"] === "command"
    && sameList(config.Cmd, args.cmd) && sameList(config.Entrypoint, ["docker-entrypoint.sh"])
    && envMatches(config.Env, image, args)
    && host.NetworkMode === args.networkMode && !host.Privileged && host.ReadonlyRootfs
    && sameList(host.CapDrop, ["ALL"]) && sameList(host.CapAdd, []) && sameList(host.SecurityOpt, ["no-new-privileges"])
    && host.PidsLimit === 256 && host.Memory === MEMORY_BYTES && host.MemorySwap === MEMORY_BYTES && host.NanoCpus === 2e9
    && host.Init === true && host.LogConfig.Type === "none" && (!host.RestartPolicy?.Name || host.RestartPolicy.Name === "no")
    && host.Ulimits?.length === 1 && ulimit?.Name === "nofile" && ulimit.Soft === 1_024 && ulimit.Hard === 1_024
    && mounts.length === 2 && workMount?.Type === "bind" && workMount.Source === args.workspace && workMount.ReadOnly !== true
    && runMount?.Type === "bind" && runMount.Source === args.runDir && runMount.ReadOnly === true
    && Object.keys(host.Tmpfs ?? {}).length === 1 && host.Tmpfs?.["/tmp"] === TMPFS_OPTIONS
    && sameList(host.Binds, []) && !(host.Devices?.length) && sameList(host.ExtraHosts, []) && !Object.keys(host.PortBindings ?? {}).length;
}
