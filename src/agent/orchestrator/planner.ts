import type { Localized, Provider } from "../../catalog/schema.js";
import type { TargetContext } from "../../gateway/targets.js";
import { readyProviders } from "../../providers/readiness.js";
import type { OllamaModelInfo } from "../gateway/ollama-native.js";
import { availableModelRefs, autoAssignRoles, type AgentRole, type RoleAssignments, type TaskRoutingRule, type TierPreference } from "./roles.js";

export interface UsagePlanInput {
  readonly requestedModels?: readonly string[];
  readonly goal?: string;
  readonly preference?: TierPreference;
  readonly localInfo?: OllamaModelInfo;
}

export interface UsagePlanStep {
  readonly role: AgentRole;
  readonly model: string;
  readonly reason: Localized;
}

export interface UsageMaximizationPlan {
  readonly preference: TierPreference;
  readonly readyProviders: readonly { readonly id: string; readonly name: string; readonly tier: Provider["tier"] }[];
  readonly assignments: RoleAssignments;
  readonly steps: readonly UsagePlanStep[];
  readonly taskRules: readonly TaskRoutingRule[];
  readonly strategies: readonly Localized[];
  readonly estimatedPrimarySavingsPct: number;
}

function matchRequested(requested: readonly string[], availableRefs: readonly string[]): string[] {
  const matched: string[] = [];
  for (const raw of requested) {
    const needle = raw.trim().toLowerCase();
    if (!needle) continue;
    const exact = availableRefs.find((ref) => ref.toLowerCase() === needle);
    if (exact) {
      matched.push(exact);
      continue;
    }
    const partial = availableRefs.find((ref) => ref.toLowerCase().includes(needle));
    if (partial) matched.push(partial);
  }
  return [...new Set(matched)];
}

function isFastOrCheap(ref: string): boolean {
  const lower = ref.toLowerCase();
  return lower.includes("haiku") || lower.includes("mini") || lower.includes("flash") || lower.includes("20b") || lower.includes("27b") || lower.includes("free") || lower.startsWith("ollama/");
}

function isStrongReasoning(ref: string): boolean {
  const lower = ref.toLowerCase();
  return lower.includes("opus") || lower.includes("sonnet") || lower.includes("o3") || lower.includes("o4") || lower.includes("hydrogen") || lower.includes("reasoner") || lower.includes("kimi") || lower.includes("nemotron") || lower.includes("120b") || lower.includes("gpt-5.2");
}

