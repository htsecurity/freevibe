import type { Provider, ProviderModel } from "../../catalog/schema.js";
import type { TargetContext } from "../../gateway/targets.js";
import { readyProviders } from "../../providers/readiness.js";
import type { OllamaModelInfo } from "../gateway/ollama-native.js";

export const AGENT_ROLES = ["architect", "coder", "advisor", "worker", "reviewer"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export type TierPreference = "balanced" | "free-first" | "best-quality";

export interface RoleAssignments {
  readonly architect?: string;
  readonly coder?: string;
  readonly advisor?: string;
  readonly worker?: string;
  readonly reviewer?: string;
}

export interface TaskRoutingRule {
  readonly task: string;
  readonly model: string;
  readonly reason?: string;
}

export interface RoleCandidateInfo {
  readonly ref: string;
  readonly provider: Provider;
  readonly model: ProviderModel;
  readonly score: number;
}

/** Well-known quality & speed tiers for popular models across the market. */
const ADVISOR_PRIORITY: readonly string[] = [
  "anthropic/claude-haiku-4-5",
  "openai/gpt-5-mini",
  "gemini/gemini-3.5-flash-lite",
  "gemini/gemini-3.1-flash-lite",
  "xai/grok-3-mini",
  "groq/openai/gpt-oss-20b",
  "groq/qwen/qwen3.8-27b",
  "deepseek/deepseek-chat",
  "openrouter/google/gemma-4-26b-a4b-it:free",
  "kilo/kilo-auto/free",
  "cloudflare/@cf/openai/gpt-oss-20b",
];

const ARCHITECT_PRIORITY: readonly string[] = [
  "anthropic/claude-opus-4-6",
  "openai/o3",
  "anthropic/claude-sonnet-4-6",
  "gemini/gemini-4-hydrogen",
  "openai/gpt-5.2",
  "deepseek/deepseek-reasoner",
  "nvidia/moonshotai/kimi-k3.1-pro",
  "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
  "groq/openai/gpt-oss-120b",
  "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
  "xai/grok-4.7",
  "xai/grok-4",
  "mistral/mistral-large-latest",
  "kilo/kilo-auto/free",
];

const CODER_PRIORITY: readonly string[] = [
  "anthropic/claude-sonnet-4-6",
  "openai/gpt-5.2",
  "gemini/gemini-4-hydrogen",
  "gemini/gemini-3.8-flash",
  "deepseek/deepseek-chat",
  "mistral/devstral-medium-latest",
  "nvidia/moonshotai/kimi-k3.1-pro",
  "nvidia/z-ai/glm-5.3-flash",
  "groq/openai/gpt-oss-120b",
  "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
  "kilo/kilo-auto/free",
  "cloudflare/@cf/zai-org/glm-4.7-flash",
  "zai/glm-4.7-flash",
  "cohere/north-mini-code-1.0",
];

const WORKER_PRIORITY: readonly string[] = [
  "groq/qwen/qwen3.8-27b",
  "gemini/gemini-3.5-flash-lite",
  "anthropic/claude-haiku-4-5",
  "openai/gpt-5-mini",
  "kilo/kilo-auto/free",
  "groq/openai/gpt-oss-20b",
  "cloudflare/@cf/zai-org/glm-4.7-flash",
  "gemini/gemini-3.6-flash",
  "deepseek/deepseek-chat",
  "openrouter/google/gemma-4-26b-a4b-it:free",
];

const REVIEWER_PRIORITY: readonly string[] = [
  "anthropic/claude-haiku-4-5",
  "openai/o4-mini",
  "gemini/gemini-3.8-flash",
  "groq/openai/gpt-oss-120b",
  "deepseek/deepseek-chat",
  "xai/grok-3-mini",
  "kilo/kilo-auto/free",
];

function priorityList(role: AgentRole): readonly string[] {
  switch (role) {
    case "architect": return ARCHITECT_PRIORITY;
    case "coder": return CODER_PRIORITY;
    case "advisor": return ADVISOR_PRIORITY;
    case "worker": return WORKER_PRIORITY;
    case "reviewer": return REVIEWER_PRIORITY;
  }
}

export function availableModelRefs(ctx: TargetContext, localInfo?: OllamaModelInfo): RoleCandidateInfo[] {
  const ready = readyProviders(ctx);
  const out: RoleCandidateInfo[] = [];
  for (const provider of ready) {
    if (provider.kind === "local") {
      const localId = ctx.config.localModel;
      if (localId) {
        const model: ProviderModel = {
          id: localId,
          label: localId,
          tags: ["coder", ...(localInfo?.capabilities.includes("tools") ? ["tools" as const] : [])],
        };
        out.push({ ref: `${provider.id}/${localId}`, provider, model, score: 10 });
      }
      continue;
    }
    for (const model of provider.models) {
      out.push({ ref: `${provider.id}/${model.id}`, provider, model, score: 0 });
    }
  }
  return out;
}

function scoreForRole(candidate: RoleCandidateInfo, role: AgentRole, preference: TierPreference): number {
  const list = priorityList(role);
  const idx = list.indexOf(candidate.ref);
  let score = idx >= 0 ? (list.length - idx) * 20 : 15;
  const tags = new Set(candidate.model.tags);

  if (tags.has("tools")) score += 35;
  if (role === "architect" && tags.has("reasoning")) score += 45;
  if (role === "coder" && tags.has("coder")) score += 40;
  if (role === "advisor" && tags.has("fast")) score += 45;
  if (role === "worker" && tags.has("fast")) score += 40;
  if (role === "reviewer" && (tags.has("reasoning") || tags.has("fast"))) score += 30;

  const isFree = candidate.provider.tier === "free" || candidate.provider.tier === "local";
  const isPaid = candidate.provider.tier === "paid";

  if (preference === "free-first") {
    if (isFree) score += 260;
    else if (isPaid) score -= 120;
  } else if (preference === "best-quality") {
    if (isPaid && (role === "architect" || role === "coder")) score += 200;
    if (role === "worker" && isFree) score += 40;
  } else {
    // Balanced: preserve paid quotas by letting free/fast handle worker subtasks,
    // while preferring sharp fast models (Haiku, GPT-5-mini, Flash-Lite) as advisor.
    if (role === "worker" && isFree) score += 100;
    if (role === "advisor" && isFree) score += 60;
    if (role === "advisor" && (candidate.ref === "anthropic/claude-haiku-4-5" || candidate.ref === "openai/gpt-5-mini")) {
      score += 120;
    }
  }

  return score;
}

export function autoAssignRoles(
  ctx: TargetContext,
  options: { readonly localInfo?: OllamaModelInfo; readonly preference?: TierPreference } = {},
): RoleAssignments {
  const preference = options.preference ?? "balanced";
  const candidates = availableModelRefs(ctx, options.localInfo);
  if (candidates.length === 0) return {};

  const pick = (role: AgentRole): string | undefined => {
    const ranked = [...candidates]
      .map((item) => ({ item, score: scoreForRole(item, role, preference) }))
      .sort((a, b) => b.score - a.score);
    return ranked[0]?.item.ref;
  };

  return {
    architect: pick("architect"),
    coder: pick("coder"),
    advisor: pick("advisor"),
    worker: pick("worker"),
    reviewer: pick("reviewer"),
  };
}

export function resolveRoleModel(
  role: AgentRole,
  overrides: RoleAssignments | undefined,
  ctx: TargetContext,
  options: { readonly localInfo?: OllamaModelInfo; readonly preference?: TierPreference } = {},
): string | undefined {
  const explicit = overrides?.[role]?.trim();
  if (explicit) return explicit;
  return autoAssignRoles(ctx, options)[role];
}
