import type { EnvExport } from "./types.js";

export const SHELLS = ["posix", "fish", "powershell"] as const;
export type ShellKind = (typeof SHELLS)[number];

export function isShellKind(value: string): value is ShellKind {
  return (SHELLS as readonly string[]).includes(value);
}

function singleQuoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function fishQuoted(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function powershellQuoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function exportLine(shell: ShellKind, item: EnvExport): string {
  if (shell === "fish") return `set -gx ${item.name} ${fishQuoted(item.value)}`;
  if (shell === "powershell") return `$env:${item.name} = ${powershellQuoted(item.value)}`;
  return `export ${item.name}=${singleQuoted(item.value)}`;
}

/** The variables any OpenAI-compatible tool understands, pointing at the local gateway. */
export function openAiEnv(baseUrl: string, token: string): EnvExport[] {
  return [
    { name: "OPENAI_BASE_URL", value: baseUrl },
    { name: "OPENAI_API_BASE", value: baseUrl },
    { name: "OPENAI_API_KEY", value: token },
    { name: "FREEVIBE_API_KEY", value: token },
  ];
}

/** Guesses the user's shell for `configure env` when --shell is not given. */
export function defaultShell(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): ShellKind {
  if (platform === "win32" && !env.SHELL) return "powershell";
  return (env.SHELL ?? "").endsWith("fish") ? "fish" : "posix";
}
