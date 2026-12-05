import { shellArg } from "../formats/block.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS } from "../types.js";
/** Cline stores providers in a file with no public schema, so its own CLI does the writing. */
export function clineAuthCommand(ctx) {
    return `cline auth -p openai-compatible -k ${shellArg(ctx.token)} -m ${ctx.alias} -b ${shellArg(ctx.baseUrl)}`;
}
export function clineSteps(ctx) {
    return [
        {
            en: `Extension: Cline settings (gear) → API Provider "OpenAI Compatible" → Base URL ${ctx.baseUrl}, API Key ${ctx.token}, Model ID ${ctx.alias}.`,
            es: `Extensión: ajustes de Cline (engranaje) → API Provider "OpenAI Compatible" → Base URL ${ctx.baseUrl}, API Key ${ctx.token}, Model ID ${ctx.alias}.`,
        },
        {
            en: `In Model Configuration set Context Window ${CONTEXT_WINDOW} and Max Output Tokens ${MAX_OUTPUT_TOKENS}; leave Image Support and Computer Use off.`,
            es: `En Model Configuration pon Context Window ${CONTEXT_WINDOW} y Max Output Tokens ${MAX_OUTPUT_TOKENS}; deja desactivados Image Support y Computer Use.`,
        },
        {
            en: "Cline CLI: run the `cline auth ...` command shown here once. The IDE, CLI and SDK share the same settings.",
            es: "Cline CLI: ejecuta una vez el comando `cline auth ...` que se muestra aquí. El IDE, la CLI y el SDK comparten la misma configuración.",
        },
    ];
}
export const clineTarget = {
    id: "cline",
    name: "Cline",
    kind: "extension",
    mode: "print-only",
    verifiedEndToEnd: false,
    executables: ["cline"],
    knownPaths: () => [],
    extensionIds: ["saoudrizwan.claude-dev"],
    inputs: () => [],
    plan: (ctx) => ({
        status: "print-only",
        files: [],
        snippet: { language: "bash", text: clineAuthCommand(ctx) },
        env: [],
        run: "cline",
        notes: clineSteps(ctx),
    }),
};
