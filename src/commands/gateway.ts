import { spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startGateway, type RunningGateway } from "../gateway/server.js";
import type { GatewayStatus } from "../gateway/status.js";
import { providerAvailability } from "../gateway/targets.js";
import { appOrigin, gatewayBaseUrl, updateConfig, type UserConfig } from "../lib/config.js";
import { LoopbackTakenError } from "../gateway/bind.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { tightenHome } from "../lib/home-permissions.js";
import { getLang, tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { loadRuntime, type Runtime } from "../lib/runtime.js";
import { c, out, table } from "../lib/term.js";
import type { AdminOptions } from "../web/admin.js";
import { createDaemonPlane, publishMintRecord } from "../web/daemon.js";
import { createGatewayTokenHolder, savedTokenReader } from "../web/token-holder.js";
import { openFromDaemon } from "../web/launch/local.js";
import { openWebPanel } from "../web/launch/panel.js";
import type { Opener } from "../web/launch/open.js";
import { systemPanelDeps, systemOpener } from "../web/launch/system.js";
import type { WireLang } from "../web/protocol.js";
import { VERSION } from "../version.js";
import type { Localized } from "../catalog/schema.js";
import { flagBool, flagString, type Command } from "./types.js";

const HEALTH_TIMEOUT_MS = 1_500;
const START_WAIT_MS = 8_000;

export function withPort(config: UserConfig, port: string | undefined): UserConfig {
  if (!port) return config;
  const value = Number.parseInt(port, 10);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw new Error(tr({ en: `Invalid port ${port} (use 1024-65535).`, es: `Puerto no válido ${port} (usa 1024-65535).` }));
  }
  return { ...config, port: value };
}

/** The dashboard's URL on the canonical origin, the bound IP literal (D29). */
export function dashboardUrl(config: Pick<UserConfig, "host" | "port">): string {
  return `${appOrigin(config)}/`;
}

/** Under a running gateway that is not this CLI's version (an older one left running after an update): how to restart it. */
export function versionMismatchNote(running: string, own: string = VERSION): Localized | undefined {
  if (running === own) return undefined;
  return {
    en: `That gateway is another version than this freevibe (v${own}). Restart it with: freevibe stop, then freevibe start`,
    es: `Ese gateway es de otra versión que este freevibe (v${own}). Reinícialo con: freevibe stop y después freevibe start`,
  };
}

