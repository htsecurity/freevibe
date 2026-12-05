import type { Catalog, Provider } from "../catalog/schema.js";
import { providerEnvNames } from "../gateway/targets.js";
import { maskSecret, type ResolvedKey } from "../lib/keys.js";
import { tr } from "../lib/lang.js";
import { loadRuntime } from "../lib/runtime.js";
import { c, isInteractive, out, table } from "../lib/term.js";
import { onboardProvider, printNonInteractiveHelp, printProviderIntro, removeProviderValues } from "../providers/onboard.js";
import { byRank, findProvider, isKeyless } from "../providers/readiness.js";
import type { Command } from "./types.js";

export interface KeyRow {
  provider: string;
  envName: string;
  masked: string | undefined;
  source: ResolvedKey["source"] | undefined;
  /** The provider works without this key (it only raises the limits). */
  optional: boolean;
}

/** One row per variable each provider needs, with the value masked. Pure. */
export function keyRows(catalog: Catalog, keys: Readonly<Record<string, ResolvedKey>>): KeyRow[] {
  return byRank(catalog.providers).flatMap((provider) =>
    providerEnvNames(provider).map((envName) => {
      const key = keys[envName];
      const secret = envName === provider.keyEnv || provider.extraEnv.some((extra) => extra.name === envName && extra.secret);
      return {
        provider: provider.name,
        envName,
        masked: key ? (secret ? maskSecret(key.value) : key.value) : undefined,
        source: key?.source,
        optional: envName === provider.keyEnv && provider.keyOptional,
      };
    }),
  );
}

function sourceLabel(source: KeyRow["source"]): string {
  if (source === "env") return tr({ en: "environment", es: "entorno" });
  if (source === "file") return "~/.freevibe/keys.env";
  return "";
}

async function listKeys(): Promise<number> {
  const runtime = await loadRuntime();
  const rows = keyRows(runtime.catalog, runtime.keys);
  out.title(tr({ en: "Provider keys", es: "Claves de proveedores" }));
  if (rows.length === 0) {
    out.info(tr({ en: "No provider in the catalog needs a key.", es: "Ningún proveedor del catálogo necesita clave." }));
    return 0;
  }
  const header = [tr({ en: "Provider", es: "Proveedor" }), tr({ en: "Variable", es: "Variable" }), tr({ en: "Value", es: "Valor" }), tr({ en: "From", es: "Origen" })].map((cell) => c.gray(cell));
  const body = rows.map((row) => [
    c.bold(row.provider),
    row.envName,
    row.masked
      ? c.green(row.masked)
      : c.gray(row.optional ? tr({ en: "not set (optional, works without)", es: "sin definir (opcional, funciona sin ella)" }) : tr({ en: "not set", es: "sin definir" })),
    c.gray(sourceLabel(row.source)),
  ]);
  out.line(table([header, ...body]));
  const keyless = byRank(runtime.catalog.providers).filter(isKeyless);
  if (keyless.length > 0) out.ok(tr({ en: `No key needed: ${keyless.map((p) => p.name).join(", ")}`, es: `Sin clave: ${keyless.map((p) => p.name).join(", ")}` }));
  out.line();
  out.hint(tr({ en: "Add one: freevibe keys add <provider> · Remove: freevibe keys remove <provider>", es: "Añadir: freevibe keys add <proveedor> · Quitar: freevibe keys remove <proveedor>" }));
  return 0;
}

function unknownProvider(id: string | undefined, catalog: Catalog): number {
  out.error(
    id
      ? tr({ en: `unknown provider "${id}".`, es: `proveedor desconocido "${id}".` })
      : tr({ en: "say which provider, e.g. freevibe keys add <provider>.", es: "indica el proveedor, p. ej. freevibe keys add <proveedor>." }),
  );
  out.hint(`${tr({ en: "Providers:", es: "Proveedores:" })} ${byRank(catalog.providers).map((provider) => provider.id).join(", ")}`);
  return 2;
}

async function addKey(id: string | undefined): Promise<number> {
  const runtime = await loadRuntime();
  const provider = id ? findProvider(runtime, id) : undefined;
  if (!provider) return unknownProvider(id, runtime.catalog);
  if (!provider.keyEnv && provider.keyOptional) {
    out.info(tr({ en: `${provider.name} works without a key: nothing to add.`, es: `${provider.name} funciona sin clave: no hay nada que añadir.` }));
    return 0;
  }
  if (!provider.keyEnv) {
    out.info(tr({ en: `${provider.name} runs on your computer and needs no key. Pick its model with: freevibe setup`, es: `${provider.name} funciona en tu ordenador y no necesita clave. Elige su modelo con: freevibe setup` }));
    return 0;
  }
  if (!isInteractive()) {
    printNonInteractiveHelp([provider]);
    return 1;
  }
  out.line();
  printProviderIntro(provider);
  const outcome = await onboardProvider(provider, { config: runtime.config });
  return outcome === "skipped" ? 1 : 0;
}

function printRemoved(provider: Provider, removed: readonly string[], fromEnv: readonly string[]): void {
  if (removed.length > 0) {
    out.ok(tr({ en: `Removed ${removed.join(", ")} from ~/.freevibe/keys.env.`, es: `Quitado ${removed.join(", ")} de ~/.freevibe/keys.env.` }));
  } else {
    out.info(tr({ en: `${provider.name} had nothing saved in ~/.freevibe/keys.env.`, es: `${provider.name} no tenía nada guardado en ~/.freevibe/keys.env.` }));
  }
  if (fromEnv.length > 0) {
    out.warn(
      tr({
        en: `${fromEnv.join(", ")} is still set as an environment variable, so freevibe keeps using it. Remove it from your shell profile or secret manager yourself.`,
        es: `${fromEnv.join(", ")} sigue definida como variable de entorno, así que freevibe la sigue usando. Quítala tú de tu perfil de la terminal o de tu gestor de secretos.`,
      }),
    );
  }
}

async function removeKey(id: string | undefined): Promise<number> {
  const runtime = await loadRuntime();
  const provider = id ? findProvider(runtime, id) : undefined;
  if (!provider) return unknownProvider(id, runtime.catalog);
  const { removed, fromEnv } = await removeProviderValues(provider);
  printRemoved(provider, removed, fromEnv);
  return 0;
}

export const keysCommand: Command = {
  name: "keys",
  summary: { en: "List, add or remove provider keys", es: "Lista, añade o quita claves de proveedores" },
  usage: "freevibe keys [list | add <provider> | remove <provider>]",
  run: async ({ args }) => {
    const [action = "list", id] = args;
    if (action === "list" || action === "ls") return listKeys();
    if (action === "add" || action === "set") return addKey(id);
    if (action === "remove" || action === "rm" || action === "delete") return removeKey(id);
    out.error(tr({ en: `unknown action "${action}". Use: list, add or remove.`, es: `acción desconocida "${action}". Usa: list, add o remove.` }));
    return 2;
  },
};
