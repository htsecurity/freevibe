import { relatedHolders, type PresenceMarker } from "../lib/project-presence.js";
import { safeLabel } from "../lib/sanitize.js";
import { ui, uiFormat, type SafeText } from "../lib/safe-text.js";

/**
 * D11: the TUI and `-p` never refuse a project the web panel also has open; they print one line. The
 * origin comes from the web marker (written by the daemon that owns the panel).
 */
export function webPanelLine(holders: readonly PresenceMarker[]): SafeText | undefined {
  const web = holders.find((holder) => holder.client === "web");
  if (!web) return undefined;
  if (web.origin === undefined) {
    return ui({
      en: "This project is also open in the web panel. Both can change the same files.",
      es: "Este proyecto también está abierto en el panel web. Los dos podéis cambiar los mismos archivos.",
    });
  }
  return uiFormat({
    en: "This project is also open in the web panel ({o}). Both can change the same files.",
    es: "Este proyecto también está abierto en el panel web ({o}). Los dos podéis cambiar los mismos archivos.",
  }, { o: safeLabel(web.origin, 80) });
}

/** The line for `root` as seen by the agent `agentId`, `undefined` when no web panel holds a related root. */
export async function webPanelLineFor(root: string, agentId: string): Promise<SafeText | undefined> {
  return webPanelLine(await relatedHolders(root, { excludeAgentId: agentId }).catch(() => []));
}
