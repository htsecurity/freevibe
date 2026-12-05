import { stringifyJson } from "../formats/json.js";
import { parseYaml, renderYaml, yamlIsUnset, yamlSet, yamlValue } from "../formats/yaml.js";
import { appData, joinFor, xdgConfigHome } from "../paths.js";
import { chooseDefault, defaultState, plannedFile, tokenEnv } from "../plan.js";
import { CONTEXT_WINDOW, MODEL_ALIASES, TOKEN_ENV, type Plan, type PlanContext, type Target } from "../types.js";

const PROVIDER_ID = "freevibe";

function configDir(ctx: PlanContext): string {
  return ctx.platform === "win32" ? joinFor(ctx, appData(ctx), "Block", "goose", "config") : joinFor(ctx, xdgConfigHome(ctx), "goose");
}

function paths(ctx: PlanContext): { provider: string; config: string } {
  const dir = configDir(ctx);
  return { provider: joinFor(ctx, dir, "custom_providers", `${PROVIDER_ID}.json`), config: joinFor(ctx, dir, "config.yaml") };
}

/** goose's custom provider file. base_url is the FULL chat-completions URL; the key comes from the env. */
function providerFile(ctx: PlanContext): string {
  return stringifyJson({
    name: PROVIDER_ID,
    engine: "openai",
    display_name: "freevibe (local gateway)",
    description: "Free AI models through the local freevibe gateway",
    api_key_env: TOKEN_ENV,
    base_url: `${ctx.baseUrl}/chat/completions`,
    models: MODEL_ALIASES.map((alias) => ({ name: alias, context_limit: CONTEXT_WINDOW })),
    supports_streaming: true,
    requires_auth: true,
  });
}

function planGoose(ctx: PlanContext, files: ReadonlyMap<string, string | undefined>): Plan {
  const { provider, config } = paths(ctx);
  const providerText = providerFile(ctx);
  const configBefore = files.get(config);
  const run = `goose session --provider ${PROVIDER_ID} --model ${ctx.alias}`;
  const env = tokenEnv(ctx);
  // Our own file: it is ours to replace (with a backup when it changed).
  const providerPlanned = plannedFile(ctx, provider, files.get(provider), providerText);
  const parsed = parseYaml(configBefore, config);
  if (!parsed.ok) {
    const untouched = {
      en: `${config} is not valid YAML, so it was left as it is and goose keeps its current default. Start goose with the command shown, which picks freevibe for that session.`,
      es: `${config} no es un YAML válido, así que no se ha tocado y goose mantiene su modelo por defecto. Arranca goose con el comando indicado, que usa freevibe en esa sesión.`,
    };
    return { status: "writes", files: [providerPlanned], snippet: { path: provider, language: "json", text: providerText }, env, run, notes: [untouched] };
  }
  const currentModel = yamlValue(parsed.doc, ["GOOSE_MODEL"]);
  const ours = yamlValue(parsed.doc, ["GOOSE_PROVIDER"]) === PROVIDER_ID && typeof currentModel === "string" ? currentModel : undefined;
  // GOOSE_MODEL alone (with the provider from goose's own default) is still the user's choice.
  const unset = yamlIsUnset(parsed.doc, ["GOOSE_PROVIDER"]) && yamlIsUnset(parsed.doc, ["GOOSE_MODEL"]);
  const choice = chooseDefault(ctx, defaultState(unset, ours));
  const setDefault = choice.set;
  const changed = setDefault ? [yamlSet(parsed.doc, ["GOOSE_PROVIDER"], PROVIDER_ID), yamlSet(parsed.doc, ["GOOSE_MODEL"], ctx.alias)].some(Boolean) : false;
  const configFiles = setDefault ? [plannedFile(ctx, config, configBefore, renderYaml(configBefore, parsed.doc, changed))] : [];
  return {
    status: "writes",
    files: [providerPlanned, ...configFiles],
    snippet: { path: provider, language: "json", text: providerText },
    env,
    run: setDefault || ours !== undefined ? "goose session" : run,
    notes: [
      ...choice.notes,
      {
        en: `goose ignores API keys written in config.yaml, so it reads the token from ${TOKEN_ENV}.`,
        es: `goose ignora las claves escritas en config.yaml, así que lee el token de ${TOKEN_ENV}.`,
      },
    ],
  };
}

export const gooseTarget: Target = {
  id: "goose",
  name: "goose",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: false,
  executables: ["goose"],
  knownPaths: (ctx) => (ctx.platform === "darwin" ? ["/Applications/Goose.app"] : []),
  inputs: (ctx) => Object.values(paths(ctx)),
  plan: planGoose,
};
