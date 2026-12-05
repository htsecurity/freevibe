import { parseYaml, renderYaml, yamlBlockedAt, yamlIsUnset, yamlSet, yamlShapeProblem, yamlValue } from "../formats/yaml.js";
import { joinFor, localAppData, userHome } from "../paths.js";
import { chooseDefault, defaultState, plannedFile, tokenEnv } from "../plan.js";
import { CONTEXT_WINDOW, TOKEN_ENV, type Plan, type PlanContext, type Target } from "../types.js";

const PROVIDER_ID = "freevibe";

function configPath(ctx: PlanContext): string {
  const dir = ctx.platform === "win32" ? joinFor(ctx, localAppData(ctx), "hermes") : joinFor(ctx, userHome(ctx), ".hermes");
  return joinFor(ctx, dir, "config.yaml");
}

/** A named custom provider (always added) and the main model block (only when unset, or with --default). */
function sections(ctx: PlanContext): { provider: Record<string, unknown>; model: Record<string, unknown> } {
  return {
    provider: { api: ctx.baseUrl, key_env: TOKEN_ENV, transport: "chat_completions", context_length: CONTEXT_WINDOW },
    model: { default: ctx.alias, provider: "custom", base_url: ctx.baseUrl, key_env: TOKEN_ENV, context_length: CONTEXT_WINDOW },
  };
}

function snippetText(ctx: PlanContext): string {
  const { model } = sections(ctx);
  return [
    "model:",
    ...Object.entries(model).map(([key, value]) => `  ${key}: ${String(value)}`),
    "providers:",
    `  ${PROVIDER_ID}:`,
    ...Object.entries(sections(ctx).provider).map(([key, value]) => `    ${key}: ${String(value)}`),
  ].join("\n");
}

function planHermes(ctx: PlanContext, files: ReadonlyMap<string, string | undefined>): Plan {
  const path = configPath(ctx);
  const before = files.get(path);
  const snippet = { path, language: "yaml" as const, text: snippetText(ctx) };
  const env = tokenEnv(ctx);
  const parsed = parseYaml(before, path);
  if (!parsed.ok) return { status: "print-only", files: [], snippet, env, run: "hermes", notes: [parsed.problem] };
  const { doc } = parsed;
  const blocked = yamlBlockedAt(doc, ["providers", PROVIDER_ID]);
  if (blocked !== undefined) return { status: "print-only", files: [], snippet, env, run: "hermes", notes: [yamlShapeProblem(path, blocked)] };
  const { provider, model } = sections(ctx);
  const currentAlias = yamlValue(doc, ["model", "default"]);
  const ours = yamlValue(doc, ["model", "key_env"]) === TOKEN_ENV && typeof currentAlias === "string" ? currentAlias : undefined;
  const choice = chooseDefault(ctx, defaultState(yamlIsUnset(doc, ["model"]), ours));
  const setDefault = choice.set;
  const changes = [yamlSet(doc, ["providers", PROVIDER_ID], provider), ...(setDefault ? [yamlSet(doc, ["model"], model)] : [])];
  return {
    status: "writes",
    files: [plannedFile(ctx, path, before, renderYaml(before, doc, changes.some(Boolean)))],
    snippet,
    env,
    run: "hermes",
    notes: [
      ...choice.notes,
      ...(setDefault || ours !== undefined ? [] : [{ en: "Switch to freevibe inside Hermes with: hermes model", es: "Cambia a freevibe dentro de Hermes con: hermes model" }]),
      {
        en: "Hermes is a general agent (messaging, scheduling) more than a pure coding agent.",
        es: "Hermes es un agente general (mensajería, tareas programadas) más que un agente de código puro.",
      },
      ...(ctx.platform === "win32"
        ? [{ en: "The native Windows config path of Hermes is not documented; check it if Hermes does not see freevibe.", es: "La ruta de configuración de Hermes en Windows no está documentada; revísala si Hermes no ve freevibe." }]
        : []),
    ],
  };
}

export const hermesTarget: Target = {
  id: "hermes",
  name: "Hermes Agent",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: false,
  executables: ["hermes"],
  knownPaths: () => [],
  inputs: (ctx) => [configPath(ctx)],
  plan: planHermes,
};
