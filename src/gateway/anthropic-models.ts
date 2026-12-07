/**
 * What each Claude model accepts (premium cost recheck R4-3), so a request never carries a shape the API
 * answers with a 400. Live `capabilities` from the Models API (GET /v1/models) win when known; otherwise a
 * family + version rule from the id, where an unknown or newer id gets the modern shape. Facts: Anthropic's API
 * reference as of 2026-12:
 * - `thinking: {type: "enabled", budget_tokens}` is rejected from Opus 4.7, Sonnet 5 and Haiku 5.5 on and on
 *   Fable and Mythos; they take `{type: "adaptive"}` plus `output_config.effort`. Opus 4.6 and Sonnet 4.6 take
 *   adaptive too (budget_tokens deprecated). Haiku 4.5, Sonnet/Opus 4.5 and older and Claude 3.7 Sonnet take
 *   budget_tokens; Claude 3.5 and older have no extended thinking.
 * - effort: low/medium/high/xhigh/max from Opus 4.7 on, low/medium/high/max on Opus 4.6 and Sonnet 4.6; it errors
 *   on Sonnet 4.5 and Haiku 4.5 (only Opus 4.5 takes low/medium/high, not sent here: its thinking stays budget).
 * - temperature/top_p/top_k: rejected on Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5, Fable and Mythos.
 * - forced tool_choice (`any`/`tool`): rejected on Fable and Mythos 5.1/5.2, Opus 5.5 and Sonnet 5.5, and with
 *   extended thinking on; every modern model thinks by default, so none of them gets it.
 * - an assistant message last (prefill): rejected on every 4.6+ model.
 */
import { z } from "zod";

export type ThinkingMode = "adaptive" | "budget" | "none";

export interface AnthropicModelShape {
  /** How thinking is turned on: adaptive (+ output_config.effort), budget_tokens, or not at all. */
  readonly thinking: ThinkingMode;
  /** The levels `output_config.effort` takes, lowest first; [] = never send it. */
  readonly efforts: readonly string[];
  /** temperature / top_p / top_k are accepted (only ever sent with thinking off). */
  readonly sampling: boolean;
  /** tool_choice `any` / `tool` is accepted (only ever sent with thinking off). */
  readonly forcedToolChoice: boolean;
  /** An assistant message may end the request. */
  readonly prefill: boolean;
}

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

const MODERN: AnthropicModelShape = { thinking: "adaptive", efforts: EFFORT_LEVELS, sampling: false, forcedToolChoice: false, prefill: false };
const ADAPTIVE_46: AnthropicModelShape = { thinking: "adaptive", efforts: ["low", "medium", "high", "max"], sampling: true, forcedToolChoice: true, prefill: false };
const BUDGET: AnthropicModelShape = { thinking: "budget", efforts: [], sampling: true, forcedToolChoice: true, prefill: true };
const NO_THINKING: AnthropicModelShape = { ...BUDGET, thinking: "none" };

export type ClaudeFamily = "opus" | "sonnet" | "haiku" | "fable" | "mythos";

export interface ParsedClaudeId {
  readonly family: ClaudeFamily;
  /** major * 100 + minor: 407 for 4.7, 410 for 4.10, 500 for 5. */
  readonly version: number;
}

const FAMILY_FIRST = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-|$)/;
const VERSION_FIRST = /^claude-(\d+)(?:-(\d{1,2}))?-(opus|sonnet|haiku)(?:-|$)/;

/** `anthropic/claude-sonnet-4.6:beta`, `claude-opus-4-20250514`, `claude-3-7-sonnet-latest` → bare dashed ids. */
function normalizeId(model: string): string {
  return model
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/[:@].*$/, "")
    .replace(/\./g, "-")
    .replace(/-latest$/, "")
    .replace(/-\d{8}$/, "");
}

/** Family and version of a Claude id in any of the forms normalizeId takes; undefined when it is not one. */
export function parseClaudeId(model: string): ParsedClaudeId | undefined {
  const id = normalizeId(model);
  const familyFirst = FAMILY_FIRST.exec(id);
  if (familyFirst !== null) return { family: familyFirst[1] as ClaudeFamily, version: Number(familyFirst[2]) * 100 + Number(familyFirst[3] ?? 0) };
  const versionFirst = VERSION_FIRST.exec(id);
  if (versionFirst !== null) return { family: versionFirst[3] as ClaudeFamily, version: Number(versionFirst[1]) * 100 + Number(versionFirst[2] ?? 0) };
  return undefined;
}

/** The id rule. An unknown family or an unparsable id is treated as a newer model. */
function shapeFromId(model: string): AnthropicModelShape {
  const parsed = parseClaudeId(model);
  if (parsed === undefined) return MODERN;
  const { family, version } = parsed;
  if (family === "fable" || family === "mythos") return MODERN;
  if (family === "haiku") return version >= 500 ? MODERN : version >= 400 ? BUDGET : NO_THINKING;
  if (family === "opus" && version >= 407) return MODERN;
  if (family === "sonnet" && version >= 500) return MODERN;
  if (version >= 406) return ADAPTIVE_46;
  return version >= 307 ? BUDGET : NO_THINKING;
}

const leaf = z.object({ supported: z.boolean() }).passthrough();
const capabilitiesSchema = z
  .object({
    thinking: z.object({ supported: z.boolean().optional(), types: z.object({ enabled: leaf.optional(), adaptive: leaf.optional() }).passthrough().optional() }).passthrough().optional(),
    effort: z.object({ supported: z.boolean().optional() }).catchall(z.unknown()).optional(),
  })
  .passthrough();
type Capabilities = z.infer<typeof capabilitiesSchema>;

function thinkingFromCapabilities(caps: Capabilities, fallback: ThinkingMode): ThinkingMode {
  const thinking = caps.thinking;
  if (thinking === undefined) return fallback;
  if (thinking.types?.adaptive?.supported === true) return "adaptive";
  if (thinking.types?.enabled?.supported === true) return "budget";
  return thinking.supported === false || thinking.types !== undefined ? "none" : fallback;
}

function effortsFromCapabilities(caps: Capabilities, fallback: readonly string[]): readonly string[] {
  const effort = caps.effort;
  if (effort === undefined) return fallback;
  if (effort.supported === false) return [];
  const listed = EFFORT_LEVELS.filter((level) => leaf.safeParse(effort[level]).data?.supported === true);
  return listed.length > 0 ? listed : fallback;
}

/** The request shape `model` accepts; `capabilities` is the Models API's object for it, when discovery has it. */
export function anthropicModelShape(model: string, capabilities?: unknown): AnthropicModelShape {
  const byId = shapeFromId(model);
  const parsed = capabilities === undefined ? undefined : capabilitiesSchema.safeParse(capabilities);
  if (parsed === undefined || !parsed.success) return byId;
  const thinking = thinkingFromCapabilities(parsed.data, byId.thinking);
  return { ...byId, thinking, efforts: thinking === "adaptive" ? effortsFromCapabilities(parsed.data, byId.efforts) : [] };
}

/** OpenRouter's Anthropic models (`anthropic/claude-…`). */
export function isOpenRouterAnthropic(model: string): boolean {
  return model.toLowerCase().startsWith("anthropic/");
}

/** Capabilities of a target's model as the last discovery saw them; undefined when unknown. */
export type AnthropicCapabilities = (target: { readonly provider: { readonly id: string }; readonly model: string }) => unknown;
