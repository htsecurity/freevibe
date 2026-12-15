import { randomBytes } from "node:crypto";
/** OpenCode >= 2.2.3 understands mcp.use, skill.use and plugin.use policies. */
export function supportsOpenCode(version) {
    const match = /^(?:opencode\s+)?v?2\.(\d{1,5})\.(\d{1,5})$/iu.exec(version.trim());
    return !!match && (Number(match[1]) > 2 || Number(match[1]) === 2 && Number(match[2]) >= 3);
}
/** OpenCode's "build" agent allows edits and shell by default. Supply an in-memory
 * primary agent and demand this exact mode in the ACP response before sending text.
 * No settings files are changed and no project config is loaded. */
export function openCodeProfile() {
    const mode = "freevibe-" + randomBytes(10).toString("hex");
    const deny = (action, resource = "*") => ({ action, resource, effect: "deny" });
    const policy = {
        default_agent: mode,
        update: "disable",
        agents: {
            [mode]: {
                mode: "primary",
                description: "Freevibe",
                permissions: [
                    { action: "*", resource: "*", effect: "ask" },
                    deny("external_directory"), deny("subagent"),
                ],
            },
        },
        policies: [
            deny("mcp.use"), deny("plugin.use"), deny("skill.use"),
            deny("tool.use", "external_directory:*"), deny("tool.use", "subagent:*"),
            deny("experimental.server.pair"),
        ],
    };
    return { mode, env: {
            OPENCODE_CONFIG_CONTENT: JSON.stringify(policy),
            OPENCODE_CONFIG_PROJECT_DISABLE: "1",
            OPENCODE_DISABLE_CLAUDE_CODE: "1",
        } };
}
