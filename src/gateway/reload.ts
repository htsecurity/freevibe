/**
 * What `RunningGateway.reload` takes (web spec §1.7 step 3): the parts of a freshly loaded runtime that
 * route requests. `loadRuntime()` returns a superset, so `gateway.reload(await loadRuntime())` works.
 */
import type { Catalog } from "../catalog/schema.js";
import type { UserConfig } from "../lib/config.js";
import type { ResolvedKey } from "../lib/keys.js";

export interface ReloadContext {
  readonly catalog: Catalog;
  readonly config: UserConfig;
  readonly keys: Readonly<Record<string, ResolvedKey>>;
  /** SC-24: local providers another user of this computer serves. */
  readonly otherUserLocal?: ReadonlySet<string>;
}
