/**
 * S17 gate constants (spec §15.6, §15.7, Part F.3). src/agent/sandbox/gate.ts is bundled code that
 * `freevibe update` cannot change; every value in it must equal the committed S17 record,
 * docs/research/sandbox-s17-gate-values.json (a byte copy of the run's gate-values.json), and
 * UNATTENDED_GATE_PASSED may be true only while that record shows every F.3 gate step passed.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  COLIMA_HOME_SUBPATH,
  COLIMA_MIN_VERSION,
  COMMAND_LATENCY_SECONDS,
  IMAGE_PIN,
  KERNEL_MIN,
  RUNC_MIN,
  UNATTENDED_GATE_PASSED,
  VM_CARD_SECONDS,
  VM_TIMES_SECONDS,
} from "../src/agent/sandbox/gate.js";

const RECORD_PATH = fileURLToPath(new URL("../docs/research/sandbox-s17-gate-values.json", import.meta.url));

/** The F.3 gate steps as amended in S17 round 2 (16 stands for its fresh-VM check). */
const GATE_STEPS = ["2", "3", "4", "5", "8", "9", "10", "12", "13", "14", "16"] as const;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
/** Kernel minimum: major.minor.patch plus the distribution's ABI number, flavour suffix stripped. */
const KERNEL_VERSION = /^\d+\.\d+\.\d+-\d+$/;

const latencySchema = z.object({ median: z.number(), p95: z.number(), min: z.number(), max: z.number() });
const freshVmSchema = z.object({
  deleteDataSeconds: z.number(),
  startSeconds: z.number(),
  tarballSha256CheckSeconds: z.number(),
  dockerLoadSeconds: z.number(),
  totalSeconds: z.number(),
});

const recordSchema = z.object({
  UNATTENDED_GATE_PASSED: z.boolean(),
  gateRule: z.string(),
  gateSteps: z.record(z.string(), z.string()),
  gateBlockers: z.array(z.string()),
  COLIMA_HOME: z.string(),
  COLIMA_MIN_VERSION: z.string(),
  KERNEL_MIN: z.string(),
  RUNC_MIN: z.string(),
  IMAGE_PIN: z.object({
    ref: z.string(),
    platform: z.string(),
    indexDigest: z.string(),
    arm64ManifestDigest: z.string(),
    arm64ConfigDigest: z.string(),
    acceptedIds: z.array(z.string()),
    rootfsTreeSha256: z.string(),
    imageEnvKeys: z.array(z.string()),
  }),
  ROOTFS_TREE_SHA256: z.string(),
  latency: z.object({ true: latencySchema, nodeE0: latencySchema }),
  vmTimes: z.object({
    round1: z.object({
      coldStartSeconds: z.array(z.number()),
      restartStartSeconds: z.array(z.number()),
      recreate: freshVmSchema,
    }),
    round2: z.object({
      coldStartSeconds: z.array(z.number()),
      restartStartSeconds: z.array(z.number()),
      freshVm: z.array(freshVmSchema),
    }),
    round3: z.object({ startSeconds: z.array(z.number()) }),
    cards: z.object({ coldStart: z.string(), freshVm: z.string() }),
  }),
});

type GateRecord = z.infer<typeof recordSchema>;

const record: GateRecord = recordSchema.parse(JSON.parse(await readFile(RECORD_PATH, "utf8")));

/**
 * The record's own verdict under the amended F.3 rule: every required gate step is present, every
 * step the record lists starts with PASS, and no blocker is listed. A prefix match, because passing
 * verdicts quote failures they expected (step 12: "P2 FAIL with the extra mount").
 */
function recordShowsGatePassed(candidate: GateRecord): boolean {
  if (candidate.gateBlockers.length > 0) return false;
  if (!GATE_STEPS.every((step) => step in candidate.gateSteps)) return false;
  return Object.values(candidate.gateSteps).every((verdict) => verdict.startsWith("PASS"));
}

interface CardTime {
  readonly about: number;
  readonly min: number;
  readonly max: number;
}

/** "about 20 s (17.07–21.54 s over 10 starts)" → { about: 20, min: 17.07, max: 21.54 }. */
function parseCard(text: string): CardTime {
  const match = /^about (\d+) s \((\d+(?:\.\d+)?)–(\d+(?:\.\d+)?) s\b/.exec(text);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`card text without "about N s (min–max s": ${text}`);
  return { about: Number(match[1]), min: Number(match[2]), max: Number(match[3]) };
}

