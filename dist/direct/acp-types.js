/** Values are issued by an official local ACP server, never arbitrary CLI options. */
export const acpAgents = ["agy", "grok", "opencode", "muse"];
export const isAcpAgent = (value) => acpAgents.some(agent => agent === value);
export const acpName = (agent) => ({
    agy: "Google Antigravity", grok: "Grok Build", opencode: "OpenCode", muse: "Muse Code",
})[agent];
/** These clients can expose multiple billing routes. Never silently choose their default. */
export const needsAcpModel = (who) => who === "opencode" || who === "muse";
export const acpValue = /^[a-zA-Z0-9][a-zA-Z0-9+.@_:/()-]{0,135}$/u;
