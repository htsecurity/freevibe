import { stringifyJson } from "../formats/json.js";
import { modelLabel } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES } from "../types.js";
/** VS Code: Chat → Manage Language Models → Add Models → Custom Endpoint. */
export function copilotCustomEndpoint(ctx) {
    return stringifyJson([
        {
            name: "freevibe",
            vendor: "customendpoint",
            apiKey: "${input:freevibeApiKey}",
            apiType: "chat-completions",
            models: MODEL_ALIASES.map((alias) => ({
                id: alias,
                name: modelLabel(alias),
                url: `${ctx.baseUrl}/chat/completions`,
                toolCalling: true,
                vision: false,
                maxInputTokens: CONTEXT_WINDOW - MAX_OUTPUT_TOKENS,
                maxOutputTokens: MAX_OUTPUT_TOKENS,
            })),
        },
    ]);
}
export function copilotSteps(ctx) {
    return [
        {
            en: 'In VS Code open the Command Palette and run "Chat: Manage Language Models", then Add Models → Custom Endpoint → API type "Chat Completions".',
            es: 'En VS Code abre la paleta de comandos y ejecuta "Chat: Manage Language Models", luego Add Models → Custom Endpoint → tipo de API "Chat Completions".',
        },
        {
            en: 'VS Code opens chatLanguageModels.json (its folder is not documented, so let VS Code open it). If the file is empty, paste the freevibe JSON. If it already lists endpoints, add only the { "name": "freevibe", ... } object to that list (or put its fields into the entry VS Code just created) and keep every other entry.',
            es: 'VS Code abre chatLanguageModels.json (su carpeta no está documentada, así que deja que VS Code lo abra). Si está vacío, pega el JSON de freevibe. Si ya tiene endpoints, añade a esa lista solo el objeto { "name": "freevibe", ... } (o pon sus campos en la entrada que VS Code acaba de crear) y conserva todas las demás.',
        },
        { en: `When VS Code asks for freevibeApiKey, paste: ${ctx.token}`, es: `Cuando VS Code pida freevibeApiKey, pega: ${ctx.token}` },
        {
            en: 'Without a GitHub sign-in, also set "chat.byokUtilityModelDefault": "Main Agent Model" in settings.json. For the Copilot agent harness set "chat.agentHost.byokModels.enabled": true (experimental).',
            es: 'Sin iniciar sesión en GitHub, pon también "chat.byokUtilityModelDefault": "Main Agent Model" en settings.json. Para el agente de Copilot pon "chat.agentHost.byokModels.enabled": true (experimental).',
        },
        {
            en: "This covers chat and agents. Inline completions still need a GitHub account (Copilot Free).",
            es: "Esto cubre el chat y los agentes. Las sugerencias en línea siguen necesitando una cuenta de GitHub (Copilot Free).",
        },
    ];
}
export const vscodeCopilotTarget = {
    id: "vscode-copilot",
    name: "VS Code + Copilot (Custom Endpoint)",
    kind: "editor",
    mode: "print-only",
    verifiedEndToEnd: false,
    executables: ["code"],
    knownPaths: (ctx) => ctx.platform === "darwin" ? ["/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"] : [],
    inputs: () => [],
    plan: (ctx) => ({
        status: "print-only",
        files: [],
        // No `path`: the header would read "Paste this into chatLanguageModels.json", which sounds like replacing the file.
        snippet: { language: "json", text: copilotCustomEndpoint(ctx) },
        env: [],
        notes: copilotSteps(ctx),
    }),
};
