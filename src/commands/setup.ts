import { totalmem } from "node:os";
import type { Catalog, Provider } from "../catalog/schema.js";
import { updateConfig } from "../lib/config.js";
import { tr } from "../lib/lang.js";
import { loadRuntime, type Runtime } from "../lib/runtime.js";
import { c, choose, isInteractive, out } from "../lib/term.js";
import {
  catalogEntryFor,
  fitsInMemory,
  listOllamaModels,
  pickDefaultLocalModel,
  recommendLocalModel,
  type OllamaModel,
} from "../providers/ollama.js";
import { onboardProvider, printNonInteractiveHelp, printProviderIntro, terminalPrompter, type Prompter } from "../providers/onboard.js";
import { byRank, findProvider, isKeyless, needsSetup, readyProviders } from "../providers/readiness.js";
import { flagString, type Command, type Flags } from "./types.js";

/** `--provider groq`, `--provider=groq`. The CLI parser leaves the value of `--provider x` as a positional. */
export function providerArg(flags: Flags, args: readonly string[]): string | undefined {
  const value = flagString(flags, "provider");
  if (value) return value;
  return flags.provider === true ? args[0] : undefined;
}

function ollamaInstallHint(catalog: Catalog): string {
  const tool = catalog.tools.find((item) => item.id === "ollama");
  return tool?.install ?? tool?.url ?? "https://ollama.com/download";
}

function localModelLabel(model: OllamaModel, catalog: Catalog, totalMemBytes: number): string {
  const entry = catalogEntryFor(model.name, catalog.localModels);
  const size = model.parameterSize ? c.gray(` ${model.parameterSize}`) : "";
  if (!entry) return `${model.name}${size}`;
  const note = fitsInMemory(entry, totalMemBytes)
    ? c.gray(` · ${tr(entry.bestFor)}`)
    : c.yellow(tr({ en: ` · needs ${entry.minMemoryGb} GB RAM`, es: ` · necesita ${entry.minMemoryGb} GB de RAM` }));
  return `${model.name}${size}${note}`;
}

/** Step 1: pick the Ollama model used by `freevibe/local`. Never fails the wizard. */
async function setupLocal(runtime: Runtime): Promise<void> {
  const { catalog, config } = runtime;
  const status = await listOllamaModels();
  if (!status.running) {
    out.info(tr({ en: `Optional: install Ollama to also run models on your computer: ${ollamaInstallHint(catalog)}`, es: `Opcional: instala Ollama para usar también modelos en tu ordenador: ${ollamaInstallHint(catalog)}` }));
    return;
  }
  const memory = totalmem();
  const recommended = recommendLocalModel(catalog.localModels, memory);
  if (status.models.length === 0) {
    out.info(tr({ en: "Ollama is running but has no models yet.", es: "Ollama está funcionando pero aún no tiene modelos." }));
    if (recommended) out.hint(tr({ en: `For your computer: ollama pull ${recommended.id}`, es: `Para tu ordenador: ollama pull ${recommended.id}` }));
    return;
  }
  out.ok(tr({ en: `Ollama is running with ${status.models.length} model(s).`, es: `Ollama está funcionando con ${status.models.length} modelo(s).` }));
  const names = status.models.map((model) => model.name);
  const preselected = pickDefaultLocalModel(names, catalog.localModels, memory, config.localModel);
  const labels = [
    ...status.models.map((model) => localModelLabel(model, catalog, memory)),
    c.gray(tr({ en: "Don't use a local model", es: "No usar un modelo local" })),
  ];
  const picked = await choose(tr({ en: "Which local model should freevibe/local use?", es: "¿Qué modelo local quieres para freevibe/local?" }), labels, preselected);
  const localModel = names[picked];
  if (!localModel) {
    out.hint(tr({ en: "No local model selected.", es: "Sin modelo local." }));
    return;
  }
  await updateConfig({ localModel });
  out.ok(tr({ en: `Local model: ${localModel}`, es: `Modelo local: ${localModel}` }));
}

/** Step 2: one cloud provider, asking first whether to set it up. */
async function offerProvider(provider: Provider, runtime: Runtime, prompter: Prompter): Promise<void> {
  out.line();
  printProviderIntro(provider);
  const question = provider.keyOptional
    ? tr({ en: `${provider.name} works without a key. Add one for higher limits?`, es: `${provider.name} funciona sin clave. ¿Añades una para tener límites más altos?` })
    : tr({ en: `Set up ${provider.name} now?`, es: `¿Configuramos ${provider.name} ahora?` });
  if (!(await prompter.confirm(question, !provider.keyOptional))) return;
  await onboardProvider(provider, { config: runtime.config, prompter });
}

