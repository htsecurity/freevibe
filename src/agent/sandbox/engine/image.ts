/**
 * src/agent/sandbox/engine/image.ts — the pinned sandbox image (spec §15.6 "Image", A15.1).
 *
 * - **Trust root.** `IMAGE_PIN` in gate.ts (registry-rooted digests and the rootfs tree hash). An image
 *   is accepted only when its `.Id` is in `acceptedIds` (never RepoDigests, which `docker load` leaves
 *   empty) and, in a §15.6 container, `TREE_CMD`'s output hashes to `rootfsTreeSha256` (P4, S21).
 * - **Lookup.** By each accepted ID in turn: the containerd store answers to the index digest, the
 *   classic store only to its image ID, the config digest. A "no such image" moves to the next ID; a
 *   timeout, a parse error or a wrong `.Id` ends the check at once.
 * - **Pull (C8 Prepare only).** By index digest, inside the VM's pull window: `fw-pull.nft` first (no
 *   pull if that fails), the pull under its 300 s deadline, then `fw.nft` again however the pull ended,
 *   timeout and throw included. A failed or refused re-apply is the result even when the pull succeeded.
 *   The pull itself is held to 300 s; the window also spans the two `colima ssh` swaps (60 s deadline
 *   each), so in the worst case the pull rules stand for up to 420 s, not 300 s.
 * - **Tarball.** `docker save` of the checked image ID into the sandboxes image folder, named by the tar
 *   file's own sha256.
 *   Before `docker load` the file must still hash to its name (a file integrity check; P4 stays the
 *   trust root), and the loaded `.Id` must be accepted.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { IMAGE_PIN } from "../gate.js";
import type { Colima, FirewallMode } from "./colima.js";
import type { DockerCli, DockerError, DockerResult } from "./docker-cli.js";

/** `<ref>@<index digest>`: never a tag alone. */
export const PINNED_PULL_REFERENCE = `${IMAGE_PIN.ref}@${IMAGE_PIN.indexDigest}`;

const TREE_PRUNE =
  "\\( -path /proc -o -path /sys -o -path /dev -o -path /tmp -o -path /work -o -path /run/fv -o -path /etc/hostname -o -path /etc/hosts -o -path /etc/resolv.conf -o -path /.dockerenv -o -path /sbin/docker-init -o -path /usr/sbin/docker-init \\) -prune";

/**
 * The ROOTFS listing (A-TREE): exactly `TREE_CMD` of scripts/sandbox/s17-probe.sh, expanded. Run as the
 * `FREEVIBE_CMD` of a §15.6 container; the sha256 of its whole stdout must equal
 * `IMAGE_PIN.rootfsTreeSha256`. Any change here breaks the pin.
 */
export const TREE_CMD = [
  "export LC_ALL=C",
  "echo '## entries: type mode uid:gid size(regular files) path [-> link target]'",
  `find / -xdev ${TREE_PRUNE} -o -type f -printf '%y %#m %U:%G %s %p\\n' -o -type l -printf '%y %#m %U:%G - %p -> %l\\n' -o -printf '%y %#m %U:%G - %p\\n' 2>/dev/null | sort`,
  "echo '## sha256 of every regular file readable by uid 1000'",
  `find / -xdev ${TREE_PRUNE} -o -type f -readable -exec sha256sum {} + 2>/dev/null | sort -k2`,
  "echo '## regular files uid 1000 cannot read (listed above with mode and size, not hashed)'",
  `find / -xdev ${TREE_PRUNE} -o -type f ! -readable -print 2>/dev/null | sort`,
  "echo '## directories uid 1000 cannot list'",
  `find / -xdev ${TREE_PRUNE} -o -type d ! -readable -print 2>/dev/null | sort`,
].join("\n");

const TARBALL_NAME = /^([0-9a-f]{64})\.tar$/;

export function isAcceptedImageId(id: string): boolean {
  return (IMAGE_PIN.acceptedIds as readonly string[]).includes(id);
}

/** P4's second half: the listing's sha256 (hex, no prefix) equals the pin. */
export function treeHashMatches(listingSha256: string): boolean {
  return listingSha256 === IMAGE_PIN.rootfsTreeSha256;
}

export type ImageFailure =
  | { readonly kind: "docker"; readonly error: DockerError }
  /** fw-pull.nft did not apply: nothing was pulled. */
  | { readonly kind: "pull-window-open"; readonly error: DockerError }
  /** fw.nft did not come back after the pull: the VM may still allow the pull rules. Fail closed. */
  | { readonly kind: "pull-window-close"; readonly error: DockerError }
  | { readonly kind: "image-mismatch"; readonly id: string }
  | { readonly kind: "tarball-name" }
  | { readonly kind: "tarball-changed" };

