/** Public execution facts only. Prompts, provider identifiers, raw arguments and internal reasoning have no slot here. */
export type JobState = "running"|"done"|"error"|"cancelled"|"denied"|"unconfirmed";
export type JobKind = "workflow"|"agent"|"read"|"write"|"check"|"command"|"connect"|"advisor"|"search"|"tool";
export type WorkFailure="access"|"client"|"model"|"mode"|"incomplete"|"oversize"|"lost"|"timed-out"|"max_tokens"|"max_turn_requests"|"refusal"|"cancelled"|"empty"|"rate_limited"|"stream_broken"|"stall"|"network"|"malformed"|"http"|"no_providers"|"all_failed"|"permission"|"rpc";
export type WorkSignal = "starting"|"sent"|"message"|"tool"|"permission"|"allowed"|"declined"|"plan"|"lost"|"timed-out";
export interface WorkNode {
  id: number;
  kind: JobKind;
  state: JobState;
  /** Milliseconds since the task began, never a private tool or request ID. */
  /** Position in the public, redacted reply before a native operation. */
  afterText?:number;
  started?: number;
  updated?: number;
  queued?: boolean;
  title?: string;
  result?: string;
  calls?: number;
  duration?: number;
  tokens?: number;
  source: "freevibe"|"claude"|"codex"|"acp";
}
export interface ContextReading {
  /** 'input' is one inference's input, never a sum across requests or subagents. */
  source:"window"|"input"|"estimate";
  tokens?:number;
  limit?:number;
  percent?:number;
}
export interface WeekReading { used:number; at:number; minutes:number; reset?:number }
export interface WorkBoard {
  /** Live per-run facts only. Not persisted or passed to another agent. */
  /** Fresh for each active turn. No account, ACP session id or grant here. */
  steer?: { id:string; model?:string; level?:string };
  context?:ContextReading;
  week?:WeekReading;
  owner:"claude"|"codex"|"grok"|"agy"|"opencode"|"muse"|"freevibe";
  state:JobState;
  at:number;
  duration?:number;
  mode?:"ultracode";
  /** Named selection, not a provider acknowledgement. No session or account identifiers. */
  model?:string;
  advisor?:"claude-opus-5-5"|"claude-sonnet-5-5";
  /** Public events only. A silent transport has no heartbeat here. */
  signal?:WorkSignal;
  problem?:WorkFailure;
  lastSignal?:number;
  /** Disk changes are counted separately from tool invocations. */
  recentFiles?:string[];
  omitted?:number;
  runningTotal?:number;
  partial?:boolean;
  files:number;
  requests:number;
  retryIn?:number;
  nodes:WorkNode[];
}
export type WorkObserver = (row:Record<string,unknown>)=>void;
