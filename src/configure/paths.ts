import { posix, win32 } from "node:path";
import type { DetectContext } from "./types.js";

type PathCtx = Pick<DetectContext, "home" | "env" | "platform">;

/** Joins with the separator of the target platform, so tests can check Windows paths on any OS. */
export function joinFor(ctx: Pick<PathCtx, "platform">, ...parts: string[]): string {
  return ctx.platform === "win32" ? win32.join(...parts) : posix.join(...parts);
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}

/** The user's home: USERPROFILE on Windows when set, otherwise ctx.home. */
export function userHome(ctx: PathCtx): string {
  return ctx.platform === "win32" ? (nonEmpty(ctx.env.USERPROFILE) ?? ctx.home) : ctx.home;
}

/** $XDG_CONFIG_HOME, or ~/.config (also on Windows, where tools such as Crush and Kilo use it). */
export function xdgConfigHome(ctx: PathCtx): string {
  return nonEmpty(ctx.env.XDG_CONFIG_HOME) ?? joinFor(ctx, userHome(ctx), ".config");
}

/** %APPDATA% on Windows (Roaming). */
export function appData(ctx: PathCtx): string {
  return nonEmpty(ctx.env.APPDATA) ?? joinFor(ctx, userHome(ctx), "AppData", "Roaming");
}

/** %LOCALAPPDATA% on Windows. */
export function localAppData(ctx: PathCtx): string {
  return nonEmpty(ctx.env.LOCALAPPDATA) ?? joinFor(ctx, userHome(ctx), "AppData", "Local");
}

/** A directory taken from an env var override (CODEX_HOME, COPILOT_HOME, ...) or a default. */
export function envDir(ctx: PathCtx, name: string, fallback: string): string {
  return nonEmpty(ctx.env[name]) ?? fallback;
}

/** Expands a leading "~" the way the tools themselves do. */
export function expandHome(ctx: PathCtx, path: string): string {
  if (path === "~") return userHome(ctx);
  if (path.startsWith("~/") || path.startsWith("~\\")) return joinFor(ctx, userHome(ctx), path.slice(2));
  return path;
}

/** Folders where VS Code-based editors keep extensions (for "is it installed?" checks). */
export function editorExtensionDirs(ctx: PathCtx): string[] {
  const home = userHome(ctx);
  return [".vscode", ".vscode-oss", ".cursor", ".windsurf", ".antigravity", ".kiro", ".trae"].map((dir) => joinFor(ctx, home, dir, "extensions"));
}
