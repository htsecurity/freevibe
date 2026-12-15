import { installedClient } from "../direct/installed.js";
import { exchange } from "../direct/process.js";
import { recordTurn } from "../direct/usage.js";

export { clientEnv } from "../direct/process.js";
export type Reviewer = "codex" | "claude";

export function reviewerArgs(who: Reviewer): string[] {
  return who === "codex"
    ? [
      "exec", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "read-only",
      "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "plugins",
      "--disable", "hooks", "--disable", "view_image", "--disable", "image_generation", "--disable", "goals",
      "-c", "agents.enabled=false", "-c", "analytics.enabled=false", "-c", 'web_search="disabled"',
      "--color", "never", "--json", "-",
    ]
    : ["-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--disallowedTools", "mcp__*", "--no-session-persistence", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
}

/** Web requests select one of two installed tools, never a command, PATH entry or working directory. */
export async function reviewerPath(who: Reviewer, project?: string): Promise<string | undefined> {
  return who === "claude" || who === "codex" ? installedClient(who, project) : undefined;
}

export async function reviewSnapshot(who: Reviewer, project: string, packet: string, signal?: AbortSignal): Promise<string> {
  const client = await reviewerPath(who, project);
  if (!client || !packet.trim() || signal?.aborted) throw new Error("reviewer unavailable");
  const answer = await exchange({
    client, project, input: packet, args: reviewerArgs(who), ms:105_000,
    signal: signal ?? new AbortController().signal,
  },who);
  if (!answer || signal?.aborted) throw new Error("reviewer failed");
  await recordTurn(who,{...answer,guardian:true});
  if (!answer.text || answer.text.length > 32_000) throw new Error("invalid review");
  return answer.text;
}
