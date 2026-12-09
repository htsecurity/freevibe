import { launchCopy } from "./copy.js";
import { newRedirectName, openLaunchUrl, usesRedirectFile } from "./open.js";
import { launchUrl } from "./urls.js";
export async function openFromDaemon(plane, origin, deps) {
    const redirectFile = usesRedirectFile(deps.opener.platform) ? newRedirectName() : undefined;
    const code = plane.auth.mintLocal(redirectFile !== undefined ? { redirectFile } : {});
    deps.print(launchCopy.opening(deps.lang, `${origin}/`));
    deps.print(launchCopy.noBrowser(deps.lang));
    return openLaunchUrl(deps.opener, launchUrl(origin, code), redirectFile ?? newRedirectName()).catch(() => false);
}
