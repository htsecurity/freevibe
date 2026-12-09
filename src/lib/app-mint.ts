/**
 * The mint record `serve`/`start` write after they bind (web spec SC-2): one per port,
 * `~/.freevibe/app-mint-<port>.json`, 0600, `{pid, port, instanceId, appOrigin, mintSecret}`, so two
 * daemons of one home on two ports each keep theirs and remove only their own (S4-R1-02). Readers apply the
 * lock-file checks (F18): the file must be a regular file of this user with mode 0600, one link and no
 * link in its place, small, and schema-valid with the canonical origin (an IP literal, D29); a record
 * whose pid no longer runs is ignored.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./fsx.js";
import { freevibeHome } from "./paths.js";
import { readPrivateFile } from "./project-presence.js";

const MINT_MAX_BYTES = 4_096;
const MINT_FILE_MODE = 0o600;

export const appMintSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65_535),
  instanceId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/u),
  appOrigin: z.string().regex(/^http:\/\/(127\.0\.0\.1|\[::1\]):\d{1,5}$/u),
  mintSecret: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/u),
}).strict();
export type AppMint = z.infer<typeof appMintSchema>;

/** The record of the daemon on `port`. */
export function appMintPath(port: number): string {
  return join(freevibeHome(), `app-mint-${port}.json`);
}

function pidRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * The live daemon's mint record, or undefined when the file is missing, unsafe, invalid, for another
 * port than `port` (when given), or its pid no longer runs.
 */
export async function readAppMint(file: string, port?: number): Promise<AppMint | undefined> {
  const text = await readPrivateFile(file, MINT_MAX_BYTES);
  if (text === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const record = appMintSchema.safeParse(raw).data;
  if (record === undefined || (port !== undefined && record.port !== port)) return undefined;
  return pidRuns(record.pid) ? record : undefined;
}

/** Writes the record atomically, 0600 (serve/start, after they bind). */
export async function writeAppMint(record: AppMint, file: string = appMintPath(record.port)): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(appMintSchema.parse(record))}\n`, MINT_FILE_MODE);
}

/**
 * Deletes the record only while it still names `pid`: on shutdown (another daemon may have replaced it),
 * and for a stale record whose pid now belongs to another process (S4-R1-07).
 */
export async function removeAppMint(pid: number, file: string): Promise<void> {
  const record = await readAppMint(file);
  if (record?.pid === pid) await rm(file, { force: true });
}
