import { childObject, isUnset, type JsonObject } from "../formats/json.js";
import { appData, joinFor, xdgConfigHome } from "../paths.js";
import type { Localized } from "../../catalog/schema.js";
import { chooseDefault, defaultState, jsonPlan, modelLabel, tokenEnv } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES, TOKEN_ENV, type PlanContext, type Target } from "../types.js";

/** Zed derives the env var from the provider id: "freevibe" → FREEVIBE_API_KEY. */
const PROVIDER_ID = "freevibe";

function configPath(ctx: PlanContext): string {
  return ctx.platform === "win32" ? joinFor(ctx, appData(ctx), "Zed", "settings.json") : joinFor(ctx, xdgConfigHome(ctx), "zed", "settings.json");
}

function provider(ctx: PlanContext): JsonObject {
  return {
    api_url: ctx.baseUrl,
    available_models: MODEL_ALIASES.map((alias) => ({
      name: alias,
      display_name: modelLabel(alias),
      max_tokens: CONTEXT_WINDOW,
      max_output_tokens: MAX_OUTPUT_TOKENS,
      // The gateway forwards max_tokens; Zed's default would send max_completion_tokens.
      capabilities: { tools: true, images: false, parallel_tool_calls: false, prompt_cache_key: false, chat_completions: true, max_tokens_parameter: true },
    })),
  };
}

function merge(ctx: PlanContext, current: JsonObject): { value: JsonObject; notes: readonly Localized[] } {
  const languageModels = childObject(current, "language_models");
  const compatible = childObject(languageModels, "openai_compatible");
  const agent = childObject(current, "agent");
  const currentDefault = childObject(agent, "default_model");
  const ours = currentDefault.provider === PROVIDER_ID && typeof currentDefault.model === "string" ? currentDefault.model : undefined;
  const choice = chooseDefault(ctx, defaultState(isUnset(agent, "default_model"), ours));
  const setDefault = choice.set;
  const value: JsonObject = {
    ...current,
    language_models: { ...languageModels, openai_compatible: { ...compatible, [PROVIDER_ID]: provider(ctx) } },
    ...(setDefault ? { agent: { ...agent, default_model: { provider: PROVIDER_ID, model: ctx.alias } } } : {}),
  };
  return { value, notes: choice.notes };
}

export const zedTarget: Target = {
  id: "zed",
  name: "Zed",
  kind: "editor",
  mode: "writes",
  verifiedEndToEnd: false,
  executables: ["zed"],
  knownPaths: (ctx) => (ctx.platform === "darwin" ? ["/Applications/Zed.app", joinFor(ctx, ctx.home, "Applications", "Zed.app")] : []),
  inputs: (ctx) => [configPath(ctx)],
  plan: (ctx, files) => {
    const path = configPath(ctx);
    return jsonPlan({
      ctx,
      path,
      before: files.get(path),
      merge: (current) => merge(ctx, current),
      snippet: { language_models: { openai_compatible: { [PROVIDER_ID]: provider(ctx) } }, agent: { default_model: { provider: PROVIDER_ID, model: ctx.alias } } },
      env: tokenEnv(ctx),
      run: "zed",
      runHint: { en: "Agent panel → freevibe", es: "panel Agent → freevibe" },
      notes: [
        {
          en: `Zed reads the key from ${TOKEN_ENV}. If you open Zed from the Dock or Start menu it may not see shell variables: paste the token in Agent Settings → LLM Providers → freevibe instead (it is kept in the system keychain).`,
          es: `Zed lee la clave de ${TOKEN_ENV}. Si abres Zed desde el Dock o el menú Inicio puede que no vea las variables de la terminal: pega el token en Agent Settings → LLM Providers → freevibe (se guarda en el llavero del sistema).`,
        },
      ],
    });
  },
};
