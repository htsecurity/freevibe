/**
 * The `grep` worker body (spec §4.7), as a plain-JavaScript string started with
 * `new Worker(GREP_WORKER_SOURCE, { eval: true, workerData })`. No worker file has to be resolved, so it
 * runs the same under vitest and from dist/. The main thread terminates it after 10 s (ReDoS).
 *
 * It reads each file with the hardened read (A13.3): `lstat` must show a regular file no larger than
 * `maxBytes`; open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`; `fstat` must be a regular file with the
 * same dev/ino, and ino 0 (a volume with no file ids) never matches; on win32 a second `lstat` must
 * match too. A FIFO, a socket, a symlink, a swapped file or a file with no id is skipped and counted,
 * never read. Binary files (a NUL in the first `sniffBytes`) are skipped too.
 *
 * The worker reports line numbers; the main thread shows lines from its own redacted re-read (grep.ts),
 * so the `text` in each item is never displayed.
 *
 * workerData: { files: [{ abs, rel }], source, flags, maxStored, rawLineChars, maxBytes, sniffBytes }.
 * Messages: { type: "matches", items: [[rel, line, text]] } per file with matches, then
 * { type: "done", total, unreadable, binary }. `total` keeps counting past `maxStored`.
 */

export interface GrepWorkerFile {
  readonly abs: string;
  readonly rel: string;
}

export interface GrepWorkerData {
  readonly files: readonly GrepWorkerFile[];
  readonly source: string;
  readonly flags: string;
  readonly maxStored: number;
  readonly rawLineChars: number;
  readonly maxBytes: number;
  readonly sniffBytes: number;
}

export type GrepWorkerMessage =
  | { readonly type: "matches"; readonly items: ReadonlyArray<readonly [string, number, string]> }
  | { readonly type: "done"; readonly total: number; readonly unreadable: number; readonly binary: number };

/**
 * The worker's hardened read, on its own so tests can run it with a wrapped `fs` (no Worker needed).
 * Defines `makeReadHardened(fs, platform)`, which returns `readHardened(file, maxBytes)`: a Buffer, or
 * null for anything that is not the regular file `lstat` saw.
 */
export const GREP_WORKER_READ_SOURCE = String.raw`
function makeReadHardened(fs, platform) {
  const C = fs.constants;
  const READ_FLAGS = C.O_RDONLY | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0);
  const WIN32 = platform === "win32";
  // identity.ts sameFileIdentity: ino 0 (no file ids) is never the same file (fail closed).
  const same = (a, b) => a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
  return function readHardened(file, maxBytes) {
    let before;
    try {
      before = fs.lstatSync(file, { bigint: true });
    } catch {
      return null;
    }
    if (!before.isFile() || before.size > BigInt(maxBytes)) return null;
    let fd;
    try {
      fd = fs.openSync(file, READ_FLAGS);
      const info = fs.fstatSync(fd, { bigint: true });
      if (!info.isFile() || !same(info, before) || info.size > BigInt(maxBytes)) return null;
      if (WIN32) {
        const after = fs.lstatSync(file, { bigint: true });
        if (!after.isFile() || !same(after, before)) return null;
      }
      const size = Number(info.size);
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const read = fs.readSync(fd, buffer, offset, size - offset, offset);
        if (read === 0) break;
        offset += read;
      }
      return buffer.subarray(0, offset);
    } catch {
      return null;
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  };
}
`;

export const GREP_WORKER_SOURCE = String.raw`
"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const { files, source, flags, maxStored, rawLineChars, maxBytes, sniffBytes } = workerData;
const regex = new RegExp(source, flags);
${GREP_WORKER_READ_SOURCE}
const readHardened = makeReadHardened(fs, process.platform);

let total = 0;
let stored = 0;
let unreadable = 0;
let binary = 0;
for (const file of files) {
  const bytes = readHardened(file.abs, maxBytes);
  if (bytes === null) { unreadable += 1; continue; }
  if (bytes.subarray(0, sniffBytes).includes(0)) { binary += 1; continue; }
  const lines = bytes.toString("utf8").split("\n");
  const items = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i];
    if (!regex.test(line)) continue;
    total += 1;
    if (stored < maxStored) {
      stored += 1;
      items.push([file.rel, i + 1, line.slice(0, rawLineChars)]);
    }
  }
  if (items.length > 0) parentPort.postMessage({ type: "matches", items });
}
parentPort.postMessage({ type: "done", total, unreadable, binary });
`;
