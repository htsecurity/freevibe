/**
 * `@file` attachments (web spec §1.2 attachments.ts), shared by the TUI and the web: every `@path` or
 * `@"path with spaces"` in the user's text becomes a block the model reads, at most 50 KB in all. A file
 * is attached only inside the project (confinePath), never a denied one (.env, keys…), never a binary
 * one; its text is stripped of terminal controls and redacted. Moved from AppController.attachments with
 * the same words to the model.
 */
import { confinePath } from "../fs/confine.js";
import { checkDenied, createDenyContext } from "../fs/deny.js";
import { looksBinary, readHardened } from "../tools/read-file.js";
import type { Redactor } from "../types.js";
import { safeLabel, stripTerminal } from "../../lib/sanitize.js";

/** Bytes all the attachments of one message may add up to. */
export const ATTACHMENT_BUDGET_BYTES = 50_000;
/** How long an attached file's name may be in the block header (the TUI's label length). */
const NAME_CHARS = 60;
const ATTACHMENT = /(?:^|\s)@(?:"([^"\n]+)"|([^\s]+))/g;

export interface AttachmentsResult {
  /** One block per attached file, in order, for the prompt. */
  readonly blocks: readonly string[];
  /** The names as typed that could not be attached (outside, denied, missing, binary), for the client to say so. */
  readonly failed: readonly string[];
}

export async function collectAttachments(text: string, options: { readonly root: string; readonly redactor: Pick<Redactor, "redact"> }): Promise<AttachmentsResult> {
  const blocks: string[] = [];
  const failed: string[] = [];
  let remaining = ATTACHMENT_BUDGET_BYTES;
  const deny = await createDenyContext(options.root);
  for (const match of text.matchAll(ATTACHMENT)) {
    const file = match[1] ?? match[2];
    if (!file || remaining === 0) continue;
    const target = await confinePath(options.root, file);
    if (!target.ok || await checkDenied(deny, target)) {
      failed.push(file);
      continue;
    }
    const read = await readHardened(target.real, remaining);
    if (!read.ok || looksBinary(read.file.bytes)) {
      failed.push(file);
      continue;
    }
    remaining -= read.file.bytes.length;
    blocks.push(`User-attached file ${safeLabel(target.rel, NAME_CHARS)}:\n${options.redactor.redact(stripTerminal(read.file.bytes.toString("utf8")))}`);
  }
  return { blocks, failed };
}