/** Asks a running gateway who it is. Returns its version, or undefined if nothing answers. */
export async function probeGateway(config: Pick<UserConfig, "host" | "port">): Promise<string | undefined> {
  try {
    const response = await fetch(`${dashboardUrl(config)}health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { name?: unknown; version?: unknown };
    return body.name === "freevibe" && typeof body.version === "string" ? body.version : undefined;
  } catch {
    return undefined;
  }
}

/** What a background gateway records about itself, so stop/status find it on a non-default port. */
export interface DaemonInfo {
  pid: number;
  port: number;
}

/** Reads ~/.freevibe/gateway.pid ({"pid","port"} JSON, or a bare pid from older versions). */
export async function readDaemonInfo(path: string): Promise<DaemonInfo | undefined> {
  const text = (await readTextIfExists(path))?.trim();
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { pid?: unknown; port?: unknown };
    if (Number.isInteger(parsed.pid) && Number.isInteger(parsed.port)) return { pid: parsed.pid as number, port: parsed.port as number };
  } catch {
    // Older versions wrote only the pid.
  }
  const pid = Number.parseInt(text, 10);
  return Number.isInteger(pid) ? { pid, port: Number.NaN } : undefined;
}

/** The config to probe: the background gateway's own port when it recorded one. */
function daemonConfig(config: UserConfig, info: DaemonInfo | undefined): UserConfig {
  return info && Number.isInteger(info.port) ? { ...config, port: info.port } : config;
}

/**
 * F18: older versions may have left the home with wider modes; the daemon (serve, and start through
 * it) re-tightens it on every start. Links are left as they are and named.
 */
async function tightenFreevibeHome(): Promise<void> {
  const report = await tightenHome(freevibePaths().home);
  for (const link of report.links) {
    out.warn(tr({ en: `${link} is a link; its permissions were left as they are.`, es: `${link} es un enlace; sus permisos se han dejado como estaban.` }));
  }
}

/** F6: names the taken address and port, unless it is freevibe itself on the canonical origin. */
async function portTakenMessage(config: UserConfig, error: LoopbackTakenError): Promise<string> {
  if (await probeGateway(config)) {
    return tr({ en: `freevibe is already running on port ${config.port}.`, es: `freevibe ya está funcionando en el puerto ${config.port}.` });
  }
  const where = `${error.address === "::1" ? "[::1]" : error.address}:${error.port}`;
  return tr({
    en: `Port ${error.port} is in use by another program (${where}). freevibe needs it free on 127.0.0.1 and ::1. Try --port 4142.`,
    es: `Otro programa usa el puerto ${error.port} (${where}). freevibe lo necesita libre en 127.0.0.1 y en ::1. Prueba con --port 4142.`,
  });
}

function readyProviders(runtime: Runtime): string[] {
  return runtime.catalog.providers
    .filter((provider) => providerAvailability(provider, runtime).available)
    .filter((provider) => provider.kind === "cloud" || runtime.config.localModel)
    .map((provider) => provider.name);
}

function stamped(line: string): void {
  out.line(`[${new Date().toLocaleTimeString()}] ${line}`);
}

function wireLang(config: UserConfig): WireLang {
  return config.lang ?? getLang();
}

/**
 * Starts `serve --daemon` in the background and waits until it answers /health. The caller has checked
 * that nothing answers on the port yet.
 */
export async function spawnDaemon(config: UserConfig): Promise<boolean> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  const logFd = openSync(paths.log, "a", 0o600);
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const args = [cli, "serve", "--daemon", "--port", String(config.port)];
  const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", logFd, logFd], env: { ...process.env, NO_COLOR: "1" } });
  child.unref();
  closeSync(logFd);
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    if (await probeGateway(config)) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

function printConnectionInfo(config: UserConfig, showToken: boolean): void {
  out.line(table([
    [c.gray(tr({ en: "Dashboard", es: "Panel" })), c.bold(dashboardUrl(config))],
    [c.gray("Base URL"), c.bold(gatewayBaseUrl(config))],
    [c.gray("API key"), showToken ? c.bold(config.token) : c.gray(tr({ en: "run: freevibe token", es: "ejecuta: freevibe token" }))],
    [c.gray(tr({ en: "Models", es: "Modelos" })), "freevibe/coder · freevibe/fast · freevibe/reasoning · freevibe/local"],
  ]));
}

export const serveCommand: Command = {
  name: "serve",
  summary: {
    en: "Run the local gateway in this terminal (Ctrl+C stops it)",
    es: "Arranca el gateway local en esta terminal (Ctrl+C lo para)",
  },
  usage: "freevibe serve [--port 4141] [--open]",
  run: async ({ flags }) => {
    await tightenFreevibeHome();
    const runtime = await loadRuntime();
    const config = withPort(runtime.config, flagString(flags, "port"));
    const paths = freevibePaths();
    const daemon = flagBool(flags, "daemon");

    // F11: one live token for /v1 and the app plane; a rotation saves config.token, then swaps it in.
    // S4-R2-02: it also follows config.token when another daemon of this home rotated it.
    const tokens = createGatewayTokenHolder(config.token, async (token) => void (await updateConfig({ token })), savedTokenReader(paths.config));
    // S8: the web's admin routes read the live gateway, follow the latest keys, and stop through Ctrl+C's path.
    let gateway: RunningGateway | undefined;
    let liveKeys = runtime.keys;
    let requestStop = (): void => undefined;
    const stopRequested = new Promise<void>((resolve) => {
      requestStop = resolve;
    });
    const admin: AdminOptions = {
      runtime: async () => {
        const next = await loadRuntime();
        liveKeys = next.keys;
        return next;
      },
      gateway: () => gateway,
      shutdown: () => requestStop(),
    };
    const plane = createDaemonPlane({ version: VERSION, gatewayToken: tokens.current, rotateGatewayToken: tokens.rotate, retiredGatewayTokens: tokens.retired, lang: () => wireLang(config), keys: runtime.keys, liveKeys: () => liveKeys, log: stamped, admin });
    try {
      gateway = await startGateway({ ...runtime, config, version: VERSION, usagePath: paths.usage, bothLoopbacks: true, app: plane, gatewayToken: tokens.current, log: (line) => stamped(plane.redact(line)) });
    } catch (error: unknown) {
      plane.close();
      if (error instanceof LoopbackTakenError) {
        out.fail(await portTakenMessage(config, error));
        return 1;
      }
      throw error;
    }

    const removeMintRecord = await publishMintRecord(plane, gateway.port, appOrigin(config));
    if (daemon) {
      await ensureDir(paths.home, 0o700);
      await writeFileAtomic(paths.pid, `${JSON.stringify({ pid: process.pid, port: config.port })}\n`, 0o600);
    }

    const ready = readyProviders(runtime);
    out.title(tr({ en: "freevibe gateway is running", es: "El gateway de freevibe está funcionando" }));
    printConnectionInfo(config, false);
    out.line();
    if (ready.length === 0) {
      out.warn(tr({ en: "No provider is set up yet. Run: freevibe setup", es: "Aún no hay proveedores configurados. Ejecuta: freevibe setup" }));
    } else {
      out.ok(tr({ en: `Ready: ${ready.join(", ")}`, es: `Listos: ${ready.join(", ")}` }));
    }
    out.hint(tr({ en: "Ctrl+C to stop. Requests are logged below.", es: "Ctrl+C para parar. Las peticiones aparecen abajo." }));
    out.line();
    if (flagBool(flags, "open")) await openFromDaemon(plane, appOrigin(config), { opener: systemOpener(), print: (line) => out.hint(line), lang: wireLang(config) });

    await new Promise<void>((resolve) => {
      const stop = (): void => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve();
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      void stopRequested.then(stop);
    });
    // §1.7 shutdown: live projects close (activities aborted, prompts cancelled, writers flushed,
    // markers released) and every event stream ends before the server stops accepting.
    await plane.shutdown();
    await gateway.close();
    plane.close();
    await plane.flush();
    await removeMintRecord();
    if (daemon) await rm(paths.pid, { force: true });
    out.line(tr({ en: "\nfreevibe stopped.", es: "\nfreevibe se ha parado." }));
    return 0;
  },
};

/** Whether a freevibe answers /health on the config's port (wording only; never a reason to proceed). */
export function answersAsFreevibe(config: Pick<UserConfig, "host" | "port">): () => Promise<boolean> {
  return async () => (await probeGateway(config)) !== undefined;
}

/** What `start` reaches outside the process; tests replace each (S4-R1-04). */
export interface StartDeps {
  readonly probe: (config: UserConfig) => Promise<string | undefined>;
  readonly spawnDaemon: (config: UserConfig) => Promise<boolean>;
  readonly opener: () => Opener;
}

const SYSTEM_START: StartDeps = { probe: probeGateway, spawnDaemon, opener: systemOpener };

/** `start --open`: the daemon already answers, so the panel flow never starts another one. */
function openPanel(config: UserConfig, deps: StartDeps): Promise<number> {
  const panel = systemPanelDeps({ ensureDaemon: () => Promise.resolve(true), answersAsFreevibe: answersAsFreevibe(config), lang: wireLang(config) });
  return openWebPanel({ config, mode: "open" }, { ...panel, opener: deps.opener() });
}

export function startCommandWith(deps: StartDeps): Command {
  return {
    name: "start",
    summary: { en: "Start the gateway in the background", es: "Arranca el gateway en segundo plano" },
    usage: "freevibe start [--port 4141] [--open]",
    run: async ({ flags }) => {
      const runtime = await loadRuntime();
      const config = withPort(runtime.config, flagString(flags, "port"));
      const existing = await deps.probe(config);
      if (existing) {
        out.ok(tr({ en: `Already running (v${existing}).`, es: `Ya está funcionando (v${existing}).` }));
        printConnectionInfo(config, false);
        return flagBool(flags, "open") ? openPanel(config, deps) : 0;
      }
      const paths = freevibePaths();
      if (await deps.spawnDaemon(config)) {
        out.ok(tr({ en: "freevibe is running in the background.", es: "freevibe está funcionando en segundo plano." }));
        printConnectionInfo(config, false);
        out.hint(tr({ en: `Stop it with: freevibe stop · Log: ${paths.log}`, es: `Para pararlo: freevibe stop · Registro: ${paths.log}` }));
        return flagBool(flags, "open") ? openPanel(config, deps) : 0;
      }
      out.fail(tr({ en: `It did not start. Check the log: ${paths.log}`, es: `No ha arrancado. Revisa el registro: ${paths.log}` }));
      return 1;
    },
  };
}

export const startCommand: Command = startCommandWith(SYSTEM_START);

export const stopCommand: Command = {
  name: "stop",
  summary: { en: "Stop the background gateway", es: "Para el gateway en segundo plano" },
  usage: "freevibe stop",
  run: async () => {
    const paths = freevibePaths();
    const runtime = await loadRuntime();
    const info = await readDaemonInfo(paths.pid);
    const config = daemonConfig(runtime.config, info);
    const pid = info?.pid ?? Number.NaN;
    const running = await probeGateway(config);
    if (!Number.isInteger(pid) || !running) {
      await rm(paths.pid, { force: true });
      out.info(
        running
          ? tr({ en: "A gateway is running in a terminal: press Ctrl+C there.", es: "Hay un gateway en una terminal: pulsa Ctrl+C allí." })
          : tr({ en: "freevibe is not running.", es: "freevibe no está funcionando." }),
      );
      return 0;
    }
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      out.warn(tr({ en: "The saved process no longer exists.", es: "El proceso guardado ya no existe." }));
    }
    const deadline = Date.now() + START_WAIT_MS;
    while (Date.now() < deadline && (await probeGateway(config))) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await rm(paths.pid, { force: true });
    out.ok(tr({ en: "freevibe stopped.", es: "freevibe se ha parado." }));
    return 0;
  },
};

function formatWait(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 90) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

export const statusCommand: Command = {
  name: "status",
  summary: { en: "Show which free providers are ready and today's usage", es: "Muestra qué proveedores gratis están listos y el uso de hoy" },
  usage: "freevibe status",
  run: async () => {
    const runtime = await loadRuntime();
    const configured = await probeGateway(runtime.config);
    const live = configured ? runtime.config : daemonConfig(runtime.config, await readDaemonInfo(freevibePaths().pid));
    const version = configured ?? (live === runtime.config ? undefined : await probeGateway(live));
    out.title(tr({ en: "freevibe status", es: "Estado de freevibe" }));
    if (!version) {
      out.warn(tr({ en: "Gateway: not running · start it with: freevibe start", es: "Gateway: parado · arráncalo con: freevibe start" }));
    } else {
      out.ok(tr({ en: `Gateway: running (v${version}) at ${dashboardUrl(live)}`, es: `Gateway: funcionando (v${version}) en ${dashboardUrl(live)}` }));
      const note = versionMismatchNote(version);
      if (note) out.hint(tr(note));
    }
    out.line();

    let status: GatewayStatus | undefined;
    if (version) {
      try {
        const response = await fetch(`${dashboardUrl(live)}api/status`, {
          headers: { authorization: `Bearer ${runtime.config.token}` },
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
          redirect: "error",
        });
        if (response.ok) status = (await response.json()) as GatewayStatus;
      } catch {
        status = undefined;
      }
    }

    const rows = [...runtime.catalog.providers]
      .sort((a, b) => a.rank - b.rank)
      .map((provider) => {
        const availability = providerAvailability(provider, runtime);
        const live = status?.providers.find((item) => item.id === provider.id);
        const benched = live?.benched ?? [];
        const usage = status?.usageToday.filter((row) => row.provider === provider.id) ?? [];
        const requests = usage.reduce((sum, row) => sum + row.requests, 0);
        const state = !availability.available
          ? c.gray(tr({ en: "no key", es: "sin clave" }))
          : benched.length > 0
            ? c.yellow(tr({ en: `resting ${formatWait(Math.max(...benched.map((item) => item.remainingMs)))}`, es: `en pausa ${formatWait(Math.max(...benched.map((item) => item.remainingMs)))}` }))
            : c.green(tr({ en: "ready", es: "listo" }));
        return [c.bold(provider.name), state, requests > 0 ? `${requests} ${tr({ en: "req today", es: "peticiones hoy" })}` : ""];
      });
    out.line(table(rows));
    out.line();
    out.hint(tr({ en: "Add more free providers with: freevibe setup", es: "Añade más proveedores gratis con: freevibe setup" }));
    return 0;
  },
};

export const tokenCommand: Command = {
  name: "token",
  summary: { en: "Print the base URL and API key for any OpenAI-compatible tool", es: "Muestra la URL base y la API key para cualquier herramienta compatible con OpenAI" },
  usage: "freevibe token",
  run: async () => {
    const runtime = await loadRuntime();
    out.title(tr({ en: "Connect any OpenAI-compatible tool", es: "Conecta cualquier herramienta compatible con OpenAI" }));
    printConnectionInfo(runtime.config, true);
    out.line();
    out.hint(
      tr({
        en: "This key only works on your computer, against the local gateway. It is not a provider key.",
        es: "Esta clave solo funciona en tu ordenador, contra el gateway local. No es la clave de ningún proveedor.",
      }),
    );
    return 0;
  },
};
