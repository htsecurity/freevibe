/**
 * src/agent/sandbox/engine/inspect-schema.ts — zod schemas for the docker engine's JSON (spec §15.6
 * "Parsing"): `docker info`, `docker inspect` (containers), `docker image inspect` and `docker ps`.
 *
 * Each schema requires exactly the fields freevibe reads (P1, P3, P4, §15.6 step 3 and 7, the orphan
 * sweep, quiescence) and ignores every other key, so an engine that adds fields still parses while one
 * that drops or retypes a field we rely on fails closed. The shapes follow the S17 records
 * (tests/fixtures/sandbox/).
 */
import { z } from "zod";
import { KERNEL_MIN, RUNC_MIN } from "../gate.js";

const nullableArray = <T extends z.ZodType>(item: T) => z.array(item).nullable().optional();

/** `docker info --format '{{json .}}'`. */
export const dockerInfoSchema = z.object({
  ID: z.string().min(1),
  OSType: z.string(),
  KernelVersion: z.string(),
  ServerVersion: z.string(),
  OperatingSystem: z.string().optional(),
  Architecture: z.string().optional(),
  Driver: z.string().optional(),
  DriverStatus: nullableArray(z.array(z.string())),
  CgroupVersion: z.string().optional(),
  RuncCommit: z.object({ ID: z.string() }),
  /** Counts the unattended fresh-VM check reads: 0 containers and 0 images before the load (§15.6). */
  Containers: z.number().int().nonnegative(),
  Images: z.number().int().nonnegative(),
  /** `name=rootless` marks a rootless engine (Linux, §15.12). */
  SecurityOptions: nullableArray(z.string()),
  /** The CLI reports daemon errors here with exit 0 on some versions; any entry fails the parse. */
  ServerErrors: z.array(z.string()).max(0).nullable().optional(),
});
export type DockerInfo = z.infer<typeof dockerInfoSchema>;

const mountSchema = z.object({
  Type: z.string(),
  Source: z.string(),
  Target: z.string(),
  ReadOnly: z.boolean().optional(),
});

const ulimitSchema = z.object({ Name: z.string(), Soft: z.number(), Hard: z.number() });

/** One element of `docker inspect <container>`. */
export const containerInspectSchema = z.object({
  Id: z.string().min(1),
  Name: z.string(),
  Created: z.string(),
  Image: z.string(),
  State: z.object({
    Status: z.string(),
    Running: z.boolean(),
    ExitCode: z.number().int(),
    StartedAt: z.string().optional(),
    FinishedAt: z.string().optional(),
  }),
  Config: z.object({
    User: z.string(),
    Env: nullableArray(z.string()),
    Cmd: nullableArray(z.string()),
    Entrypoint: nullableArray(z.string()),
    Labels: z.record(z.string(), z.string()).nullable().optional(),
    WorkingDir: z.string().optional(),
  }),
  HostConfig: z.object({
    NetworkMode: z.string(),
    Privileged: z.boolean(),
    ReadonlyRootfs: z.boolean(),
    CapAdd: nullableArray(z.string()),
    CapDrop: nullableArray(z.string()),
    SecurityOpt: nullableArray(z.string()),
    PidsLimit: z.number().nullable().optional(),
    Memory: z.number(),
    MemorySwap: z.number(),
    NanoCpus: z.number(),
    Init: z.boolean().nullable().optional(),
    LogConfig: z.object({ Type: z.string() }),
    RestartPolicy: z.object({ Name: z.string() }).optional(),
    Binds: nullableArray(z.string()),
    Mounts: nullableArray(mountSchema),
    Tmpfs: z.record(z.string(), z.string()).nullable().optional(),
    Devices: nullableArray(z.unknown()),
    ExtraHosts: nullableArray(z.string()),
    PortBindings: z.record(z.string(), z.unknown()).nullable().optional(),
    Ulimits: nullableArray(ulimitSchema),
  }),
});
export type ContainerInspect = z.infer<typeof containerInspectSchema>;

/** `docker inspect <one container>` prints an array with exactly one element. */
export const containerInspectOutputSchema = z.array(containerInspectSchema).length(1);

/** One element of `docker image inspect <ref>`. P4 reads `.Id` only, never RepoDigests (A-STORE). */
export const imageInspectSchema = z.object({
  Id: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  RepoDigests: nullableArray(z.string()),
  RepoTags: nullableArray(z.string()),
  Os: z.string(),
  Architecture: z.string(),
  Variant: z.string().optional(),
  Size: z.number().optional(),
  Config: z.object({ Env: nullableArray(z.string()) }),
});
export type ImageInspect = z.infer<typeof imageInspectSchema>;

export const imageInspectOutputSchema = z.array(imageInspectSchema).length(1);

/** One line of `docker ps -a --no-trunc --format '{{json .}}'`. Labels arrive as `k=v,k=v`. */
export const psEntrySchema = z.object({
  ID: z.string().min(1),
  Names: z.string(),
  Image: z.string(),
  Labels: z.string(),
  State: z.string(),
  Status: z.string(),
  CreatedAt: z.string(),
});
export type PsEntry = z.infer<typeof psEntrySchema>;

/** `ps` labels as a record. A label value containing a comma cannot be told apart; freevibe's labels have none. */
export function psLabels(entry: PsEntry): Readonly<Record<string, string>> {
  const pairs = entry.Labels.split(",").filter((part) => part.includes("="));
  return Object.freeze(Object.fromEntries(pairs.map((part) => [part.substring(0, part.indexOf("=")), part.substring(part.indexOf("=") + 1)])));
}

/** Whether the engine runs rootless (`SecurityOptions` holds `name=rootless`). */
export function isRootless(info: DockerInfo): boolean {
  return (info.SecurityOptions ?? []).some((option) => option.split(",").includes("name=rootless"));
}

/* ───────────────────────── P1 version minimums ───────────────────────── */

/** Numeric parts of a version, `-` and `.` both separating: "6.8.0-117" → [6, 8, 0, 117]. */
function versionParts(version: string): readonly number[] | undefined {
  if (!/^\d+(?:[.-]\d+)*$/.test(version)) return undefined;
  return version.split(/[.-]/).map(Number);
}

/** Whether `version` is at or above `minimum`, part by part (missing parts count as 0). Malformed → false. */
export function versionAtLeast(version: string, minimum: string): boolean {
  const have = versionParts(version);
  const want = versionParts(minimum);
  if (have === undefined || want === undefined) return false;
  const length = Math.max(have.length, want.length);
  for (let index = 0; index < length; index += 1) {
    const a = have[index] ?? 0;
    const b = want[index] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/** `6.8.0-117-generic` → `6.8.0-117` (the flavour suffix is stripped, gate.ts KERNEL_MIN). */
export function kernelVersion(info: DockerInfo): string {
  const match = /^(\d+\.\d+\.\d+(?:-\d+)?)/.exec(info.KernelVersion);
  return match?.[1] ?? "";
}

/** `v1.3.5-0-g488fc13e` → `1.3.5`. */
export function runcVersion(info: DockerInfo): string {
  const match = /^v?(\d+\.\d+\.\d+)/.exec(info.RuncCommit.ID);
  return match?.[1] ?? "";
}

/** P1's engine part: linux, kernel and runc at or above the S17 minimums. */
export function engineMeetsMinimums(info: DockerInfo): boolean {
  return info.OSType === "linux" && versionAtLeast(kernelVersion(info), KERNEL_MIN) && versionAtLeast(runcVersion(info), RUNC_MIN);
}
