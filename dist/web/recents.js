/**
 * The web panel's recent projects (web spec §6.1 Recientes): `app.json recentProjects`, newest first, at
 * most RECENT_PROJECTS_MAX, written under the app state's cross-process lock. Removing a recent keeps the
 * folder's trust (§2.3 `DELETE /projects/:pid/recent`).
 */
import { RECENT_PROJECTS_MAX, updateAppState } from "../app/app-state.js";
export function recentsOf(state) {
    return state.recentProjects ?? [];
}
/** Moves `root` to the top of the list (or adds it), dropping the oldest past the cap. */
export function withRecent(list, root, openedAt) {
    return [{ root, openedAt }, ...list.filter((entry) => entry.root !== root)].slice(0, RECENT_PROJECTS_MAX);
}
export async function recordRecent(root, openedAt) {
    await updateAppState((state) => ({ ...state, recentProjects: [...withRecent(recentsOf(state), root, openedAt)] }));
}
export async function forgetRecent(root) {
    await updateAppState((state) => ({ ...state, recentProjects: recentsOf(state).filter((entry) => entry.root !== root) }));
}
