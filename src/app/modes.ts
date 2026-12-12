import type { PermissionMode } from "../agent/types.js";

/**
 * The permission modes a person can save and cycle (web spec §1.3: moved here from app-state.ts, which
 * re-exports them, so the shared service can use them without the state file's fs and zod code). Pure.
 */

/**
 * A mode that can be saved. Listed, not `Exclude<PermissionMode, …>`: a new mode must never become saveable
 * by default (spec 2026-12-11, Accept all).
 */
export type SavedMode = "ask" | "auto-edit" | "auto" | "plan";

/** The modes that can be saved. Full and Accept all are session-only and need their own confirmation. */
export const PERMISSION_MODES: readonly SavedMode[] = ["ask", "auto-edit", "auto", "plan"];

/** The three basic modes Shift+Tab cycles (spec 2026-12-11 simple models UI); Auto, Full and Accept all live under /modo → Más modos…. */
export const CYCLE_MODES: readonly SavedMode[] = ["ask", "auto-edit", "plan"];

/** Modes that end with their session, are never saved or cycled, and need their own confirmation on the host. */
export const SESSION_ONLY_MODES: readonly PermissionMode[] = ["full", "accept-all"];

/** Whether `mode` is one of SESSION_ONLY_MODES. */
export function isSessionOnly(mode: PermissionMode): boolean {
  return SESSION_ONLY_MODES.includes(mode);
}

/** Shift+Tab: the next basic mode. Auto, Full and Accept all are not in the cycle, so from any of them the next mode is ask. */
export function nextMode(current: PermissionMode): SavedMode {
  const index = CYCLE_MODES.findIndex((mode) => mode === current);
  return index < 0 ? "ask" : CYCLE_MODES[(index + 1) % CYCLE_MODES.length] ?? "ask";
}

/** What `--mode` answers to a name it does not know: the names the app and app.json use, and where Full and Accept all live. */
export const MODE_FLAG_ERROR = {
  en: "Mode must be ask, auto-edit, auto or plan (Full permissions is per session: use /mode; Accept all: /mode accept-all or --accept-all).",
  es: "El modo debe ser preguntar, auto-editar, auto o plan (Permisos completos es por sesión: usa /modo; Aceptar todo: /modo aceptar-todo o --accept-all).",
} as const;

/**
 * A saved mode by its English or Spanish name: the typed words and the names the screens show
 * ("Editar sin preguntar", "Solo planear"…), in any case and spacing. Full and Accept all are not here:
 * they are session-only (see /modo).
 */
export function modeFor(value: string | undefined): SavedMode | undefined {
  switch (value?.trim().replace(/\s+/gu, " ").toLowerCase()) {
    case "ask": case "preguntar": case "manual": return "ask";
    case "edit": case "editar": case "auto-edit": case "auto-editar": case "editar sin preguntar": case "edit without asking": return "auto-edit";
    case "auto": case "automatico": case "automático": return "auto";
    case "plan": case "solo planear": case "plan only": case "solo plan": return "plan";
    default: return undefined;
  }
}

/**
 * The mode a session keeps when the sandbox closes. The auto-edit the sandbox picked by itself (no
 * mode chosen by the user) does not follow the session back to the host: it returns to the saved mode.
 * Full and Accept all drop to ask: on the host each needs its own confirmation (/modo completo, /modo aceptar-todo).
 */
export function hostModeAfterSandbox(current: PermissionMode, options: { readonly sandboxDefault: boolean; readonly saved: SavedMode }): PermissionMode {
  if (isSessionOnly(current)) return "ask";
  if (options.sandboxDefault && current === "auto-edit") return options.saved;
  return current;
}
