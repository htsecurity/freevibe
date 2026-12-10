import type { PermissionMode } from "../agent/types.js";

/**
 * The permission modes a person can save and cycle (web spec §1.3: moved here from app-state.ts, which
 * re-exports them, so the shared service can use them without the state file's fs and zod code). Pure.
 */

/** A mode that can be saved: every mode but Full, which is session-only and needs its own confirmation. */
export type SavedMode = Exclude<PermissionMode, "full">;

/** The modes that can be saved and cycled with Shift+Tab. Full is session-only and needs its own confirmation. */
export const PERMISSION_MODES: readonly SavedMode[] = ["ask", "auto-edit", "auto", "plan"];

/** Shift+Tab: the next saved mode. Full is not in the cycle, so from full the next mode is ask. */
export function nextMode(current: PermissionMode): SavedMode {
  return PERMISSION_MODES[(PERMISSION_MODES.findIndex((mode) => mode === current) + 1) % PERMISSION_MODES.length] ?? "ask";
}

/** What `--mode` answers to a name it does not know: the names the app and app.json use, and where Full lives. */
export const MODE_FLAG_ERROR = {
  en: "Mode must be ask, auto-edit, auto or plan (Full permissions is per session: use /mode).",
  es: "El modo debe ser preguntar, auto-editar, auto o plan (Permisos completos es por sesión: usa /modo).",
} as const;

/** A saved mode by its English or Spanish name. Full is not here: it is session-only (see /modo). */
export function modeFor(value: string | undefined): SavedMode | undefined {
  switch (value?.toLowerCase()) {
    case "ask": case "preguntar": case "manual": return "ask";
    case "edit": case "editar": case "auto-edit": case "auto-editar": return "auto-edit";
    case "auto": case "automatico": case "automático": return "auto";
    case "plan": return "plan";
    default: return undefined;
  }
}

/**
 * The mode a session keeps when the sandbox closes. The auto-edit the sandbox picked by itself (no
 * mode chosen by the user) does not follow the session back to the host: it returns to the saved mode.
 * Full drops to ask: on the host it needs its own confirmation (/modo completo).
 */
export function hostModeAfterSandbox(current: PermissionMode, options: { readonly sandboxDefault: boolean; readonly saved: SavedMode }): PermissionMode {
  if (current === "full") return "ask";
  if (options.sandboxDefault && current === "auto-edit") return options.saved;
  return current;
}
