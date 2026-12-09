import type { Localized } from "../catalog/schema.js";
import { tr } from "../lib/lang.js";
import { loadRuntime, type Runtime } from "../lib/runtime.js";
import { c, out } from "../lib/term.js";
import { VERSION } from "../version.js";
import { readyProviders } from "../providers/readiness.js";
import { dashboardUrl, probeGateway } from "./gateway.js";
import type { Command } from "./types.js";
import { commandHint, commandState, writeCommandHint } from "../lib/command-install.js";

interface NextStep {
  command: string;
  what: Localized;
}

/** Key-optional cloud providers can answer before the user adds a key. */
export function isFirstRun(runtime: Runtime): boolean {
  return readyProviders(runtime).length === 0 && !runtime.config.localModel;
}

export function nextSteps(gatewayRunning: boolean): NextStep[] {
  return gatewayRunning
    ? [
        { command: "freevibe web", what: { en: "open the web panel in your browser", es: "abre el panel web en el navegador" } },
        { command: "freevibe ide", what: { en: "open a free editor wired to freevibe", es: "abre un editor gratis conectado a freevibe" } },
        { command: "freevibe configure <tool>", what: { en: "connect a coding agent (opencode, aider, …)", es: "conecta un agente (opencode, aider, …)" } },
        { command: "freevibe status", what: { en: "see providers and today's usage", es: "mira los proveedores y el uso de hoy" } },
      ]
    : [
        { command: "freevibe web", what: { en: "open the web panel in your browser", es: "abre el panel web en el navegador" } },
        { command: "freevibe start", what: { en: "start the local gateway", es: "arranca el gateway local" } },
        { command: "freevibe ide", what: { en: "open a free editor wired to freevibe", es: "abre un editor gratis conectado a freevibe" } },
        { command: "freevibe setup", what: { en: "add more free providers", es: "añade más proveedores gratis" } },
      ];
}

function printSteps(steps: readonly NextStep[]): void {
  const width = Math.max(...steps.map((step) => step.command.length));
  for (const step of steps) out.line(`    ${c.cyan(step.command.padEnd(width))}  ${tr(step.what)}`);
}

function printWelcome(): void {
  out.title(tr({ en: "Welcome to freevibe", es: "Bienvenido a freevibe" }));
  out.line(`  ${tr({ en: "Code with AI for free: freevibe gathers the free AI providers into one local endpoint for your editor and agents.", es: "Programa con IA gratis: freevibe junta los proveedores de IA gratis en un único endpoint local para tu editor y tus agentes." })}`);
  out.line();
  out.line(`  ${tr({ en: "Start here (takes about 5 minutes):", es: "Empieza aquí (unos 5 minutos):" })}`);
  out.line(`    ${c.bold(c.cyan("freevibe setup"))}`);
  out.line();
  out.hint(tr({ en: "Other commands: freevibe help · Check your computer: freevibe doctor", es: "Otros comandos: freevibe help · Revisa tu ordenador: freevibe doctor" }));
}

async function printStatus(runtime: Runtime): Promise<void> {
  const version = await probeGateway(runtime.config);
  const ready = readyProviders(runtime).filter((provider) => provider.kind === "cloud");
  out.title(`freevibe ${c.gray(VERSION)}`);
  if (version) out.ok(tr({ en: `Gateway running at ${dashboardUrl(runtime.config)}`, es: `Gateway funcionando en ${dashboardUrl(runtime.config)}` }));
  else out.warn(tr({ en: "Gateway not running", es: "El gateway no está funcionando" }));
  if (ready.length > 0) out.ok(tr({ en: `Ready: ${ready.map((p) => p.name).join(", ")}`, es: `Listos: ${ready.map((p) => p.name).join(", ")}` }));
  else out.warn(tr({ en: "No cloud provider set up yet", es: "Aún no hay proveedores en la nube configurados" }));
  if (runtime.config.localModel) out.ok(tr({ en: `Local model: ${runtime.config.localModel}`, es: `Modelo local: ${runtime.config.localModel}` }));
  out.line();
  out.line(`  ${c.bold(tr({ en: "Next", es: "Siguiente" }))}`);
  printSteps(nextSteps(version !== undefined));
  out.line();
  out.hint(tr({ en: "All commands: freevibe help", es: "Todos los comandos: freevibe help" }));
}

export const homeCommand: Command = {
  name: "home",
  summary: { en: "Show what to do next", es: "Muestra qué hacer a continuación" },
  usage: "freevibe home",
  run: async () => {
    const runtime = await loadRuntime();
    if (isFirstRun(runtime)) printWelcome();
    else await printStatus(runtime);
    const hint = commandHint(commandState());
    if (hint) writeCommandHint(hint, out, tr);
    return 0;
  },
};
