import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join } from "node:path";

/** Plain program names only: no slashes, so a name can never point outside PATH. */
const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

export interface LookupEnv {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

function pathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const raw = env.PATH ?? env.Path ?? "";
  const separator = platform === "win32" ? ";" : ":";
  return raw.split(separator).map((dir) => dir.trim()).filter((dir) => dir.length > 0);
}

function candidateNames(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return [name];
  const extensions = (env.PATHEXT ?? DEFAULT_PATHEXT).split(";").map((ext) => ext.trim()).filter((ext) => ext.startsWith("."));
  return [...extensions.map((ext) => `${name}${ext.toLowerCase()}`), name];
}

async function isExecutableFile(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    if (platform === "win32") return true;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Finds a program by scanning PATH (and PATHEXT on Windows). Never runs a shell. */
export async function findExecutable(name: string, options: LookupEnv = {}): Promise<string | undefined> {
  if (!PROGRAM_NAME.test(name)) return undefined;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  for (const dir of pathDirs(env, platform)) {
    for (const candidate of candidateNames(name, env, platform)) {
      const full = join(dir, candidate);
      if (await isExecutableFile(full, platform)) return full;
    }
  }
  return undefined;
}
