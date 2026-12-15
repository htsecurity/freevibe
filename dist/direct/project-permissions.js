import { randomBytes } from "node:crypto";
export { projectPermissions } from "./permission-types.js";
export function isNativeMode(mode) {
    return mode !== "ask" && mode !== "plan" && mode !== "auto-edit";
}
export function validPermission(who, mode) {
    if (mode === "claude-auto" || mode === "dont-ask")
        return who === "claude";
    if (mode === "workspace" || mode === "review")
        return who === "codex";
    return true;
}
/** A consent belongs to the requesting tab, the live project and its current conversation.
 * Nothing is written to app settings, the transcript, browser storage or a CLI profile. */
const grants = new WeakMap();
export function grantNative(project, owner, session, who, mode) {
    if (!validPermission(who, mode) || !owner || !session)
        throw new Error("Unbound permission");
    const tokens = grants.get(project) ?? new Map();
    const token = randomBytes(32).toString("base64url");
    const first = tokens.keys().next();
    if (tokens.size >= 128 && !first.done)
        tokens.delete(first.value);
    tokens.set(token, { owner, session, who, mode });
    grants.set(project, tokens);
    return token;
}
export function hasNativeGrant(project, owner, session, who, mode, token) {
    const grant = token ? grants.get(project)?.get(token) : undefined;
    return !!grant && grant.owner === owner && grant.session === session && grant.who === who && grant.mode === mode;
}
/** These args are fixed here. A browser cannot provide flags, an executable, or a working directory. */
export function nativeArgs(who, mode) {
    if (!isNativeMode(mode) || !validPermission(who, mode))
        throw new Error("Incompatible project permission");
    if (who === "claude") {
        const permission = mode === "full-access" ? "bypassPermissions" : mode === "claude-auto" ? "auto" : "dontAsk";
        return ["-p", "--safe-mode", "--strict-mcp-config", "--no-session-persistence", "--permission-mode", permission,
            "--permission-prompts", "none", "--output-format", "stream-json", "--verbose"];
    }
    return ["exec", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
        ...(mode === "review" ? ["--approve-for-me"] : ["--sandbox", mode === "full-access" ? "danger-full-access" : "workspace-write", "-c", 'approval_policy="never"']),
        "--disable", "plugins", "--disable", "apps", "--disable", "hooks", "-c", "agents.enabled=false", "-c", "analytics.enabled=false", "--color", "never", "--json", "-"];
}
