/**
 * Event streams of the app plane (web spec §2.7): `text/event-stream` over a plain response (the client
 * reads it with fetch, since the stream needs the x-fv-app header), one `ev` frame per numbered event,
 * a `: hb` comment every 15 s, and caps of 8 streams per project and 24 per app session: opening one
 * more closes the oldest. Every stream ends when the hub shuts down, so the server can close.
 */
import type { ServerResponse } from "node:http";
import type { WireFrame } from "./protocol.js";

export const SSE_HEARTBEAT_MS = 15_000;
export const SSE_MAX_PER_PROJECT = 8;
export const SSE_MAX_PER_SESSION = 24;

export interface SseStream {
  readonly id: number;
  /** The project's pid, or "hub". */
  readonly scope: string;
  /** The app session that opened it. */
  readonly owner: string;
  send(frame: WireFrame): void;
  /** Ends the response (idempotent); runs the stream's cleanup once. */
  close(): void;
  readonly closed: () => boolean;
}

export interface SseRegistry {
  /** Starts a stream on `res`; `cleanup` runs when it ends (client gone, cap, shutdown). */
  open(res: ServerResponse, scope: string, owner: string, cleanup: () => void): SseStream;
  /** Sends `frame` to the open streams of `scope` that app session `owner` opened; how many took it. */
  sendTo(scope: string, owner: string, frame: WireFrame): number;
  /** Open streams of a scope (tests, idle checks). */
  count(scope: string): number;
  closeAll(): void;
}

export interface SseOptions {
  readonly heartbeatMs?: number;
  readonly maxPerScope?: number;
  readonly maxPerOwner?: number;
}

export function frameText(frame: WireFrame): string {
  return `id: ${frame.seq}\nevent: ev\ndata: ${JSON.stringify(frame)}\n\n`;
}

export function createSseRegistry(options: SseOptions = {}): SseRegistry {
  const maxPerScope = options.maxPerScope ?? SSE_MAX_PER_PROJECT;
  const maxPerOwner = options.maxPerOwner ?? SSE_MAX_PER_SESSION;
  const heartbeatMs = options.heartbeatMs ?? SSE_HEARTBEAT_MS;
  let streams: readonly SseStream[] = [];
  let nextId = 1;

  const evict = (match: (stream: SseStream) => boolean, max: number): void => {
    const matching = streams.filter(match);
    for (const stream of matching.slice(0, Math.max(0, matching.length - max + 1))) stream.close();
  };

  return {
    open(res, scope, owner, cleanup) {
      evict((stream) => stream.scope === scope, maxPerScope);
      evict((stream) => stream.owner === owner, maxPerOwner);
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no", connection: "keep-alive" });
      res.flushHeaders();
      let ended = false;
      const timer = setInterval(() => { if (!ended) res.write(": hb\n\n"); }, heartbeatMs);
      timer.unref();
      const stream: SseStream = {
        id: nextId++,
        scope,
        owner,
        closed: () => ended,
        send(frame) {
          if (!ended) res.write(frameText(frame));
        },
        close() {
          if (ended) return;
          ended = true;
          clearInterval(timer);
          streams = streams.filter((other) => other !== stream);
          cleanup();
          res.end();
        },
      };
      res.on("close", () => stream.close());
      streams = [...streams, stream];
      return stream;
    },
    sendTo(scope, owner, frame) {
      const targets = streams.filter((stream) => stream.scope === scope && stream.owner === owner);
      for (const stream of targets) stream.send(frame);
      return targets.length;
    },
    count: (scope) => streams.filter((stream) => stream.scope === scope).length,
    closeAll() {
      for (const stream of streams) stream.close();
    },
  };
}
