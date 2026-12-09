import { z } from "zod";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { freevibePaths } from "../lib/paths.js";
import { withFileLock } from "../lib/process-lock.js";

/** Range of the /ajustes step cost, in USD per premium request. */
export const MIN_STEP_USD = 0.05;
export const MAX_STEP_USD = 20;

/** Web spec §6.1: at most 20 recent projects. */
export const RECENT_PROJECTS_MAX = 20;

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
  /** Folders the web panel opened, newest first (web spec §6.1 Recientes; trust stays in trustedFolders). */
  recentProjects: z.array(z.object({ root: z.string().min(1), openedAt: z.number() })).max(RECENT_PROJECTS_MAX).optional(),
  /** D22: `!` commands from the browser (Ajustes › Agente); on unless set to false (parity). */
  webShell: z.boolean().optional(),
  /** The web onboarding (§5.7) was finished or skipped once. */
  webOnboarded: z.boolean().optional(),
});

export type AppState = z.infer<typeof appSchema>;

export { hostModeAfterSandbox, modeFor, nextMode, PERMISSION_MODES, type SavedMode } from "./modes.js";

export async function readAppState(): Promise<AppState> {
  const text = await readTextIfExists(freevibePaths().appState);
  return appSchema.parse(text === undefined ? {} : JSON.parse(text));
}

// Serialize updates within this process (in order) and, through a lock file, with every other freevibe
// process (the TUI, the web daemon), so a trust save and a preference change cannot overwrite each other.
// Every update loads the latest file, under the lock, before applying its change.
let pending: Promise<unknown> = Promise.resolve();

export function updateAppState(change: (state: AppState) => AppState): Promise<AppState> {
  const paths = freevibePaths();
  const update = pending.then(async () => {
    await ensureDir(paths.home, 0o700);
    return withFileLock(paths.appState, async () => {
      const state = appSchema.parse(change(await readAppState()));
      await writeFileAtomic(paths.appState, `${JSON.stringify(state, null, 2)}\n`, 0o600);
      return state;
    });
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