export function buildUsageMaximizationPlan(ctx: TargetContext, input: UsagePlanInput = {}): UsageMaximizationPlan {
  const preference = input.preference ?? "balanced";
  const ready = readyProviders(ctx);
  const candidates = availableModelRefs(ctx, input.localInfo);
  const refs = candidates.map((c) => c.ref);
  const baseline = autoAssignRoles(ctx, { localInfo: input.localInfo, preference });

  const requested = input.requestedModels?.length ? matchRequested(input.requestedModels, refs) : [];
  let assignments: RoleAssignments = { ...baseline };

  if (requested.length >= 2) {
    const fast = requested.find(isFastOrCheap) ?? requested[requested.length - 1];
    const strong = requested.find(isStrongReasoning) ?? requested[0];
    const mid = requested.find((r) => r !== strong && r !== fast) ?? strong;
    assignments = {
      architect: strong,
      coder: mid,
      advisor: fast,
      worker: fast,
      reviewer: fast,
    };
  } else if (requested.length === 1 && requested[0] !== undefined) {
    const picked = requested[0];
    assignments = {
      architect: isStrongReasoning(picked) ? picked : baseline.architect ?? picked,
      coder: picked,
      advisor: baseline.advisor ?? picked,
      worker: baseline.worker ?? picked,
      reviewer: baseline.reviewer ?? picked,
    };
  }

  const steps: UsagePlanStep[] = [];
  if (assignments.architect) {
    steps.push({
      role: "architect",
      model: assignments.architect,
      reason: {
        en: "Architecture, hard bugs, and multi-file design without burning quota on scanning.",
        es: "Arquitectura, bugs complejos y diseño sin gastar cuota explorando archivos.",
      },
    });
  }
  if (assignments.coder) {
    steps.push({
      role: "coder",
      model: assignments.coder,
      reason: {
        en: "Core code implementation and clean edits once context is narrowed.",
        es: "Implementación principal y ediciones limpias con contexto ya filtrado.",
      },
    });
  }
  if (assignments.advisor) {
    steps.push({
      role: "advisor",
      model: assignments.advisor,
      reason: {
        en: "Fast second opinions and automatic loop-breaking at minimal cost.",
        es: "Segundas opiniones rápidas y corte automático de bucles a coste mínimo.",
      },
    });
  }
  if (assignments.worker) {
    steps.push({
      role: "worker",
      model: assignments.worker,
      reason: {
        en: "Delegated subtasks (repo search, tests, boilerplate) to protect primary limits.",
        es: "Subtareas delegadas (explorar repo, tests, boilerplate) para proteger tu cuota.",
      },
    });
  }
  if (assignments.reviewer) {
    steps.push({
      role: "reviewer",
      model: assignments.reviewer,
      reason: {
        en: "Final diff check, edge cases, and regression review.",
        es: "Revisión final de diffs, casos límite y regresiones.",
      },
    });
  }

  const taskRules: TaskRoutingRule[] = [
    ...(assignments.worker ? [
      { task: "explore / grep / summarize", model: assignments.worker, reason: "Fast worker scans files so coder gets compact context." },
      { task: "tests / docs / boilerplate", model: assignments.worker, reason: "Offloaded from flagship limits." },
    ] : []),
    ...(assignments.advisor ? [
      { task: "sanity check / loop recovery", model: assignments.advisor, reason: "Fast advisor breaks loops before burning steps." },
    ] : []),
    ...(assignments.architect ? [
      { task: "architecture / hard bugs", model: assignments.architect, reason: "Highest-reasoning model for root-cause and design." },
    ] : []),
    ...(assignments.coder ? [
      { task: "feature implementation", model: assignments.coder, reason: "Primary tool-capable coder applies clean edits." },
    ] : []),
  ];

  const hasFree = ready.some((p) => p.tier === "free" || p.tier === "local");
  const hasPaid = ready.some((p) => p.tier === "paid");
  const hasLocal = ready.some((p) => p.kind === "local");

  const shortName = (ref: string): string => {
    const clean = ref.replace(/:free$/i, "");
    if (clean.endsWith("kilo-auto/free")) return "Kilo Auto";
    return clean.split("/").at(-1) ?? ref;
  };
  const strategies: Localized[] = [];
  if (assignments.worker && assignments.coder && assignments.worker !== assignments.coder) {
    const w = shortName(assignments.worker);
    strategies.push({
      en: `Offload repo scanning & tests to ${w} via subtasks (saves ~60–75% on primary model).`,
      es: `Delega exploración y tests a ${w} con subtareas (ahorra ~60–75% en tu modelo principal).`,
    });
  }
  if (assignments.advisor) {
    const a = shortName(assignments.advisor);
    strategies.push({
      en: `Use ${a} as automatic Advisor for risky edits and loop recovery.`,
      es: `Usa ${a} como Asesor automático en cambios delicados y detección de bucles.`,
    });
  }
  if (hasFree && hasPaid) {
    strategies.push({
      en: "Hybrid stretch: keep paid APIs on coder/architect while routing subtasks and fallbacks through free tiers.",
      es: "Modo híbrido: reserva tus APIs de pago para coder/arquitecto y envía subtareas y respaldos por planes gratis.",
    });
  }
  if (ready.length > 1) {
    strategies.push({
      en: `Automatic failover across ${ready.length} connected APIs (${ready.map((p) => p.id).join(", ")}) avoids rate-limit stalls.`,
      es: `Rotación automática entre ${ready.length} APIs conectadas (${ready.map((p) => p.id).join(", ")}) para no quedarte bloqueado.`,
    });
  }
  if (hasLocal) {
    strategies.push({
      en: "Local Ollama acts as an unlimited private safety net for sensitive or offline work.",
      es: "Ollama local actúa como red de seguridad ilimitada y privada para código sensible u offline.",
    });
  }
  if (strategies.length === 0) {
    strategies.push({
      en: "Connect 1–2 extra APIs in /connect (e.g. Groq, Gemini or Anthropic Haiku) to unlock full multi-model savings.",
      es: "Conecta 1–2 APIs extra en /conectar (ej. Groq, Gemini o Anthropic Haiku) para desbloquear el máximo ahorro.",
    });
  }

  const offloaded = (assignments.worker && assignments.worker !== assignments.coder ? 45 : 0)
    + (assignments.advisor && assignments.advisor !== assignments.coder ? 20 : 0)
    + (ready.length >= 3 ? 10 : 0);

  return {
    preference,
    readyProviders: ready.map((p) => ({ id: p.id, name: p.name, tier: p.tier })),
    assignments,
    steps,
    taskRules,
    strategies,
    estimatedPrimarySavingsPct: Math.min(80, Math.max(15, offloaded)),
  };
}
