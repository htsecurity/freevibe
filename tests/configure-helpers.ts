import type { FileSnapshot, Plan, PlanContext, Target } from "../src/configure/types.js";

export const TOKEN = "fv-local-TEST_token-1234567890abcdef";
export const BASE_URL = "http://127.0.0.1:4141/v1";

export function testCtx(overrides: Partial<PlanContext> = {}): PlanContext {
  return { home: "/home/u", env: {}, platform: "linux", baseUrl: BASE_URL, token: TOKEN, alias: "coder", makeDefault: false, ...overrides };
}

export function snapshot(files: Readonly<Record<string, string>> = {}): FileSnapshot {
  return new Map(Object.entries(files));
}

/** Plans with the given files on "disk" (everything else missing). */
export function planWith(target: Target, ctx: PlanContext, files: Readonly<Record<string, string>> = {}): Plan {
  const known = new Map<string, string | undefined>(target.inputs(ctx).map((path) => [path, files[path]]));
  for (const [path, text] of Object.entries(files)) known.set(path, text);
  return target.plan(ctx, known);
}

/** The disk after applying a plan on top of `files`. */
export function applied(plan: Plan, files: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { ...files, ...Object.fromEntries(plan.files.map((file) => [file.path, file.after])) };
}

export function fileAt(plan: Plan, path: string): string {
  const file = plan.files.find((item) => item.path === path);
  if (!file) throw new Error(`plan does not write ${path}: ${plan.files.map((item) => item.path).join(", ")}`);
  return file.after;
}
