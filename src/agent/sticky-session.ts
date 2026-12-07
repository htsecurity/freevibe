/**
 * The id a session sends for OpenRouter's sticky routing (`session_id`, premium cost fix item 1). One per
 * session writer, so it survives the controller reopening the session (mode, sandbox, model changes) and
 * /reanudar in the same run. It is random, never the writer's own id, which carries the start time.
 */
import { randomUUID } from "node:crypto";

const ids = new WeakMap<object, string>();

/** A random id stable per `key`; undefined without a key (the loop then makes its own per session). */
export function stickySessionId(key: object | undefined): string | undefined {
  if (key === undefined) return undefined;
  const known = ids.get(key);
  if (known !== undefined) return known;
  const id = randomUUID();
  ids.set(key, id);
  return id;
}
