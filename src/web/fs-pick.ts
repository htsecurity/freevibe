/**
 * "Elegir carpeta…" (web spec §6.1): the system's folder dialog, from a fixed script with no user input
 * in it (macOS `osascript`, Windows `FolderBrowserDialog`, Linux `zenity` then `kdialog`). One dialog at a
 * time: a second request while one is open waits for the same answer. It returns the path, `cancelled`
 * or `unavailable` (no dialog program; the page then offers Explorar).
 */
import { execFile } from "node:child_process";
import type { Lang } from "../lib/lang.js";
import type { FsPickResponse } from "./protocol.js";

/** The dialog waits for a person; after this long it is treated as cancelled. */
export const PICK_TIMEOUT_MS = 10 * 60 * 1_000;

const PROMPT: Readonly<Record<Lang, string>> = { es: "Elige la carpeta del proyecto", en: "Choose the project folder" };

interface Command {
  readonly file: string;
  readonly args: readonly string[];
}

export type RunResult = { readonly code: number; readonly stdout: string } | { readonly missing: true };
export type CommandRunner = (command: Command) => Promise<RunResult>;

function commandsFor(platform: NodeJS.Platform, lang: Lang): readonly Command[] {
  const prompt = PROMPT[lang];
  if (platform === "darwin") return [{ file: "osascript", args: ["-e", `POSIX path of (choose folder with prompt "${prompt}")`] }];
  if (platform === "win32") {
    const script = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${prompt}'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath } else { exit 1 }`;
    return [{ file: "powershell.exe", args: ["-NoProfile", "-STA", "-Command", script] }];
  }
  return [
    { file: "zenity", args: ["--file-selection", "--directory", `--title=${prompt}`] },
    { file: "kdialog", args: ["--getexistingdirectory", "~", "--title", prompt] },
  ];
}

const runCommand: CommandRunner = (command) =>
  new Promise((resolve) => {
    execFile(command.file, [...command.args], { timeout: PICK_TIMEOUT_MS, windowsHide: false }, (error, stdout) => {
      if (error !== null && (error as NodeJS.ErrnoException).code === "ENOENT") resolve({ missing: true });
      else resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout: String(stdout) });
    });
  });

export interface FolderPicker {
  pick(lang: Lang): Promise<FsPickResponse>;
  /** Optional desktop-only confirmation before launching a user-supplied executable. */
  confirmServer?(file: string, args: string[], lang: Lang): Promise<boolean>;
  /** Optional, desktop-only TOML reader used inside the trusted import scope. */
  parseToml?(text:string):unknown;
}

export function createFolderPicker(options: { readonly platform?: NodeJS.Platform; readonly run?: CommandRunner } = {}): FolderPicker {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runCommand;
  let open: Promise<FsPickResponse> | undefined;

  const ask = async (lang: Lang): Promise<FsPickResponse> => {
    for (const command of commandsFor(platform, lang)) {
      const result = await run(command);
      if ("missing" in result) continue;
      const picked = result.stdout.trim().replace(/[\\/]+$/u, "");
      return result.code === 0 && picked !== "" ? { path: picked } : { cancelled: true };
    }
    return { unavailable: true };
  };

  return {
    pick(lang) {
      open ??= ask(lang).finally(() => { open = undefined; });
      return open;
    },
  };
}
