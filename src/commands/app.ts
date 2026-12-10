import type { CommandContext } from "./types.js";
import { runApp } from "../app/main.js";

export interface AppCommandContext extends CommandContext {
  readonly allowCommands?: readonly string[];
  /** Every --allow-web occurrence, in order (cli.ts parseArgs); without it, flags["allow-web"] alone. */
  readonly allowWeb?: readonly (string | true)[];
  /** `freevibe "task"` in a terminal: the app's first input, as if typed (never with -p). */
  readonly firstPrompt?: string;
}

export function runAppCommand(context: AppCommandContext): Promise<number> {
  return runApp(context);
}
