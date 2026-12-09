/**
 * In-process access to a rig's live project service, for the rows whose web controls belong to another
 * slice (the Modo menu is S6's): a test sets the mode the way that control will, and the page shows what
 * the service does with it. The rig runs in the Playwright worker's own process.
 */
import type { AgentService } from "../../src/agent/service/agent-service.js";
import type { ClientRef } from "../../src/agent/service/prompt-broker.js";
import type { ProjectRig } from "./project-rig.js";

/** A web client that is not one of the page's tabs. */
export const E2E_CLIENT: ClientRef = { id: "e2e", kind: "web" };

export function liveService(rig: ProjectRig): AgentService {
  const live = rig.api.plane.plane.hub.live(rig.pid);
  if (live === undefined) throw new Error(`project ${rig.pid} is not live`);
  return live.session.service;
}
