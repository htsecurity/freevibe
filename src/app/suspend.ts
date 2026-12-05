import { ui } from "../lib/safe-text.js";
import type { Command } from "../commands/types.js";
import type { Screen } from "../tui/screen.js";

export async function suspendCommand(screen: Screen, command: Command, args: readonly string[] = []): Promise<number> {
  await screen.suspend();
  let cancelled = false;
  try {
    return await command.run({ args, flags: {} });
  } catch (error) {
    if (!(error instanceof Error) || (error.name !== "AbortError" && error.message !== "cancelled")) throw error;
    cancelled = true;
    return 130;
  } finally {
    screen.resume();
    if (cancelled) screen.commit([ui({ en: "Cancelled", es: "Cancelado" })]);
  }
}
