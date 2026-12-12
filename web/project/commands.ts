/**
 * The slash commands of `/app/api/meta`, loaded once per page (web spec §2.2, D8); reading and ranking
 * them is command-match.ts.
 */
import { planeGet } from "../api.js";
import type { CommandMeta } from "../../src/web/protocol.js";
import { commandsOf } from "./command-match.js";

export { paletteMatches, PALETTE_MAX_ROWS, type PaletteMatch } from "./command-match.js";

let loading: Promise<readonly CommandMeta[]> | undefined;

/** The commands, loaded once; an empty list while the server cannot be reached (retried on the next call). */
export function loadCommands(): Promise<readonly CommandMeta[]> {
  loading ??= planeGet("/app/api/meta", commandsOf).then((result) => {
    if (!result.ok) loading = undefined;
    return result.ok ? result.data : [];
  });
  return loading;
}
