/**
 * `GET /app/api/events` (web spec §2.7 HostEvent): the hub stream. A fresh connection (no
 * `x-fv-last-event`) first gets the project list, every pending hub card and the outcome of its own
 * `freevibe web <folder>` launch (published before the page could listen), then live frames; a
 * reconnection replays after the seq it saw, or gets one `reset`.
 */
import { redactValue } from "../../agent/service/event-redact.js";
import { requireValid } from "../pipeline.js";
import { lastEventHeaderSchema } from "../schemas.js";
import { promptWire } from "../wire.js";
import type { RouteContext, RouteSpec } from "./types.js";

export const LAST_EVENT_HEADER = "x-fv-last-event";

/** The seq after `x-fv-last-event`, if the client sent one. */
export function lastEventOf(context: RouteContext): number | undefined {
  const raw = context.req.headers[LAST_EVENT_HEADER];
  if (raw === undefined) return undefined;
  return Number(requireValid(lastEventHeaderSchema, Array.isArray(raw) ? raw[0] : raw));
}

async function hubStream(context: RouteContext): Promise<void> {
  const { res, services } = context;
  const key = context.session?.key ?? "";
  const after = lastEventOf(context);
  // Frames published while the snapshot is read are replayed after it: subscribe from the seq seen first.
  const seen = after ?? services.hubEvents.lastSeq();
  let stop: () => void = () => undefined;
  const stream = services.sse.open(res, "hub", key, () => stop());
  if (after === undefined) {
    const at = Date.now();
    const redactor = { redact: services.redact };
    const items = await services.hub.projects();
    stream.send({ seq: seen, at, e: { type: "projects", items: redactValue(items, redactor) } });
    for (const prompt of services.consent.broker.pending()) stream.send({ seq: seen, at, e: { type: "prompt-open", prompt: promptWire(prompt, redactor) } });
    const launched = services.launches.take(key);
    if (launched !== undefined) stream.send({ seq: seen, at, e: redactValue(launched, redactor) });
  }
  if (stream.closed()) return;
  stop = services.hubEvents.subscribe((frame) => stream.send(frame), seen);
}

export const EVENT_ROUTES: readonly RouteSpec[] = [{ method: "GET", path: "/app/api/events", access: "session", handle: hubStream }];
