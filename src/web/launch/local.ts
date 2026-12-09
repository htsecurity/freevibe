/**
 * `serve --open` (web spec SC-1): the daemon is this process, so the code comes from `mintLocal` with no
 * challenge round trip; it is opened the same way as `freevibe web` (never in argv) and never printed.
 */
import type { AppPlane } from "../plane.js";
import type { WireLang } from "../protocol.js";
import { launchCopy } from "./copy.js";
import { newRedirectName, openLaunchUrl, usesRedirectFile, type Opener } from "./open.js";
import { launchUrl } from "./urls.js";

export interface LocalLaunchDeps {
  readonly opener: Opener;
  readonly print: (line: string) => void;
  readonly lang: WireLang;
}

export async function openFromDaemon(plane: AppPlane, origin: string, deps: LocalLaunchDeps): Promise<boolean> {
  const redirectFile = usesRedirectFile(deps.opener.platform) ? newRedirectName() : undefined;
  const code = plane.auth.mintLocal(redirectFile !== undefined ? { redirectFile } : {});
  deps.print(launchCopy.opening(deps.lang, `${origin}/`));
  deps.print(launchCopy.noBrowser(deps.lang));
  return openLaunchUrl(deps.opener, launchUrl(origin, code), redirectFile ?? newRedirectName()).catch(() => false);
}
