import type { AgentRole, TierPreference } from "../../agent/orchestrator/roles.js";
import type { UsageRole } from "../../agent/stats.js";
import { ui, type SafeText } from "../../lib/safe-text.js";

/** Short, localized role names (plan card, stats, /roles messages). Never the internal role id. */
export function roleLabel(role: AgentRole): SafeText {
  switch (role) {
    case "architect": return ui({ en: "architect", es: "arquitecto" });
    case "coder": return ui({ en: "coder", es: "programador" });
    case "advisor": return ui({ en: "advisor", es: "asesor" });
    case "worker": return ui({ en: "worker", es: "subtareas" });
    case "reviewer": return ui({ en: "reviewer", es: "revisor" });
  }
}

/** A role's name as a title, capitalised (welcome card team). The same words as roleLabel. */
export function roleTitle(role: AgentRole): SafeText {
  switch (role) {
    case "architect": return ui({ en: "Architect", es: "Arquitecto" });
    case "coder": return ui({ en: "Coder", es: "Programador" });
    case "advisor": return ui({ en: "Advisor", es: "Asesor" });
    case "worker": return ui({ en: "Worker", es: "Subtareas" });
    case "reviewer": return ui({ en: "Reviewer", es: "Revisor" });
  }
}

/** The role a request was billed to, as the session stats table's Role column shows it. */
export function usageRoleLabel(role: UsageRole): SafeText {
  switch (role) {
    case "coder": return ui({ en: "Coder", es: "Programador" });
    case "advisor": return ui({ en: "Advisor", es: "Asesor" });
    case "subtask": return ui({ en: "Subtask", es: "Subtarea" });
    case "planner": return ui({ en: "Planner", es: "Planificador" });
  }
}

/** The /roles priority strategy, as the user reads it. */
export function tierLabel(preference: TierPreference): SafeText {
  switch (preference) {
    case "balanced": return ui({ en: "Balanced", es: "Equilibrado" });
    case "free-first": return ui({ en: "Free first", es: "Gratis primero" });
    case "best-quality": return ui({ en: "Best quality", es: "Máxima calidad" });
  }
}
