import { arrayAt, childObject, isUnset, upsertBy, type JsonObject } from "../formats/json.js";
import { joinFor, userHome } from "../paths.js";
import type { Localized } from "../../catalog/schema.js";
import { chooseDefault, defaultState, jsonPlan, modelLabel, tokenEnv } from "../plan.js";
import { isModelAlias, MODEL_ALIASES, TOKEN_ENV, type PlanContext, type Target } from "../types.js";

function configPath(ctx: PlanContext): string {
  return joinFor(ctx, userHome(ctx), ".qwen", "settings.json");
}

function entries(ctx: PlanContext): JsonObject[] {
  return MODEL_ALIASES.map((alias) => ({
    id: alias,
    name: modelLabel(alias),
    baseUrl: ctx.baseUrl,
    description: "freevibe local gateway",
    envKey: TOKEN_ENV,
  }));
}

/** No default yet: no model chosen and no other sign-in method selected. */
function hasNoDefault(current: JsonObject): boolean {
  const selected = childObject(childObject(current, "security"), "auth").selectedType;
  return isUnset(childObject(current, "model"), "name") && (selected === undefined || selected === "openai");
}

/** The alias when the selected model is one of freevibe's (OpenAI-compatible sign-in plus a freevibe model id). */
function ourAlias(current: JsonObject): string | undefined {
  const selected = childObject(childObject(current, "security"), "auth").selectedType;
  const name = childObject(current, "model").name;
  return selected === "openai" && typeof name === "string" && isModelAlias(name) ? name : undefined;
}

function merge(ctx: PlanContext, current: JsonObject): { value: JsonObject; notes: readonly Localized[] } {
  const providers = childObject(current, "modelProviders");
  const openai = entries(ctx).reduce<readonly unknown[]>((list, entry) => upsertBy(list, "name", entry.name, entry), arrayAt(providers, "openai"));
  const choice = chooseDefault(ctx, defaultState(hasNoDefault(current), ourAlias(current)));
  const setDefault = choice.set;
  const security = childObject(current, "security");
  const value: JsonObject = {
    ...current,
    modelProviders: { ...providers, openai },
    ...(setDefault
      ? {
          security: { ...security, auth: { ...childObject(security, "auth"), selectedType: "openai" } },
          model: { ...childObject(current, "model"), name: ctx.alias },
        }
      : {}),
  };
  return { value, notes: choice.notes };
}

export const qwenCodeTarget: Target = {
  id: "qwen-code",
  name: "Qwen Code",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: true,
  executables: ["qwen"],
  knownPaths: () => [],
  inputs: (ctx) => [configPath(ctx)],
  plan: (ctx, files) => {
    const path = configPath(ctx);
    return jsonPlan({
      ctx,
      path,
      before: files.get(path),
      merge: (current) => merge(ctx, current),
      snippet: { modelProviders: { openai: entries(ctx) }, security: { auth: { selectedType: "openai" } }, model: { name: ctx.alias } },
      env: tokenEnv(ctx),
      run: "qwen",
      runHint: { en: `with this model: qwen --model ${ctx.alias}`, es: `con este modelo: qwen --model ${ctx.alias}` },
      notes: [
        {
          en: `Qwen Code reads the key from ${TOKEN_ENV}, so set that variable before starting it.`,
          es: `Qwen Code lee la clave de ${TOKEN_ENV}, así que define esa variable antes de arrancarlo.`,
        },
      ],
    });
  },
};
