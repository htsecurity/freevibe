import { spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startGateway } from "../gateway/server.js";
import { providerAvailability } from "../gateway/targets.js";
import { gatewayBaseUrl } from "../lib/config.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { loadRuntime } from "../lib/runtime.js";
import { c, openUrl, out, table } from "../lib/term.js";
import { VERSION } from "../version.js";
import { flagBool, flagString } from "./types.js";
const HEALTH_TIMEOUT_MS = 1_500;
const START_WAIT_MS = 8_000;
function withPort(config, port) {
    if (!port)
        return config;
    const value = Number.parseInt(port, 10);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
        throw new Error(tr({ en: `Invalid port ${port} (use 1024-65535).`, es: `Puerto no válido ${port} (usa 1024-65535).` }));
    }
    return { ...config, port: value };
}
export function dashboardUrl(config) {
    return gatewayBaseUrl(config).replace(/\/v1$/, "/");
}
/** Asks a running gateway who it is. Returns its version, or undefined if nothing answers. */
export async function probeGateway(config) {
    try {
        const response = await fetch(`${dashboardUrl(config)}health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
        if (!response.ok)
            return undefined;
        const body = (await response.json());
        return body.name === "freevibe" && typeof body.version === "string" ? body.version : undefined;
    }
    catch {
        return undefined;
    }
}
/** Reads ~/.freevibe/gateway.pid ({"pid","port"} JSON, or a bare pid from older versions). */
export async function readDaemonInfo(path) {
    const text = (await readTextIfExists(path))?.trim();
    if (!text)
        return undefined;
    try {
        const parsed = JSON.parse(text);
        if (Number.isInteger(parsed.pid) && Number.isInteger(parsed.port))
            return { pid: parsed.pid, port: parsed.port };
    }
    catch {
        // Older versions wrote only the pid.
    }
    const pid = Number.parseInt(text, 10);
    return Number.isInteger(pid) ? { pid, port: Number.NaN } : undefined;
}
/** The config to probe: the background gateway's own port when it recorded one. */
function daemonConfig(config, info) {
    return info && Number.isInteger(info.port) ? { ...config, port: info.port } : config;
}
function readyProviders(runtime) {
    return runtime.catalog.providers
        .filter((provider) => providerAvailability(provider, runtime).available)
        .filter((provider) => provider.kind === "cloud" || runtime.config.localModel)
        .map((provider) => provider.name);
}
function printConnectionInfo(config, showToken) {
    out.line(table([
        [c.gray(tr({ en: "Dashboard", es: "Panel" })), c.bold(dashboardUrl(config))],
        [c.gray("Base URL"), c.bold(gatewayBaseUrl(config))],
        [c.gray("API key"), showToken ? c.bold(config.token) : c.gray(tr({ en: "run: freevibe token", es: "ejecuta: freevibe token" }))],
        [c.gray(tr({ en: "Models", es: "Modelos" })), "freevibe/coder · freevibe/fast · freevibe/reasoning · freevibe/local"],
    ]));
}
export const serveCommand = {
    name: "serve",
    summary: {
        en: "Run the local gateway in this terminal (Ctrl+C stops it)",
        es: "Arranca el gateway local en esta terminal (Ctrl+C lo para)",
    },
    usage: "freevibe serve [--port 4141] [--open]",
    run: async ({ flags }) => {
        const runtime = await loadRuntime();
        const config = withPort(runtime.config, flagString(flags, "port"));
        const paths = freevibePaths();
        const daemon = flagBool(flags, "daemon");
        let gateway;
        try {
            gateway = await startGateway({ ...runtime, config, version: VERSION, usagePath: paths.usage });
        }
        catch (error) {
            if (typeof error === "object" && error !== null && error.code === "EADDRINUSE") {
                const running = await probeGateway(config);
                out.fail(running
                    ? tr({ en: `freevibe is already running on port ${config.port}.`, es: `freevibe ya está funcionando en el puerto ${config.port}.` })
                    : tr({ en: `Port ${config.port} is in use by another program. Try --port 4142.`, es: `Otro programa usa el puerto ${config.port}. Prueba con --port 4142.` }));
                return 1;
            }
            throw error;
        }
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
        }
        else {
            out.ok(tr({ en: `Ready: ${ready.join(", ")}`, es: `Listos: ${ready.join(", ")}` }));
        }
        out.hint(tr({ en: "Ctrl+C to stop. Requests are logged below.", es: "Ctrl+C para parar. Las peticiones aparecen abajo." }));
        out.line();
        if (flagBool(flags, "open"))
            void openUrl(dashboardUrl(config));
        await new Promise((resolve) => {
            const stop = () => {
                process.off("SIGINT", stop);
                process.off("SIGTERM", stop);
                resolve();
            };
            process.on("SIGINT", stop);
            process.on("SIGTERM", stop);
        });
        await gateway.close();
        if (daemon)
            await rm(paths.pid, { force: true });
        out.line(tr({ en: "\nfreevibe stopped.", es: "\nfreevibe se ha parado." }));
        return 0;
    },
};
export const startCommand = {
    name: "start",
    summary: { en: "Start the gateway in the background", es: "Arranca el gateway en segundo plano" },
    usage: "freevibe start [--port 4141] [--open]",
    run: async ({ flags }) => {
        const runtime = await loadRuntime();
        const config = withPort(runtime.config, flagString(flags, "port"));
        const existing = await probeGateway(config);
        if (existing) {
            out.ok(tr({ en: `Already running (v${existing}).`, es: `Ya está funcionando (v${existing}).` }));
            printConnectionInfo(config, false);
            return 0;
        }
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
            if (await probeGateway(config)) {
                out.ok(tr({ en: "freevibe is running in the background.", es: "freevibe está funcionando en segundo plano." }));
                printConnectionInfo(config, false);
                out.hint(tr({ en: `Stop it with: freevibe stop · Log: ${paths.log}`, es: `Para pararlo: freevibe stop · Registro: ${paths.log}` }));
                if (flagBool(flags, "open"))
                    void openUrl(dashboardUrl(config));
                return 0;
            }
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        out.fail(tr({ en: `It did not start. Check the log: ${paths.log}`, es: `No ha arrancado. Revisa el registro: ${paths.log}` }));
        return 1;
    },
};
export const stopCommand = {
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
            out.info(running
                ? tr({ en: "A gateway is running in a terminal: press Ctrl+C there.", es: "Hay un gateway en una terminal: pulsa Ctrl+C allí." })
                : tr({ en: "freevibe is not running.", es: "freevibe no está funcionando." }));
            return 0;
        }
        try {
            process.kill(pid, "SIGTERM");
        }
        catch {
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
function formatWait(ms) {
    const seconds = Math.ceil(ms / 1000);
    if (seconds < 90)
        return `${seconds}s`;
    const minutes = Math.ceil(seconds / 60);
    return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}
export const statusCommand = {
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
        }
        else {
            out.ok(tr({ en: `Gateway: running (v${version}) at ${dashboardUrl(live)}`, es: `Gateway: funcionando (v${version}) en ${dashboardUrl(live)}` }));
        }
        out.line();
        let status;
        if (version) {
            try {
                const response = await fetch(`${dashboardUrl(live)}api/status`, {
                    headers: { authorization: `Bearer ${runtime.config.token}` },
                    signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
                });
                if (response.ok)
                    status = (await response.json());
            }
            catch {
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
export const tokenCommand = {
    name: "token",
    summary: { en: "Print the base URL and API key for any OpenAI-compatible tool", es: "Muestra la URL base y la API key para cualquier herramienta compatible con OpenAI" },
    usage: "freevibe token",
    run: async () => {
        const runtime = await loadRuntime();
        out.title(tr({ en: "Connect any OpenAI-compatible tool", es: "Conecta cualquier herramienta compatible con OpenAI" }));
        printConnectionInfo(runtime.config, true);
        out.line();
        out.hint(tr({
            en: "This key only works on your computer, against the local gateway. It is not a provider key.",
            es: "Esta clave solo funciona en tu ordenador, contra el gateway local. No es la clave de ningún proveedor.",
        }));
        return 0;
    },
};
