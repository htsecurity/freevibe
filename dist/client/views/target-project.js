import { onProjects } from "../project/hub.js";
let list = [];
const recent = (a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0);
export function targetProject() {
    const usable = list.filter((project) => project.heldBy === undefined);
    const open = usable.filter((project) => project.live === "open").sort(recent);
    const parked = usable.filter((project) => project.live === "parked").sort(recent);
    return open[0] ?? parked[0];
}
/** Keeps the list; `changed` runs on every update (the page redraws its "Para el proyecto …" line). */
export function trackProjects(changed) {
    onProjects((next) => {
        list = next;
        changed();
    });
}
