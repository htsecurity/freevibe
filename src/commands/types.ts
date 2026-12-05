import type { Localized } from "../catalog/schema.js";

export type Flags = Readonly<Record<string, string | boolean>>;

export interface CommandContext {
  /** Positional arguments after the command name. */
  args: readonly string[];
  flags: Flags;
}

export interface Command {
  name: string;
  aliases?: readonly string[];
  summary: Localized;
  /** e.g. "freevibe configure <tool> [--print]" */
  usage: string;
  /** Returns the process exit code. */
  run: (ctx: CommandContext) => Promise<number>;
}

export function flagString(flags: Flags, name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" ? value : undefined;
}

export function flagBool(flags: Flags, name: string): boolean {
  const value = flags[name];
  return value === true || value === "true" || value === "1";
}
