/**
 * Drift check for the AI-tool part of `host-autorun` (spec §15.9.2, S18). freevibe configures these
 * tools through their **home** config; each tool also reads project-level files, and a file an AI
 * writes there runs on the host when the user next opens that tool. This table maps every file in
 * src/configure/targets/ (and every target id they define) to those project paths. Adding a target
 * file or id without a row here fails, and every listed path must be blocked as `host-autorun`
 * (instruction-only files must at least be flagged `instructions`, per §15.9.2).
 */
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TARGETS } from "../src/configure/registry.js";
import { MISSING_TARGET, classifyChanges, type FlagChange } from "../src/agent/sandbox/review/flags.js";

interface TargetRow {
  readonly file: string;
  readonly ids: readonly string[];
  /** Project files named in the §15.9.2 `host-autorun` list: must be blocked `host-autorun`. */
  readonly autorun: readonly string[];
  /**
   * Project folders added on the over-blocking side for tools the §15.9.2 list does not name
   * (A13.12 Risk 16). Must be blocked too; whether the tool runs commands from them is [unverified].
   */
  readonly unverifiedAutorun: readonly string[];
  /** Project files that only steer the tool: must be flagged `instructions` (§15.9.2). */
  readonly instructions: readonly string[];
}

const TABLE: readonly TargetRow[] = [
  { file: "aider.ts", ids: ["aider"], autorun: [".aider.conf.yml", ".aider.model.settings.yml", ".aider.model.metadata.json"], unverifiedAutorun: [], instructions: [] },
  { file: "cline.ts", ids: ["cline"], autorun: [], unverifiedAutorun: [".clinerules/hooks/PreToolUse", ".cline/settings.json"], instructions: [".clinerules", ".clinerules/rules.md"] },
  { file: "codex.ts", ids: ["codex"], autorun: [".codex/config.toml"], unverifiedAutorun: [], instructions: ["AGENTS.md"] },
  { file: "continue.ts", ids: ["continue"], autorun: [".continue/config.yaml", ".continue/mcpServers/x.yaml"], unverifiedAutorun: [], instructions: [] },
  { file: "copilot-cli.ts", ids: ["copilot-cli"], autorun: [".vscode/mcp.json", ".mcp.json"], unverifiedAutorun: [".github/hooks/hooks.json", ".copilot/mcp-config.json"], instructions: [] },
  { file: "crush.ts", ids: ["crush"], autorun: ["crush.json", ".crush.json"], unverifiedAutorun: [], instructions: [] },
  { file: "goose.ts", ids: ["goose"], autorun: [], unverifiedAutorun: [".goose/config.yaml"], instructions: [".goosehints"] },
  { file: "hermes.ts", ids: ["hermes"], autorun: [], unverifiedAutorun: [".hermes/config.yaml"], instructions: [] },
  { file: "kilo.ts", ids: ["kilo"], autorun: ["kilo.json", "kilo.jsonc", ".kilocode/mcp.json"], unverifiedAutorun: [".kilo/kilo.json"], instructions: [] },
  { file: "mistral-vibe.ts", ids: ["mistral-vibe"], autorun: [], unverifiedAutorun: [".vibe/config.toml"], instructions: [] },
  { file: "opencode.ts", ids: ["opencode"], autorun: ["opencode.json", "opencode.jsonc", ".opencode/plugin/x.ts"], unverifiedAutorun: [], instructions: [] },
  { file: "pi.ts", ids: ["pi"], autorun: [], unverifiedAutorun: [".pi/settings.json", ".pi/extensions/x.ts"], instructions: [] },
  { file: "qwen-code.ts", ids: ["qwen-code"], autorun: [".qwen/settings.json"], unverifiedAutorun: [], instructions: [] },
  { file: "vscode-copilot.ts", ids: ["vscode-copilot"], autorun: [".vscode/mcp.json"], unverifiedAutorun: [".github/hooks/x.json"], instructions: [] },
  { file: "zed.ts", ids: ["zed"], autorun: [".zed/settings.json", ".zed/tasks.json"], unverifiedAutorun: [], instructions: [] },
  {
    file: "unsupported.ts",
    ids: ["claude-code", "cursor", "windsurf", "kiro", "antigravity"],
    autorun: [".claude/settings.json", ".mcp.json", ".cursor/mcp.json", ".cursor/hooks.json", ".windsurf/hooks.json", ".gemini/settings.json"],
    unverifiedAutorun: [".kiro/hooks/x.kiro.hook", ".agent/workflows/x.md", ".agents/skills/x/SKILL.md"],
    instructions: ["CLAUDE.md", ".cursor/rules/a.mdc", ".cursorrules", ".windsurfrules", "GEMINI.md"],
  },
];

const TARGETS_DIR = fileURLToPath(new URL("../src/configure/targets/", import.meta.url));

function verdictFor(path: string): { block: string | undefined; flags: readonly string[] } {
  const change: FlagChange = { path, kind: "added", copyType: "file", sizeInCopy: 3, copyMode: 0o644, baseMode: null, content: new TextEncoder().encode("{}\n"), real: MISSING_TARGET };
  const [verdict] = classifyChanges([change], { realListing: [], isIgnored: () => false, realFiles: { packageJson: null, workspaceManifests: [], hookFiles: [] }, platform: "darwin" });
  if (verdict === undefined) throw new Error("no verdict");
  return verdict;
}

describe("host-autorun drift against src/configure/targets/", () => {
  it("lists every file in src/configure/targets/", () => {
    const files = readdirSync(TARGETS_DIR).filter((name) => name.endsWith(".ts")).sort();
    expect(TABLE.map((row) => row.file).sort()).toEqual(files);
  });

  it("lists every target id the registry knows", () => {
    expect(TABLE.flatMap((row) => row.ids).sort()).toEqual(TARGETS.map((target) => target.id).sort());
  });

  it("gives every row at least one project path", () => {
    for (const row of TABLE) expect(row.autorun.length + row.unverifiedAutorun.length + row.instructions.length, row.file).toBeGreaterThan(0);
  });

  const autorun = TABLE.flatMap((row) => [...row.autorun, ...row.unverifiedAutorun].map((path) => [row.file, path] as const));
  it.each(autorun)("%s: %j is blocked host-autorun", (_file, path) => {
    expect(verdictFor(path).block).toBe("host-autorun");
  });

  const instructions = TABLE.flatMap((row) => row.instructions.map((path) => [row.file, path] as const));
  it.each(instructions)("%s: %j is flagged instructions and never pre-selectable", (_file, path) => {
    const verdict = verdictFor(path);
    expect(verdict.flags).toContain("instructions");
  });
});
