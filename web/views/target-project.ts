/**
 * The project Ajustes › Modelos and IA local act on (plans, prices, "Usar este" switching to the local
 * route): the open project used most recently, else the most recent parked one (the hub unparks it).
 * Kept from the hub stream's project list; undefined when no project is open.
 */
import type { ProjectSummary } from "../../src/web/protocol.js";
import { onProjects } from "../project/hub.js";

let list: readonly ProjectSummary[] = [];

const recent = (a: ProjectSummary, b: ProjectSummary): number => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0);

export function targetProject(): ProjectSummary | undefined {
  const usable = list.filter((project) => project.heldBy === undefined);
  const open = usable.filter((project) => project.live === "open").sort(recent);
  const parked = usable.filter((project) => project.live === "parked").sort(recent);
  return open[0] ?? parked[0];
}

/** Keeps the list; `changed` runs on every update (the page redraws its "Para el proyecto …" line). */
export function trackProjects(changed: () => void): void {
  onProjects((next) => {
    list = next;
    changed();
  });
}
