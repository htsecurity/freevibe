import { AGENT_LOCAL_ROUTE, AGENT_PRIVATE_ROUTE } from "../gateway/agent-routes.js";
import type { Runtime } from "../../lib/runtime.js";

/**
 * Session models /privado and /local choose (web spec §8.4, P30): a role or plan change never moves the
 * session off them, so the conversation does not move to a cloud coder. The rule of the TUI's /roles
 * (commands/roles.ts keepsSessionModel), for the web's roles and plan ports.
 */
const KEPT_ROUTES: ReadonlySet<string> = new Set([AGENT_PRIVATE_ROUTE, AGENT_LOCAL_ROUTE]);

export function keepsSessionModel(current: string, runtime: Pick<Runtime, "catalog">): boolean {
  if (KEPT_ROUTES.has(current)) return true;
  const provider = runtime.catalog.providers.find((item) => current.startsWith(`${item.id}/`));
  return provider?.kind === "local";
}
