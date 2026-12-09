/**
 * The web panel's recent projects (web spec §6.1 Recientes): `app.json recentProjects`, newest first, at
 * most RECENT_PROJECTS_MAX, written under the app state's cross-process lock. Removing a recent keeps the
 * folder's trust (§2.3 `DELETE /projects/:pid/recent`).
 */
import { RECENT_PROJECTS_MAX, updateAppState, type AppState } from "../app/app-state.js";

export interface RecentProject {
  readonly root: string;
  readonly openedAt: number;
}

export function recentsOf(state: AppState): readonly RecentProject[] {
  return state.recentProjects ?? [];
}

/** Moves `root` to the top of the list (or adds it), dropping the oldest past the cap. */
export function withRecent(list: readonly RecentProject[], root: string, openedAt: number): readonly RecentProject[] {
  return [{ root, openedAt }, ...list.filter((entry) => entry.root !== root)].slice(0, RECENT_PROJECTS_MAX);
}

export async function recordRecent(root: string, openedAt: number): Promise<void> {
  await updateAppState((state) => ({ ...state, recentProjects: [...withRecent(recentsOf(state), root, openedAt)] }));
}

export async function forgetRecent(root: string): Promise<void> {
  await updateAppState((state) => ({ ...state, recentProjects: recentsOf(state).filter((entry) => entry.root !== root) }));
}
