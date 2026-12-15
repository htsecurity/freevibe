/** Values are issued by an official local ACP server, never arbitrary CLI options. */
export const acpAgents = ["agy", "grok", "opencode", "muse"] as const;
export type AcpAgent = typeof acpAgents[number];
export const isAcpAgent = (value: unknown): value is AcpAgent => acpAgents.some(agent => agent === value);
export const acpName = (agent: AcpAgent): string => ({
  agy: "Google Antigravity", grok: "Grok Build", opencode: "OpenCode", muse: "Muse Code",
})[agent];
/** These clients can expose multiple billing routes. Never silently choose their default. */
export const needsAcpModel = (who: AcpAgent): boolean => who === "opencode" || who === "muse";
export const acpValue = /^[a-zA-Z0-9][a-zA-Z0-9+.@_:/()-]{0,135}$/u;
export interface AcpItem { readonly id: string; readonly name: string }
export interface AcpOptions {
  readonly images?:true;
  readonly models: readonly AcpItem[];
  readonly levels: readonly AcpItem[];
  readonly model?: string;
  readonly level?: string;
}
/** Native action permissions remain scoped to one conversation. Model choice is per message. */
export interface AcpSelection {
  readonly who: AcpAgent;
  readonly grant: string;
  readonly model?: string;
  readonly level?: string;
}

export interface Quota {
  group: string;
  period: "week"|"month"|"five"|"day"|"other";
  left?: number;
  count?: number;
  reset?: number;
}
export interface AcpReport {
  status: "ready"|"signed-out"|"missing"|"api"|"disabled"|"unknown";
  issue?: "no_allowance"|"server_sent_no_usage";
  limits: Quota[];
  at: number;
}
