/**
 * src/agent/sandbox/gate.ts — S17 gate constants (spec §15.6, §15.7, Part F.3).
 *
 * Measured on the owner's Mac on 2026-12-04 (macOS 27.0.1 arm64, Colima 0.10.3, Lima 2.2.0 with vz
 * and virtiofs, Docker Engine 29.5.2 with the containerd image store in freevibe's VM). The run, its
 * per-step verdicts and the amendments it forced are in docs/research/sandbox-s17.md; the machine-
 * readable record is docs/research/sandbox-s17-gate-values.json, and tests/sandbox-gate.test.ts holds
 * every value below equal to it.
 *
 * These are bundled code that `freevibe update` cannot change (§15.6 "Pin"). Data only: no imports,
 * no runtime dependencies, every value deeply readonly (`as const`) and frozen.
 */

/**
 * Whether the F.3 gate passed: steps 2, 3, 4, 5, 8 (P1–P14), 9, 10, 12, 13, 14 and 16's fresh-VM
 * check, as amended in S17 round 2 (docs/research/sandbox-s17.md, "Round 3"). Grade `auto` and
 * unattended runs need it (§15.7). False whenever the record shows any gate step not passed.
 * The round-2 changes it rests on (A-HOME: freevibe's own COLIMA_HOME; P14 and the fresh-VM check
 * added to the gate) were accepted by the lead on 2026-12-04 under the owner's delegation.
 */
export const UNATTENDED_GATE_PASSED = true as const;

/**
 * The sandbox image, linux/arm64 only (§15.6 "Image"; docs/research/sandbox-s17.md step 4 and
 * "Round 3"). Digests come from Docker Hub's registry API, never from a local engine.
 */
export const IMAGE_PIN = Object.freeze({
  /** Pulled as `<ref>@<indexDigest>`, never by tag alone. */
  ref: "node:24-bookworm-slim",
  platform: "linux/arm64",
  /** The multi-arch index (`docker-content-digest` of the tag). */
  indexDigest: "sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f",
  /** The index's linux/arm64 entry. */
  arm64ManifestDigest: "sha256:93da562578f137588e8f1c01684c502b82637e2b914c98e70f8fd623499d156e",
  /** That manifest's config blob. */
  arm64ConfigDigest: "sha256:5a225911e753c97bda1ab7ed5f9b1892470335ea1ddc005adffb7b0a7818bdd8",
  /**
   * Image `.Id` values P4 accepts. The index digest is what the containerd store reports, measured
   * after a pull and after `docker load`; the config digest is the classic store's ID, derived from
   * the registry and not measured.
   */
  acceptedIds: Object.freeze([
    "sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f",
    "sha256:5a225911e753c97bda1ab7ed5f9b1892470335ea1ddc005adffb7b0a7818bdd8",
  ] as const),
  /**
   * sha256 of the fixed rootfs listing (`TREE_CMD` in scripts/sandbox/s17-probe.sh; definition in
   * docs/research/sandbox-s17.md "ROOTFS listing"), computed in a §15.6 container. P4 checks it.
   */
  rootfsTreeSha256: "9481007dc8d198616d0d67b6711b0ec27426c4e32cbd8e9d038f55f80ff8709c",
  /** Env keys the image config sets; Docker merges them into `Config.Env` (A-ENV: §15.6 step 3, P3, P8). */
  imageEnvKeys: Object.freeze(["PATH", "NODE_VERSION", "YARN_VERSION"] as const),
} as const);

/** Oldest Colima the dedicated VM is proven on (§15.6). */
export const COLIMA_MIN_VERSION = "0.10.3";

/**
 * Oldest VM kernel P1 accepts, compared after stripping the flavour suffix (measured
 * `6.8.0-117-generic`).
 */
export const KERNEL_MIN = "6.8.0-117";

/** Oldest runc P1 accepts. */
export const RUNC_MIN = "1.3.5";

/**
 * freevibe's own `COLIMA_HOME`, relative to freevibeHome(): `~/.freevibe/colima` (A-HOME, S17
 * round 2). Every `colima` spawn gets it; Lima's home is `<it>/_lima`.
 */
export const COLIMA_HOME_SUBPATH = "colima";

/**
 * Per-command container overhead in seconds, 20 runs of create (full §15.6 args) → inspect →
 * start -a → inspect → rm -f (F.3 step 7). The F.3 pass line is a median ≤ 1.0 s and a p95 ≤ 2.0 s.
 */
export const COMMAND_LATENCY_SECONDS = Object.freeze({
  true: Object.freeze({ median: 0.187, p95: 0.2, min: 0.181, max: 0.211 } as const),
  nodeE0: Object.freeze({ median: 0.193, p95: 0.202, min: 0.187, max: 0.206 } as const),
} as const);

/**
 * Measured VM times in seconds (docs/research/sandbox-s17.md steps 16 and 20, rounds 1–3).
 * coldStart: `colima start` of the existing profile. freshVm: `delete --data`, start, the
 * tarball's sha256 check and `docker load`, as every unattended run does.
 */
export const VM_TIMES_SECONDS = Object.freeze({
  coldStart: Object.freeze({ min: 17.07, max: 21.54 } as const),
  freshVm: Object.freeze({ min: 22.45, max: 25.2 } as const),
} as const);

/**
 * The "about N s" the cards show, as the record states them: card C7's engine start ("unos 20 s",
 * §15.12.6) and the delegate card's fresh-VM `{s}` (§15.12.4).
 */
export const VM_CARD_SECONDS = Object.freeze({ coldStart: 20, freshVm: 25 } as const);
