import type { CommandContext } from "./types.js";
import { runApp } from "../app/main.js";

export interface AppCommandContext extends CommandContext {
  readonly allowCommands?: readonly string[];
}

export function runAppCommand(context: AppCommandContext): Promise<number> {
  return runApp(context);
}