/** Providers that work with no key at all: nothing to ask, just say they are ready. */
function printKeyless(runtime: Runtime): void {
  const keyless = byRank(runtime.catalog.providers).filter((provider) => provider.kind === "cloud" && isKeyless(provider) && !runtime.config.disabledProviders.includes(provider.id));
  if (keyless.length === 0) return;
  out.ok(tr({ en: `Ready, no key needed: ${keyless.map((p) => p.name).join(", ")}`, es: `Listos, sin clave: ${keyless.map((p) => p.name).join(", ")}` }));
}

function printSummary(runtime: Runtime): void {
  const ready = readyProviders(runtime);
  out.title(tr({ en: "All set", es: "Listo" }));
  if (ready.length === 0) {
    out.warn(tr({ en: "No provider is ready yet. Run freevibe setup again whenever you have a key.", es: "Aún no hay ningún proveedor listo. Vuelve a ejecutar freevibe setup cuando tengas una clave." }));
    return;
  }
  out.ok(tr({ en: `Ready: ${ready.map((provider) => provider.name).join(", ")}`, es: `Listos: ${ready.map((provider) => provider.name).join(", ")}` }));
  out.line();
  out.line(`  ${c.bold(tr({ en: "Next steps", es: "Siguientes pasos" }))}`);
  out.line(`    ${c.cyan("freevibe start")}              ${tr({ en: "start the local gateway", es: "arranca el gateway local" })}`);
  out.line(`    ${c.cyan("freevibe ide")}                ${tr({ en: "set up a free editor wired to it", es: "prepara un editor gratis conectado a él" })}`);
  out.line(`    ${c.cyan("freevibe configure <tool>")}   ${tr({ en: "connect a coding agent (opencode, aider, …)", es: "conecta un agente (opencode, aider, …)" })}`);
}

async function runSetup(only: string | undefined): Promise<number> {
  const runtime = await loadRuntime();
  const single = only ? findProvider(runtime, only) : undefined;
  if (only && !single) {
    out.error(tr({ en: `unknown provider "${only}". See: freevibe tools apis`, es: `proveedor desconocido "${only}". Mira: freevibe tools apis` }));
    return 2;
  }
  if (single && isKeyless(single)) {
    out.ok(tr({ en: `${single.name} works without a key: nothing to set up.`, es: `${single.name} funciona sin clave: no hay nada que configurar.` }));
    return 0;
  }
  const pending = single ? [single] : byRank(runtime.catalog.providers).filter((provider) => needsSetup(provider, runtime));
  if (!isInteractive()) {
    printNonInteractiveHelp(pending.length > 0 ? pending : byRank(runtime.catalog.providers));
    return 1;
  }

  out.title(tr({ en: "Welcome to freevibe", es: "Bienvenido a freevibe" }));
  out.line(`  ${tr({ en: "Let's get you free AI for coding. Every step is optional; press Enter to accept the default.", es: "Vamos a conseguirte IA gratis para programar. Todos los pasos son opcionales; pulsa Enter para aceptar lo propuesto." })}`);
  if (!single) {
    out.title(tr({ en: "1. Models on your computer", es: "1. Modelos en tu ordenador" }));
    await setupLocal(runtime);
    out.title(tr({ en: "2. Free cloud providers", es: "2. Proveedores gratis en la nube" }));
    printKeyless(runtime);
    if (pending.length === 0) out.ok(tr({ en: "Every provider is already set up.", es: "Ya tienes todos los proveedores configurados." }));
  }
  if (single && single.kind === "local") {
    await setupLocal(runtime);
  } else {
    for (const provider of pending) await offerProvider(provider, runtime, terminalPrompter);
  }
  printSummary(await loadRuntime());
  return 0;
}

export const setupCommand: Command = {
  name: "setup",
  summary: { en: "Set up free AI providers step by step", es: "Configura paso a paso los proveedores de IA gratis" },
  usage: "freevibe setup [--provider <id>]",
  run: async ({ args, flags }) => runSetup(providerArg(flags, args)),
};
