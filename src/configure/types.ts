import type { Localized } from "../catalog/schema.js";

/** Aliases a configurator can point a tool at. `local` is left out: it needs Ollama. */
export const MODEL_ALIASES = ["coder", "fast", "reasoning"] as const;
export type ModelAlias = (typeof MODEL_ALIASES)[number];

/** Alias used for the tool's "small" / "fast" slot when it has one. */
export const SMALL_ALIAS: ModelAlias = "fast";

/** Limits written into tool configs (the gateway's free models are sized for these). */
export const CONTEXT_WINDOW = 128_000;
export const MAX_OUTPUT_TOKENS = 16_384;

/** Name of the environment variable tools read the local token from. */
export const TOKEN_ENV = "FREEVIBE_API_KEY";

export function isModelAlias(value: string): value is ModelAlias {
  return (MODEL_ALIASES as readonly string[]).includes(value);
}

export type TargetKind = "agent-cli" | "editor" | "extension";
export type TargetMode = "writes" | "print-only" | "unsupported";

/** Everything a planner may look at. Tests build it by hand; nothing reads the real machine. */
export interface PlanContext {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  baseUrl: string;
  token: string;
  alias: ModelAlias;
  /** --default: replace an existing default model. */
  makeDefault: boolean;
}

/** Current contents of the files a target asked for (undefined = the file does not exist). */
export type FileSnapshot = ReadonlyMap<string, string | undefined>;

export interface PlannedFile {
  path: string;
  before: string | undefined;
  after: string;
  /** True when `after` contains the local token: a new file is then created with mode 0600. */
  sensitive: boolean;
}

export interface EnvExport {
  name: string;
  value: string;
}

export interface Plan {
  status: TargetMode;
  files: readonly PlannedFile[];
  /** Text the user can paste by hand (print-only, or as a reference). */
  snippet?: { path?: string; language: "json" | "yaml" | "toml" | "bash" | "text"; text: string };
  env: readonly EnvExport[];
  /** How to start the tool once it is configured (a command, nothing else). */
  run?: string;
  /** A short tip shown after the run command. */
  runHint?: Localized;
  notes: readonly Localized[];
}

export interface Detection {
  installed: boolean;
  where?: string;
  /** How it was found: on PATH, at a known install location, or as an editor extension. */
  via?: "path" | "known" | "extension";
}

export interface DetectContext {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
}

export interface Target {
  id: string;
  name: string;
  kind: TargetKind;
  mode: TargetMode;
  /** Set only for configurators that were run end-to-end against a real gateway and the real tool. */
  verifiedEndToEnd: boolean;
  /** Program names looked up on PATH. */
  executables: readonly string[];
  /** Absolute paths (app bundles, bundled CLIs, extension folders) that also count as "installed". */
  knownPaths: (ctx: DetectContext) => readonly string[];
  /** Editor extension ids ("publisher.name") that count as "installed" when found in an editor's extensions folder. */
  extensionIds?: readonly string[];
  /** Files the planner needs to read. */
  inputs: (ctx: PlanContext) => readonly string[];
  plan: (ctx: PlanContext, files: FileSnapshot) => Plan;
}
