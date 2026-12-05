import type { Localized } from "../../catalog/schema.js";
import { shellArg } from "../formats/block.js";
import { parseJsonObject, renderJson, stringifyJson, type JsonObject } from "../formats/json.js";
import { parseYaml, renderYaml, yamlIsUnset, yamlSet, yamlValue } from "../formats/yaml.js";
import { joinFor, userHome } from "../paths.js";
import { LITERAL_TOKEN_NOTE, plannedFile } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES, type Plan, type PlanContext, type PlannedFile, type Target } from "../types.js";

function paths(ctx: PlanContext): { conf: string; metadata: string } {
  const home = userHome(ctx);
  return { conf: joinFor(ctx, home, ".aider.conf.yml"), metadata: joinFor(ctx, home, ".aider.model.metadata.json") };
}

/** Aider has one OpenAI endpoint, so these three keys are its "default": they move together. */
function settings(ctx: PlanContext): Readonly<Record<string, string>> {
  return { model: `openai/${ctx.alias}`, "openai-api-base": ctx.baseUrl, "openai-api-key": ctx.token };
}

function metadata(): JsonObject {
  return Object.fromEntries(
    MODEL_ALIASES.map((alias) => [
      `openai/${alias}`,
      {
        max_tokens: MAX_OUTPUT_TOKENS,
        max_input_tokens: CONTEXT_WINDOW,
        max_output_tokens: MAX_OUTPUT_TOKENS,
        input_cost_per_token: 0,
        output_cost_per_token: 0,
        litellm_provider: "openai",
        mode: "chat",
      },
    ]),
  );
}

function runWithFlags(ctx: PlanContext): string {
  return `aider --model openai/${ctx.alias} --openai-api-base ${shellArg(ctx.baseUrl)} --openai-api-key ${shellArg(ctx.token)} --model-metadata-file ${shellArg(paths(ctx).metadata)}`;
}

function metadataFile(ctx: PlanContext, path: string, before: string | undefined): { file?: PlannedFile; problem?: Localized } {
  const parsed = parseJsonObject(before, path);
  if (!parsed.ok) return { problem: parsed.problem };
  return { file: plannedFile(ctx, path, before, renderJson(before, parsed, { ...parsed.value, ...metadata() })) };
}

function planAider(ctx: PlanContext, files: ReadonlyMap<string, string | undefined>): Plan {
  const { conf, metadata: metadataPath } = paths(ctx);
  const confBefore = files.get(conf);
  const wanted = settings(ctx);
  const snippetText = Object.entries({ ...wanted, "model-metadata-file": metadataPath }).map(([key, value]) => `${key}: ${value}`).join("\n");
  const snippet = { path: conf, language: "yaml" as const, text: snippetText };
  const parsed = parseYaml(confBefore, conf);
  if (!parsed.ok) return { status: "print-only", files: [], snippet, env: [], run: runWithFlags(ctx), notes: [parsed.problem] };

  const { doc } = parsed;
  const conflicting = Object.entries(wanted).some(([key, value]) => {
    const current = yamlValue(doc, [key]);
    return current !== undefined && current !== null && current !== value;
  });
  const writeConf = !conflicting || ctx.makeDefault;
  // Point aider at our metadata file unless the user already has one of their own.
  const metadataKey = yamlIsUnset(doc, ["model-metadata-file"]) ? { "model-metadata-file": metadataPath } : {};
  const changed = writeConf ? Object.entries({ ...wanted, ...metadataKey }).map(([key, value]) => yamlSet(doc, [key], value)).some(Boolean) : false;
  const meta = metadataFile(ctx, metadataPath, files.get(metadataPath));
  const confFiles = writeConf ? [plannedFile(ctx, conf, confBefore, renderYaml(confBefore, doc, changed))] : [];
  const keptNote: Localized = {
    en: "Your aider settings already point somewhere else, so ~/.aider.conf.yml was left alone (re-run with --default to switch it). Start aider with the flags shown above instead.",
    es: "Tu configuración de aider ya apunta a otro sitio, así que ~/.aider.conf.yml no se ha tocado (vuelve a ejecutarlo con --default para cambiarla). Arranca aider con las opciones de arriba.",
  };
  return {
    status: "writes",
    files: [...confFiles, ...(meta.file ? [meta.file] : [])],
    snippet,
    env: [],
    run: writeConf ? "aider" : runWithFlags(ctx),
    notes: [
      ...(writeConf ? [LITERAL_TOKEN_NOTE] : [keptNote]),
      ...(meta.problem ? [meta.problem, { en: `Context sizes to add by hand:\n${stringifyJson(metadata())}`, es: `Tamaños de contexto para añadir a mano:\n${stringifyJson(metadata())}` }] : []),
      {
        en: "Aider edits files through plain text, not tool calls, so it copes well with smaller free models.",
        es: "Aider edita archivos con texto, sin llamadas a herramientas, así que funciona bien con modelos gratis pequeños.",
      },
    ],
  };
}

export const aiderTarget: Target = {
  id: "aider",
  name: "Aider",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: false,
  executables: ["aider"],
  knownPaths: () => [],
  inputs: (ctx) => Object.values(paths(ctx)),
  plan: planAider,
};