const coldCard = parseCard(record.vmTimes.cards.coldStart);
const freshCard = parseCard(record.vmTimes.cards.freshVm);
/** Every timed start of an existing profile (rounds 1–3) and every fresh-VM total (delete, start, sha check, load). */
const coldStarts = [
  ...record.vmTimes.round1.coldStartSeconds,
  ...record.vmTimes.round1.restartStartSeconds,
  ...record.vmTimes.round2.coldStartSeconds,
  ...record.vmTimes.round2.restartStartSeconds,
  ...record.vmTimes.round3.startSeconds,
];
const freshVmTotals = [record.vmTimes.round1.recreate, ...record.vmTimes.round2.freshVm].map((run) => run.totalSeconds);

describe("gate constant shapes", () => {
  it("holds sha256 digests and a bare sha256 tree hash", () => {
    for (const digest of [IMAGE_PIN.indexDigest, IMAGE_PIN.arm64ManifestDigest, IMAGE_PIN.arm64ConfigDigest, ...IMAGE_PIN.acceptedIds]) {
      expect(digest).toMatch(DIGEST);
    }
    expect(IMAGE_PIN.rootfsTreeSha256).toMatch(SHA256_HEX);
  });

  it("pins one linux/arm64 image by tag, and accepts only the index and config digests as IDs", () => {
    expect(IMAGE_PIN.ref).toMatch(/^[a-z0-9._-]+:[a-z0-9._-]+$/);
    expect(IMAGE_PIN.platform).toBe("linux/arm64");
    expect([...IMAGE_PIN.acceptedIds].sort()).toEqual([IMAGE_PIN.indexDigest, IMAGE_PIN.arm64ConfigDigest].sort());
    expect(new Set([IMAGE_PIN.indexDigest, IMAGE_PIN.arm64ManifestDigest, IMAGE_PIN.arm64ConfigDigest]).size).toBe(3);
    expect(IMAGE_PIN.imageEnvKeys).toContain("PATH");
  });

  it("holds semver-like minimums", () => {
    expect(COLIMA_MIN_VERSION).toMatch(SEMVER);
    expect(RUNC_MIN).toMatch(SEMVER);
    expect(KERNEL_MIN).toMatch(KERNEL_VERSION);
  });

  it("puts Colima's home under freevibeHome() as one plain folder name", () => {
    expect(COLIMA_HOME_SUBPATH).toMatch(/^[a-z]+$/);
  });

  it("is deeply frozen", () => {
    expect(Object.isFrozen(IMAGE_PIN)).toBe(true);
    expect(Object.isFrozen(IMAGE_PIN.acceptedIds)).toBe(true);
    expect(Object.isFrozen(IMAGE_PIN.imageEnvKeys)).toBe(true);
    expect(Object.isFrozen(COMMAND_LATENCY_SECONDS)).toBe(true);
    expect(Object.isFrozen(COMMAND_LATENCY_SECONDS.true)).toBe(true);
    expect(Object.isFrozen(COMMAND_LATENCY_SECONDS.nodeE0)).toBe(true);
    expect(Object.isFrozen(VM_TIMES_SECONDS)).toBe(true);
    expect(Object.isFrozen(VM_TIMES_SECONDS.coldStart)).toBe(true);
    expect(Object.isFrozen(VM_TIMES_SECONDS.freshVm)).toBe(true);
    expect(Object.isFrozen(VM_CARD_SECONDS)).toBe(true);
  });
});

