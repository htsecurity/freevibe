/**
 * The event-stream text of an app-plane stream (web spec §2.7): blocks end with a blank line; a block's
 * `data:` line holds one frame; a `:` comment is the 15 s heartbeat. Pure.
 */
export interface SplitEvents {
  /** The `data:` payloads of the complete blocks, in order. */
  readonly datas: readonly string[];
  /** The incomplete tail, kept for the next chunk. */
  readonly rest: string;
}

export function splitEvents(buffer: string): SplitEvents {
  const normalized = buffer.replace(/\r\n/gu, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const datas = blocks.flatMap((block) =>
    block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart()),
  );
  return { datas, rest };
}
