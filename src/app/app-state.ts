import { z } from "zod";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { freevibePaths } from "../lib/paths.js";
import type { PermissionMode } from "../agent/types.js";

const appSchema = z.object({
  trustedFolders: z.record(z.string(), z.literal(true)).default({}),
  privacyAck: z.boolean().default(false),
  projectModels: z.record(z.string(), z.string()).default({}),
  mode: z.enum(["ask", "auto-edit", "plan"]).default("ask"),
  ui: z.enum(["auto", "rich", "plain"]).default("auto"),
  thinking: z.boolean().default(false),
  stepCap: z.number().int().min(1).max(200).optional(),
  localNumCtx: z.number().int().min(512).max(1_048_576).optional(),
  shell: z.string().optional(),
});

export type AppState = z.infer<typeof appSchema>;

export const PERMISSION_MODES: readonly PermissionMode[] = ["ask", "auto-edit", "plan"];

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

export function modeFor(value: string | undefined): PermissionMode | undefined {
  switch (value?.toLowerCase()) {
    case "ask": case "preguntar": return "ask";
    case "edit": case "editar": case "auto-edit": return "auto-edit";
    case "plan": return "plan";
    default: return undefined;
  }
}
