/**
 * The slash commands of `/app/api/meta`, loaded once per page (web spec §2.2, D8); reading and ranking
 * them is command-match.ts.
 */
import { planeGet } from "../api.js";
import { commandsOf } from "./command-match.js";
export { paletteMatches, PALETTE_MAX_ROWS } from "./command-match.js";
let loading;
/** The commands, loaded once; an empty list while the server cannot be reached (retried on the next call). */
export function loadCommands() {
    loading ??= planeGet("/app/api/meta", commandsOf).then((result) => {
        if (!result.ok)
            loading = undefined;
        return result.ok ? result.data : [];
    });
    return loading;
}
