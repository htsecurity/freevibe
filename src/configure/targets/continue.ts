import { stringify } from "yaml";
import { parseYaml, renderYaml, yamlBlockedAt, yamlIsUnset, yamlSet, yamlShapeProblem, yamlUpsert } from "../formats/yaml.js";
import { joinFor, userHome } from "../paths.js";
import { LITERAL_TOKEN_NOTE, modelLabel, plannedFile } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES, type ModelAlias, type Plan, type PlanContext, type Target } from "../types.js";

function configPath(ctx: PlanContext): string {
  return joinFor(ctx, userHome(ctx), ".continue", "config.yaml");
}

function modelEntry(ctx: PlanContext, alias: ModelAlias): Record<string, unknown> {
  return {
    name: modelLabel(alias),
    provider: "openai",
    model: alias,
    apiBase: ctx.baseUrl,
    apiKey: ctx.token,
    roles: ["chat", "edit", "apply", "summarize"],
    capabilities: ["tool_use"],
    defaultCompletionOptions: { contextLength: CONTEXT_WINDOW, maxTokens: MAX_OUTPUT_TOKENS },
  };
}

/** The chosen alias goes first: Continue picks the first chat model when nothing else is selected. */
function orderedAliases(ctx: PlanContext): ModelAlias[] {
  return [ctx.alias, ...MODEL_ALIASES.filter((alias) => alias !== ctx.alias)];
}

function planContinue(ctx: PlanContext, files: ReadonlyMap<string, string | undefined>): Plan {
  const path = configPath(ctx);
  const before = files.get(path);
  const models = orderedAliases(ctx).map((alias) => modelEntry(ctx, alias));
  const snippet = { path, language: "yaml" as const, text: stringify({ models }) };
  const unmaintained = {
    en: "Continue is no longer maintained (final release June 2026). It still works, but Kilo Code is the recommended extension: freevibe ide --extension kilo",
    es: "Continue ya no se mantiene (última versión en junio de 2026). Sigue funcionando, pero la extensión recomendada es Kilo Code: freevibe ide --extension kilo",
  };
  const parsed = parseYaml(before, path);
  if (!parsed.ok) return { status: "print-only", files: [], snippet, env: [], run: "cn", notes: [parsed.problem, unmaintained] };
  const { doc } = parsed;
  const blocked = yamlBlockedAt(doc, ["models"], "sequence");
  if (blocked !== undefined) return { status: "print-only", files: [], snippet, env: [], run: "cn", notes: [yamlShapeProblem(path, blocked), unmaintained] };
  const header = [
    yamlIsUnset(doc, ["name"]) ? yamlSet(doc, ["name"], "freevibe") : false,
    yamlIsUnset(doc, ["version"]) ? yamlSet(doc, ["version"], "0.0.1") : false,
    yamlIsUnset(doc, ["schema"]) ? yamlSet(doc, ["schema"], "v1") : false,
  ];
  const changes = [...header, ...models.map((model) => yamlUpsert(doc, ["models"], "name", model))];
  return {
    status: "writes",
    files: [plannedFile(ctx, path, before, renderYaml(before, doc, changes.some(Boolean)))],
    snippet,
    env: [],
    run: "cn",
    notes: [
      { en: "In VS Code or JetBrains, open the Continue panel and pick \"freevibe coder\".", es: "En VS Code o JetBrains, abre el panel de Continue y elige \"freevibe coder\"." },
      unmaintained,
      LITERAL_TOKEN_NOTE,
    ],
  };
}

export const continueTarget: Target = {
  id: "continue",
  name: "Continue",
  kind: "extension",
  mode: "writes",
  verifiedEndToEnd: false,
  executables: ["cn"],
  knownPaths: () => [],
  extensionIds: ["continue.continue"],
  inputs: (ctx) => [configPath(ctx)],
  plan: planContinue,
};