describe("gate constants equal the committed S17 record", () => {
  it("copies the verdict", () => {
    expect(UNATTENDED_GATE_PASSED).toBe(record.UNATTENDED_GATE_PASSED);
  });

  it("copies the image pin", () => {
    expect(IMAGE_PIN).toEqual(
      expect.objectContaining({
        ref: record.IMAGE_PIN.ref,
        platform: record.IMAGE_PIN.platform,
        indexDigest: record.IMAGE_PIN.indexDigest,
        arm64ManifestDigest: record.IMAGE_PIN.arm64ManifestDigest,
        arm64ConfigDigest: record.IMAGE_PIN.arm64ConfigDigest,
        rootfsTreeSha256: record.IMAGE_PIN.rootfsTreeSha256,
      }),
    );
    expect(IMAGE_PIN.acceptedIds).toEqual(record.IMAGE_PIN.acceptedIds);
    expect(IMAGE_PIN.imageEnvKeys).toEqual(record.IMAGE_PIN.imageEnvKeys);
    expect(IMAGE_PIN.rootfsTreeSha256).toBe(record.ROOTFS_TREE_SHA256);
    expect(Object.keys(IMAGE_PIN).sort()).toEqual(
      ["acceptedIds", "arm64ConfigDigest", "arm64ManifestDigest", "imageEnvKeys", "indexDigest", "platform", "ref", "rootfsTreeSha256"],
    );
  });

  it("copies the minimums", () => {
    expect(COLIMA_MIN_VERSION).toBe(record.COLIMA_MIN_VERSION);
    expect(KERNEL_MIN).toBe(record.KERNEL_MIN);
    expect(RUNC_MIN).toBe(record.RUNC_MIN);
  });

  it("copies Colima's home", () => {
    expect(record.COLIMA_HOME.split(" ")[0]).toBe(`~/.freevibe/${COLIMA_HOME_SUBPATH}`);
  });

  it("copies the per-command latency", () => {
    expect(COMMAND_LATENCY_SECONDS).toEqual({ true: record.latency.true, nodeE0: record.latency.nodeE0 });
  });

  it("copies the VM start ranges and the card numbers", () => {
    expect(VM_TIMES_SECONDS).toEqual({
      coldStart: { min: coldCard.min, max: coldCard.max },
      freshVm: { min: freshCard.min, max: freshCard.max },
    });
    expect(VM_CARD_SECONDS).toEqual({ coldStart: coldCard.about, freshVm: freshCard.about });
  });

  it("states ranges that are real measurements and cover every recorded run", () => {
    expect(coldStarts).toContain(VM_TIMES_SECONDS.coldStart.min);
    expect(coldStarts).toContain(VM_TIMES_SECONDS.coldStart.max);
    expect(Math.min(...coldStarts)).toBe(VM_TIMES_SECONDS.coldStart.min);
    expect(Math.max(...coldStarts)).toBe(VM_TIMES_SECONDS.coldStart.max);
    expect(freshVmTotals).toContain(VM_TIMES_SECONDS.freshVm.min);
    expect(Math.min(...freshVmTotals)).toBe(VM_TIMES_SECONDS.freshVm.min);
    // The round-1 total is 25.22 s; the card text rounds it to 25.2.
    expect(Math.max(...freshVmTotals).toFixed(1)).toBe(VM_TIMES_SECONDS.freshVm.max.toFixed(1));
  });
});

describe("UNATTENDED_GATE_PASSED follows the record's gate steps", () => {
  it("is false whenever the record shows a gate step not passed", () => {
    if (!recordShowsGatePassed(record)) expect(UNATTENDED_GATE_PASSED).toBe(false);
    expect(record.UNATTENDED_GATE_PASSED).toBe(recordShowsGatePassed(record));
  });

  it("lists exactly the amended F.3 gate steps, and its rule names each of them", () => {
    expect(Object.keys(record.gateSteps).sort()).toEqual([...GATE_STEPS].sort());
    const named = record.gateRule.match(/\b\d+\b/g) ?? [];
    for (const step of GATE_STEPS) expect(named, `step ${step}`).toContain(step);
  });

  it("rejects a failed, missing or blocked step (the rule cannot pass by matching nothing)", () => {
    const failed: GateRecord = { ...record, gateSteps: { ...record.gateSteps, "14": "FAIL (socket hung)" } };
    const withoutStep4 = Object.fromEntries(Object.entries(record.gateSteps).filter(([step]) => step !== "4"));
    const missing: GateRecord = { ...record, gateSteps: withoutStep4 };
    const blocked: GateRecord = { ...record, gateBlockers: ["step 8 strict"] };
    const extraFailed: GateRecord = { ...record, gateSteps: { ...record.gateSteps, "17": "FAIL (assertion still held at 40 s)" } };
    const allPassed: GateRecord = { ...record, gateSteps: Object.fromEntries(GATE_STEPS.map((step) => [step, "PASS"])), gateBlockers: [] };
    expect(recordShowsGatePassed(failed)).toBe(false);
    expect(recordShowsGatePassed(missing)).toBe(false);
    expect(recordShowsGatePassed(blocked)).toBe(false);
    expect(recordShowsGatePassed(extraFailed)).toBe(false);
    expect(recordShowsGatePassed(allPassed)).toBe(true);
  });
});
