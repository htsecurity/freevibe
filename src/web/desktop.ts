/** The desktop owns this gateway. It never trusts a listener found on an existing port.
 * The one-use login link travels only on a private parent/child channel. */
import { startGateway, type RunningGateway } from "../gateway/server.js";
import { desktopBind } from "./desktop-port.js";
import { updateConfig } from "../lib/config.js";
import { tightenHome } from "../lib/home-permissions.js";
import { setLang, type Lang } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { loadRuntime } from "../lib/runtime.js";
import { VERSION } from "../version.js";
import { createDaemonPlane } from "./daemon.js";
import type { FolderPicker } from "./fs-pick.js";
import { launchUrl } from "./launch/urls.js";
import { createGatewayTokenHolder, savedTokenReader } from "./token-holder.js";

export interface DesktopHost {
  readonly lang: Lang;
  readonly picker: FolderPicker;
  readonly shutdown: () => void;
}

export async function desktopWorkspace(host: DesktopHost) {
  const paths = freevibePaths();
  await tightenHome(paths.home);
  const runtime = await loadRuntime();
  let activeLang = runtime.config.lang ?? host.lang;
  setLang(activeLang);
  const tokens = createGatewayTokenHolder(runtime.config.token, async (token) => void await updateConfig({ token }), savedTokenReader(paths.config));
  let gateway: RunningGateway | undefined;
  let keys = runtime.keys;
  const config = { ...runtime.config, host: "127.0.0.1" as const };
  const plane = createDaemonPlane({
    version: VERSION, gatewayToken: tokens.current, rotateGatewayToken: tokens.rotate,
    retiredGatewayTokens: tokens.retired, lang: () => activeLang,
    keys, liveKeys: () => keys, log: () => undefined, picker: host.picker, desktopDrafts:true,
    admin: {
      runtime: async () => {
        const fresh = await loadRuntime();
        keys = fresh.keys;
        activeLang = fresh.config.lang ?? activeLang;
        return fresh;
      },
      gateway: () => gateway,
      shutdown: host.shutdown,
    },
  });
  const start = (port: number): Promise<RunningGateway> => startGateway({
    ...runtime, config: { ...config, port }, version: VERSION, usagePath: paths.usage,
    app: plane, gatewayToken: tokens.current, log: () => undefined,
  });
  try {
    gateway = await desktopBind(process.env.FREEVIBE_DESKTOP_PROFILE==="1"?paths.home:undefined,config.port,start);
  } catch (error) {
    plane.close();
    throw error;
  }
  const live = gateway;
  let closing: Promise<void> | undefined;
  async function stop(): Promise<void> {
    try {
      await plane.shutdown();
    } finally {
      try { await live.close(); }
      finally { plane.close(); await plane.flush(); }
    }
  }
  return {
    origin: live.url,
    open: () => launchUrl(live.url, plane.auth.mintLocal({})),
    close: () => closing ??= stop(),
  };
}
