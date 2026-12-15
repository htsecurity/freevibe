export const reasoningLevels = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export type ReasoningLevel = typeof reasoningLevels[number];
export const speedLevels = ["priority", "ultrafast"] as const;
export type SpeedLevel = typeof speedLevels[number];
export const isSpeed = (value: unknown): value is SpeedLevel => speedLevels.some(speed => speed === value);
export type UltracodeMode = "session" | "xhigh";
export type WorkflowSupport = UltracodeMode | "upgrade" | "disabled" | "model" | "unknown";
export interface AccountModel {
  readonly images?:boolean;
  /** An allowlist from the current client. Includes neither Fable nor unverified aliases. */
  readonly advisors?: readonly string[];
  readonly workflow?: WorkflowSupport;
  readonly id: string;
  readonly label: string;
  readonly levels: readonly ReasoningLevel[];
  readonly speeds: readonly SpeedLevel[];
  readonly recommended: boolean;
  readonly auto: boolean;
}
export interface ModelSelection {
  readonly id: string;
  readonly effort?: ReasoningLevel;
  readonly speed?: SpeedLevel;
  readonly ultracode?: UltracodeMode;
  readonly advisor?: string;
}
export const modelId = /^[a-z0-9][a-z0-9._-]{0,89}$/u;
export const isLevel = (value: unknown): value is ReasoningLevel => reasoningLevels.some(level => level === value);

/** Conservative subset of https://code.claude.com/docs/en/advisor. Never opt into usage-credit models. */
export function advisorPair(main:string,other:string):boolean{
  if(main===other||!/^claude-(?:haiku-4-5(?:-20251001)?|haiku-5-5|sonnet-(?:4-6|5|5-5)|opus-(?:4-[678]|5|5-5))$/u.test(main))return false;
  return other==="claude-opus-5-5" || (other==="claude-sonnet-5-5"&&!/^claude-opus-5/u.test(main));
}

/** Only pass model IDs validated against this agent's catalog. Codex reads its task from the final dash. */
export function withModel(who: "claude" | "codex", args: string[], selection?: ModelSelection): string[] {
  if (!selection) return args;
  const { id, effort, speed, ultracode, advisor } = selection;
  if (!modelId.test(id) || (effort !== undefined && !isLevel(effort)) || (speed !== undefined && !isSpeed(speed))
    || (advisor !== undefined && (who !== "claude" || !advisorPair(id,advisor)))
    || (ultracode !== undefined && (who !== "claude" || (ultracode !== "session" && ultracode !== "xhigh") || (ultracode === "xhigh" && effort !== "xhigh")))
    || (who === "claude" && (speed === "ultrafast" || effort === "persistent" || effort === "ultra"))) throw new Error("Invalid model options");
  const flags = ["--model", id];
  if (advisor) flags.push("--advisor",advisor);
  if (ultracode === "xhigh") flags.push("--effort", "ultracode");
  else if (effort) flags.push(...(who === "codex" ? ["-c", `model_reasoning_effort="${effort}"`] : ["--effort", effort]));
  if (who === "codex" && speed) flags.push("-c", `service_tier="${speed}"`);
  if (who === "claude" && (speed || ultracode === "session")) {
    flags.push("--settings", JSON.stringify({ ...(speed ? { fastMode: true } : {}), ...(ultracode === "session" ? { ultracode: true } : {}) }));
  }
  if (ultracode) {
    // Managed turns run in an empty directory. Grant only orchestration. Workspace operations
    // stay on the Freevibe loop and the permission the user already chose for this turn.
    const tools = args.indexOf("--tools");
    if (tools >= 0) {
      if (args[tools + 1] !== "") throw new Error("Unexpected managed tool set");
      args = [...args];
      args[tools + 1] = "Workflow";
      flags.push("--permission-mode", "dontAsk");
    }
    flags.push("--allowedTools", "Workflow");
  }
  return who === "codex" ? [...args.slice(0, -1), ...flags, "-"] : [...args, ...flags];
}
