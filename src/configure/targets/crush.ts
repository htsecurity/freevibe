import { brokenBlockProblem, hasBrokenBlock, outsideBlock, shellQuote, splitBlock, upsertBlock } from "../formats/block.js";
import { joinFor, xdgConfigHome } from "../paths.js";
import { chooseDefault, defaultState, LITERAL_TOKEN_NOTE, modelLabel, plannedFile } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES, SMALL_ALIAS, type Plan, type PlanContext, type Target } from "../types.js";

const PROVIDER_ID = "freevibe";
const LARGE_MODEL_LINE = /^\s*model\s+large\b/m;
/** Default-model lines freevibe wrote into its block on an earlier run. */
const OUR_DEFAULT_LINE = /^model (?:large|small) freevibe\/\S+$/gm;
const OUR_LARGE_ALIAS = /^model large freevibe\/(\S+)$/m;

function configPath(ctx: PlanContext): string {
  return joinFor(ctx, xdgConfigHome(ctx), "crush", "crushrc");
}

/** crushrc is a bash script: every value is single-quoted so nothing in it can expand or run. */
export function crushLines(ctx: PlanContext, defaults: readonly string[]): string[] {
  const provider = `provider add ${PROVIDER_ID} --type completions --base-url ${shellQuote(ctx.baseUrl)} --api-key ${shellQuote(ctx.token)}`;
  const models = MODEL_ALIASES.map(
    (alias) => `model add ${PROVIDER_ID}/${alias} --name ${shellQuote(modelLabel(alias))} --context-window ${CONTEXT_WINDOW} --default-max-tokens ${MAX_OUTPUT_TOKENS}`,
  );
  return [provider, ...models, ...defaults];
}

function ourDefaultLines(ctx: PlanContext): string[] {
  return [`model large ${PROVIDER_ID}/${ctx.alias}`, `model small ${PROVIDER_ID}/${SMALL_ALIAS}`];
}

/**
 * The default-model lines for the block. freevibe's default from an earlier run (it lives inside the block)
 * is carried over verbatim unless --default asks for a new one; the user's own `model large` is never replaced.
 */
function defaultLines(ctx: PlanContext, before: string | undefined): { lines: string[]; notes: Plan["notes"]; overridesUser: boolean } {
  const block = before === undefined ? "" : (splitBlock(before).block ?? "");
  const userHasLarge = before !== undefined && LARGE_MODEL_LINE.test(outsideBlock(before));
  const choice = chooseDefault(ctx, defaultState(!userHasLarge && !OUR_LARGE_ALIAS.test(block), OUR_LARGE_ALIAS.exec(block)?.[1]));
  if (choice.set) return { lines: ourDefaultLines(ctx), notes: choice.notes, overridesUser: userHasLarge };
  const carried = block.match(OUR_DEFAULT_LINE) ?? [];
  return { lines: carried, notes: choice.notes, overridesUser: userHasLarge && carried.length > 0 };
}

function planCrush(ctx: PlanContext, files: ReadonlyMap<string, string | undefined>): Plan {
  const path = configPath(ctx);
  const before = files.get(path);
  if (before !== undefined && hasBrokenBlock(before)) {
    const lines = crushLines(ctx, ourDefaultLines(ctx));
    return { status: "print-only", files: [], snippet: { path, language: "bash", text: lines.join("\n") }, env: [], run: "crush", notes: [brokenBlockProblem(path)] };
  }
  const defaults = defaultLines(ctx, before);
  const lines = crushLines(ctx, defaults.lines);
  const after = upsertBlock(before, lines);
  return {
    status: "writes",
    files: [plannedFile(ctx, path, before, after)],
    snippet: { path, language: "bash", text: lines.join("\n") },
    env: [],
    run: "crush",
    runHint: { en: "ctrl+l switches model", es: "ctrl+l cambia de modelo" },
    notes: [
      ...defaults.notes,
      LITERAL_TOKEN_NOTE,
      ...(defaults.overridesUser
        ? [{ en: "crushrc also has your own `model large` line. Crush runs the file top to bottom, so the last `model large` line wins.", es: "crushrc también tiene tu propia línea `model large`. Crush ejecuta el archivo de arriba abajo, así que manda la última línea `model large`." }]
        : []),
    ],
  };
}

export const crushTarget: Target = {
  id: "crush",
  name: "Crush",
  kind: "agent-cli",
  mode: "writes",
  verifiedEndToEnd: true,
  executables: ["crush"],
  knownPaths: () => [],
  inputs: (ctx) => [configPath(ctx)],
  plan: planCrush,
};
