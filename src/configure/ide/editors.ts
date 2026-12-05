import { exists } from "../../lib/fsx.js";
import { findExecutable } from "../../providers/executables.js";
import { joinFor, localAppData, userHome } from "../paths.js";
import type { DetectContext } from "../types.js";

export const EDITOR_IDS = ["code", "codium", "cursor", "windsurf", "antigravity", "kiro", "trae"] as const;
export type EditorId = (typeof EDITOR_IDS)[number];
export type Marketplace = "vs-marketplace" | "open-vsx";

export interface EditorSpec {
  id: EditorId;
  name: string;
  /** CLI names looked up on PATH. */
  commands: readonly string[];
  /** macOS app bundle name (the CLI lives in Contents/Resources/app/bin/<command>). */
  macApp: string;
  /** Windows install folder under %LOCALAPPDATA%\Programs and the editor's .exe in it. */
  windows: { folder: string; exe: string };
  marketplace: Marketplace;
}

export const EDITORS: Readonly<Record<EditorId, EditorSpec>> = {
  code: { id: "code", name: "Visual Studio Code", commands: ["code"], macApp: "Visual Studio Code.app", windows: { folder: "Microsoft VS Code", exe: "Code.exe" }, marketplace: "vs-marketplace" },
  codium: { id: "codium", name: "VSCodium", commands: ["codium"], macApp: "VSCodium.app", windows: { folder: "VSCodium", exe: "VSCodium.exe" }, marketplace: "open-vsx" },
  cursor: { id: "cursor", name: "Grok Build (Cursor)", commands: ["cursor"], macApp: "Cursor.app", windows: { folder: "cursor", exe: "Cursor.exe" }, marketplace: "open-vsx" },
  windsurf: { id: "windsurf", name: "Devin Desktop (Windsurf)", commands: ["devin-desktop", "windsurf"], macApp: "Windsurf.app", windows: { folder: "Windsurf", exe: "Windsurf.exe" }, marketplace: "open-vsx" },
  antigravity: { id: "antigravity", name: "Google Antigravity", commands: ["antigravity"], macApp: "Antigravity.app", windows: { folder: "Antigravity", exe: "Antigravity.exe" }, marketplace: "open-vsx" },
  kiro: { id: "kiro", name: "Kiro", commands: ["kiro"], macApp: "Kiro.app", windows: { folder: "Kiro", exe: "Kiro.exe" }, marketplace: "open-vsx" },
  trae: { id: "trae", name: "Trae", commands: ["trae"], macApp: "Trae.app", windows: { folder: "Trae", exe: "Trae.exe" }, marketplace: "open-vsx" },
};

export function isEditorId(value: string): value is EditorId {
  return (EDITOR_IDS as readonly string[]).includes(value);
}

/** Places an editor's CLI usually lives when it is not on PATH. */
export function knownCliPaths(spec: EditorSpec, ctx: DetectContext): string[] {
  const command = spec.commands[spec.commands.length - 1] ?? spec.id;
  if (ctx.platform === "darwin") {
    const inBundle = (root: string): string => joinFor(ctx, root, spec.macApp, "Contents", "Resources", "app", "bin", command);
    return [inBundle("/Applications"), inBundle(joinFor(ctx, userHome(ctx), "Applications"))];
  }
  if (ctx.platform === "win32") {
    const programFiles = ctx.env.ProgramFiles ?? "C:\\Program Files";
    return [
      joinFor(ctx, localAppData(ctx), "Programs", spec.windows.folder, "bin", `${command}.cmd`),
      joinFor(ctx, programFiles, spec.windows.folder, "bin", `${command}.cmd`),
    ];
  }
  const windsurfBin = spec.id === "windsurf" ? [joinFor(ctx, userHome(ctx), ".codeium", "windsurf", "bin", "windsurf")] : [];
  return [`/usr/bin/${command}`, `/usr/share/${command}/bin/${command}`, `/snap/bin/${command}`, `/opt/${spec.windows.folder}/bin/${command}`, ...windsurfBin];
}

/** The editor's CLI: PATH first, then the known install locations. */
export async function locateEditorCli(spec: EditorSpec, ctx: DetectContext): Promise<string | undefined> {
  for (const command of spec.commands) {
    const found = await findExecutable(command, { env: ctx.env as NodeJS.ProcessEnv, platform: ctx.platform });
    if (found) return found;
  }
  for (const path of knownCliPaths(spec, ctx)) {
    if (await exists(path)) return path;
  }
  return undefined;
}

export interface SpawnPlan {
  command: string;
  args: string[];
  env: Readonly<Record<string, string>>;
}

/**
 * How to run `<cli> ...args` without a shell. On Windows the CLI is a .cmd script, which Node
 * refuses to spawn without a shell; the script only starts the editor's .exe as Node
 * (ELECTRON_RUN_AS_NODE=1) with resources/app/out/cli.js, so we do the same directly.
 */
export async function spawnPlanFor(cli: string, spec: EditorSpec, args: readonly string[], ctx: DetectContext): Promise<SpawnPlan | undefined> {
  if (ctx.platform !== "win32" || !/\.(cmd|bat)$/i.test(cli)) return { command: cli, args: [...args], env: {} };
  const root = joinFor(ctx, cli, "..", "..");
  const exe = joinFor(ctx, root, spec.windows.exe);
  const script = joinFor(ctx, root, "resources", "app", "out", "cli.js");
  if (!(await exists(exe)) || !(await exists(script))) return undefined;
  return { command: exe, args: [script, ...args], env: { ELECTRON_RUN_AS_NODE: "1" } };
}
