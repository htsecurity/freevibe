import type { Localized } from "../../catalog/schema.js";
import { joinFor, localAppData, userHome } from "../paths.js";
import type { DetectContext, Target, TargetKind } from "../types.js";

const IDE_HINT: Localized = {
  en: "Workaround: install the Kilo Code extension inside it (VS Code-based editors) and point it at freevibe: freevibe ide",
  es: "Alternativa: instala dentro la extensión Kilo Code (editores basados en VS Code) y apúntala a freevibe: freevibe ide",
};

interface UnsupportedSpec {
  id: string;
  name: string;
  kind: TargetKind;
  executables: readonly string[];
  macApps: readonly string[];
  reason: Localized;
  ideHint: boolean;
  extraPaths?: (ctx: DetectContext) => readonly string[];
}

function unsupported(spec: UnsupportedSpec): Target {
  return {
    id: spec.id,
    name: spec.name,
    kind: spec.kind,
    mode: "unsupported",
    verifiedEndToEnd: false,
    executables: spec.executables,
    knownPaths: (ctx) => [...(ctx.platform === "darwin" ? spec.macApps.map((app) => `/Applications/${app}`) : []), ...(spec.extraPaths?.(ctx) ?? [])],
    inputs: () => [],
    plan: () => ({ status: "unsupported", files: [], env: [], notes: spec.ideHint ? [spec.reason, IDE_HINT] : [spec.reason] }),
  };
}

export const UNSUPPORTED_TARGETS: readonly Target[] = [
  unsupported({
    id: "claude-code",
    name: "Claude Code",
    kind: "agent-cli",
    executables: ["claude"],
    macApps: [],
    ideHint: false,
    reason: {
      en: "Claude Code only talks to gateways that speak Anthropic's Messages API, and Anthropic does not support routing it to non-Claude models. freevibe serves the OpenAI chat API, so it cannot power Claude Code. Use OpenCode, Kilo CLI or Pi instead.",
      es: "Claude Code solo habla con gateways que usan la API Messages de Anthropic, y Anthropic no admite usarlo con modelos que no sean Claude. freevibe sirve la API de chat de OpenAI, así que no puede alimentar Claude Code. Usa OpenCode, Kilo CLI o Pi.",
    },
  }),
  unsupported({
    id: "cursor",
    name: "Grok Build (formerly Cursor)",
    kind: "editor",
    executables: ["cursor"],
    macApps: ["Cursor.app", "Grok Build.app"],
    ideHint: true,
    reason: {
      en: "Grok Build (formerly Cursor) only accepts keys for a few big providers, on paid plans, and sends every request through its own servers, so it can never reach a gateway on your computer.",
      es: "Grok Build (antes Cursor) solo acepta claves de unos pocos proveedores grandes, en planes de pago, y envía cada petición por sus propios servidores, así que nunca puede llegar a un gateway en tu ordenador.",
    },
  }),
  unsupported({
    id: "windsurf",
    name: "Devin Desktop (formerly Windsurf)",
    kind: "editor",
    executables: ["devin-desktop", "windsurf"],
    macApps: ["Windsurf.app", "Devin Desktop.app"],
    ideHint: true,
    reason: {
      en: "Devin Desktop (formerly Windsurf) has no documented way to add your own OpenAI-compatible endpoint on self-serve plans.",
      es: "Devin Desktop (antes Windsurf) no tiene ninguna forma documentada de añadir tu propio endpoint compatible con OpenAI en los planes normales.",
    },
    extraPaths: (ctx) => [joinFor(ctx, userHome(ctx), ".codeium", "windsurf", "bin")],
  }),
  unsupported({
    id: "kiro",
    name: "Kiro",
    kind: "editor",
    executables: ["kiro", "kiro-cli"],
    macApps: ["Kiro.app"],
    ideHint: true,
    reason: {
      en: "Kiro has no bring-your-own-key or custom endpoint option (the feature request is still open), and its terms forbid routing its subscription through third-party harnesses.",
      es: "Kiro no permite usar tu propia clave ni un endpoint propio (la petición sigue abierta), y sus condiciones prohíben pasar su suscripción por herramientas de terceros.",
    },
  }),
  unsupported({
    id: "antigravity",
    name: "Google Antigravity",
    kind: "editor",
    executables: ["antigravity", "agy"],
    macApps: ["Antigravity.app"],
    ideHint: true,
    reason: {
      en: "Google says Antigravity (app, CLI and IDE) has no bring-your-own-key or bring-your-own-endpoint support. Only its Python SDK can use a local OpenAI-compatible server.",
      es: "Google indica que Antigravity (app, CLI e IDE) no admite usar tu propia clave ni tu propio endpoint. Solo su SDK de Python puede usar un servidor local compatible con OpenAI.",
    },
    extraPaths: (ctx) => (ctx.platform === "win32" ? [joinFor(ctx, localAppData(ctx), "Programs", "Antigravity")] : []),
  }),
];