export type ImageResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ImageFailure };

/** Inspects the pinned image by each accepted ID in turn and requires an accepted `.Id`. */
export async function checkPinnedImage(docker: DockerCli): Promise<ImageResult<string>> {
  let firstMiss: DockerError | undefined;
  for (const reference of IMAGE_PIN.acceptedIds) {
    const inspected = await docker.inspectImage(reference);
    if (inspected.ok) {
      const id = inspected.value.Id;
      return isAcceptedImageId(id) ? { ok: true, value: id } : { ok: false, failure: { kind: "image-mismatch", id } };
    }
    // Only "no such image" (a non-zero exit) tries the next ID; anything else is an engine fault.
    if (inspected.error.kind !== "exit") return { ok: false, failure: { kind: "docker", error: inspected.error } };
    firstMiss ??= inspected.error;
  }
  return { ok: false, failure: { kind: "docker", error: firstMiss ?? { kind: "parse", detail: "no accepted image ID" } } };
}

/** `setFirewall` that never throws: a host-spawn refusal (a guard threw) becomes a `refused` error. */
async function swapFirewall(colima: Colima, mode: FirewallMode): Promise<DockerResult<string>> {
  try {
    return await colima.setFirewall(mode);
  } catch (error) {
    return { ok: false, error: { kind: "refused", detail: error instanceof Error ? error.message : String(error) } };
  }
}

/**
 * C8 Prepare: pull the pinned image inside the VM's pull window, then check its ID. `fw.nft` is
 * re-applied whatever the pull did (success, failure, timeout or throw), by a swap that cannot throw.
 * A failed close always wins and is reported as `pull-window-close`; a pull that threw rethrows only
 * after the window closed.
 */
export async function pullPinnedImage(docker: DockerCli, colima: Colima): Promise<ImageResult<string>> {
  const opened = await swapFirewall(colima, "pull");
  if (!opened.ok) {
    const reset = await swapFirewall(colima, "full");
    return { ok: false, failure: reset.ok ? { kind: "pull-window-open", error: opened.error } : { kind: "pull-window-close", error: reset.error } };
  }
  const pulled = await Promise.resolve()
    .then(() => docker.pull(PINNED_PULL_REFERENCE))
    .then(
      (result) => ({ threw: false as const, result }),
      (error: unknown) => ({ threw: true as const, error }),
    );
  const closed = await swapFirewall(colima, "full");
  if (!closed.ok) return { ok: false, failure: { kind: "pull-window-close", error: closed.error } };
  if (pulled.threw) throw pulled.error;
  if (!pulled.result.ok) return { ok: false, failure: { kind: "docker", error: pulled.result.error } };
  return checkPinnedImage(docker);
}

/** sha256 (hex) of a file, streamed. */
export async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * `docker save` of the pinned image (by the ID `checkPinnedImage` found, so the classic store works
 * too) into `imageDir` (`~/.freevibe/sandboxes/image`, 0700), renamed to `<sha256>.tar` (0600).
 * Returns the final path.
 */
export async function saveTarball(docker: DockerCli, imageDir: string): Promise<ImageResult<string>> {
  const checked = await checkPinnedImage(docker);
  if (!checked.ok) return checked;
  await mkdir(imageDir, { recursive: true, mode: 0o700 });
  const pending = path.join(imageDir, `pending-${process.pid}.tar`);
  await rm(pending, { force: true });
  const saved = await docker.save(checked.value, pending);
  if (!saved.ok) {
    await rm(pending, { force: true });
    return { ok: false, failure: { kind: "docker", error: saved.error } };
  }
  await chmod(pending, 0o600);
  const finalPath = path.join(imageDir, `${await fileSha256(pending)}.tar`);
  await rename(pending, finalPath);
  return { ok: true, value: finalPath };
}

/** Checks the tarball still hashes to its name, `docker load`s it, and requires an accepted `.Id`. */
export async function loadTarball(docker: DockerCli, tarPath: string): Promise<ImageResult<string>> {
  const name = TARBALL_NAME.exec(path.basename(tarPath));
  if (!path.isAbsolute(tarPath) || name === null) return { ok: false, failure: { kind: "tarball-name" } };
  if ((await fileSha256(tarPath)) !== name[1]) return { ok: false, failure: { kind: "tarball-changed" } };
  const loaded = await docker.load(tarPath);
  if (!loaded.ok) return { ok: false, failure: { kind: "docker", error: loaded.error } };
  return checkPinnedImage(docker);
}
