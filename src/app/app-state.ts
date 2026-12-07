import { z } from "zod";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { freevibePaths } from "../lib/paths.js";
import type { PermissionMode } from "../agent/types.js";

/** Range of the /ajustes step cost, in USD per premium request. */
export const MIN_STEP_USD = 0.05;
export const MAX_STEP_USD = 20;

const roleAssignmentsSchema = z.object({
  architect: z.string().optional(),
  coder: z.string().optional(),
  advisor: z.string().optional(),
  worker: z.string().optional(),
  reviewer: z.string().optional(),
}).default({});

const appSchema = z.object({
  trustedFolders: z.record(z.string(), z.literal(true)).default({}),
  privacyAck: z.boolean().default(false),
  projectModels: z.record(z.string(), z.string()).default({}),
  mode: z.enum(["ask", "auto-edit", "auto", "plan"]).default("ask"),
  ui: z.enum(["auto", "rich", "plain"]).default("auto"),
  thinking: z.boolean().default(false),
  stepCap: z.number().int().min(1).max(200).optional(),
  localNumCtx: z.number().int().min(512).max(1_048_576).optional(),
  shell: z.string().optional(),
  goal: z.string().max(2_000).optional(),
  tierPreference: z.enum(["balanced", "free-first", "best-quality"]).default("balanced"),
  effort: z.enum(["low", "medium", "high", "max"]).default("medium"),
  budgetUsd: z.number().nonnegative().max(10_000).optional(),
  /** /ajustes step cost: USD one premium request may cost (sizes its window); unset means $0.50. */
  maxStepUsd: z.number().min(MIN_STEP_USD).max(MAX_STEP_USD).optional(),
  autoAdvisor: z.boolean().default(true),
  autoSubtasks: z.boolean().default(true),
  sandboxNetwork: z.enum(["online", "offline"]).default("online"),
  /** "¿Prefieres la interfaz en español?" was shown once; never again. */
  spanishOffered: z.boolean().default(false),
  roleModels: roleAssignmentsSchema,
});

export type AppState = z.infer<typeof appSchema>;

/** The modes that can be saved and cycled with Shift+Tab. Full is session-only and needs its own confirmation. */
export const PERMISSION_MODES: readonly AppState["mode"][] = ["ask", "auto-edit", "auto", "plan"];

/** Shift+Tab: the next saved mode. Full is not in the cycle, so from full the next mode is ask. */
export function nextMode(current: PermissionMode): AppState["mode"] {
  return PERMISSION_MODES[(PERMISSION_MODES.findIndex((mode) => mode === current) + 1) % PERMISSION_MODES.length] ?? "ask";
}

export async function readAppState(): Promise<AppState> {
  const text = await readTextIfExists(freevibePaths().appState);
  return appSchema.parse(text === undefined ? {} : JSON.parse(text));
}

// Serialize updates within this process so a trust save and a preference change from the same
// session cannot overwrite each other. Every update loads the latest file before applying a patch.
let pending: Promise<unknown> = Promise.resolve();

export function updateAppState(change: (state: AppState) => AppState): Promise<AppState> {
  const paths = freevibePaths();
  const update = pending.then(async () => {
    const state = appSchema.parse(change(await readAppState()));
    await ensureDir(paths.home, 0o700);
    await writeFileAtomic(paths.appState, `${JSON.stringify(state, null, 2)}\n`, 0o600);
    return state;
  });
  pending = update.catch(() => undefined);
  return update;
}

export function trustProject(root: string): Promise<AppState> {
  return updateAppState((state) => ({
    ...state,
    privacyAck: true,
    trustedFolders: { ...state.trustedFolders, [root]: true },
  }));
}

/** A saved mode by its English or Spanish name. Full is not here: it is session-only (see /modo). */
export function modeFor(value: string | undefined): AppState["mode"] | undefined {
  switch (value?.toLowerCase()) {
    case "ask": case "preguntar": case "manual": return "ask";
    case "edit": case "editar": case "auto-edit": return "auto-edit";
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
export function hostModeAfterSandbox(current: PermissionMode, options: { readonly sandboxDefault: boolean; readonly saved: AppState["mode"] }): PermissionMode {
  if (current === "full") return "ask";
  if (options.sandboxDefault && current === "auto-edit") return options.saved;
  return current;
}
