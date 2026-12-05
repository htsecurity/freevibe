export const SHELLS = ["posix", "fish", "powershell"];
export function isShellKind(value) {
    return SHELLS.includes(value);
}
function singleQuoted(value) {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}
function fishQuoted(value) {
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}
function powershellQuoted(value) {
    return `'${value.replace(/'/g, "''")}'`;
}
export function exportLine(shell, item) {
    if (shell === "fish")
        return `set -gx ${item.name} ${fishQuoted(item.value)}`;
    if (shell === "powershell")
        return `$env:${item.name} = ${powershellQuoted(item.value)}`;
    return `export ${item.name}=${singleQuoted(item.value)}`;
}
/** The variables any OpenAI-compatible tool understands, pointing at the local gateway. */
export function openAiEnv(baseUrl, token) {
    return [
        { name: "OPENAI_BASE_URL", value: baseUrl },
        { name: "OPENAI_API_BASE", value: baseUrl },
        { name: "OPENAI_API_KEY", value: token },
        { name: "FREEVIBE_API_KEY", value: token },
    ];
}
/** Guesses the user's shell for `configure env` when --shell is not given. */
export function defaultShell(env, platform) {
    if (platform === "win32" && !env.SHELL)
        return "powershell";
    return (env.SHELL ?? "").endsWith("fish") ? "fish" : "posix";
}
