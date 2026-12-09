/**
 * Info cards (web spec §2.7 `card`, D8): what a slash command whose WEB_PARITY kind is `card` answers in
 * the browser's transcript (/seguridad, /loops, /salida, /estadisticas, /contexto). The facts are the
 * service's (session-tools.ts); the words are the TUI's own sentences (security-panel.ts, the /loops and
 * /contexto lines, stats-panel.ts), kept plain: a client styles them from `tone`. Pure.
 */
import type { SessionStatsSnapshot } from "../stats.js";
import { fill, type Localized } from "./card-spec.js";
import type { ContextFacts, LoopsStatus, SecurityModel } from "./session-tools.js";

export type InfoCardKind = "security" | "loops" | "output" | "stats" | "context";

export interface InfoCardLine {
  readonly label?: Localized;
  readonly text: Localized;
  /** `warn`: amber (host without isolation, an online sandbox); `ok`: green. */
  readonly tone?: "warn" | "ok";
}

export interface InfoCard {
  readonly kind: InfoCardKind;
  readonly title: Localized;
  readonly lines: readonly InfoCardLine[];
  /** A preformatted body (the full command output), redacted and terminal-stripped. */
  readonly text?: string;
}

const same = (text: string): Localized => ({ en: text, es: text });

const HOST_LINES: readonly InfoCardLine[] = [
  { tone: "warn", text: { en: "Host mode: no isolation, commands run on your computer", es: "Modo host: sin aislamiento, los comandos se ejecutan en tu ordenador" } },
  {
    label: { en: "Commands", es: "Comandos" },
    text: { en: "run on your computer; installs, git clone/push, curl and web tools can send data out.", es: "se ejecutan en tu ordenador; instalaciones, git clone/push, curl y herramientas web pueden enviar datos fuera." },
  },
  {
    label: { en: "Secrets", es: "Secretos" },
    text: { en: ".env, keys and .git are protected from the agent's file tools, but a command you approve is not sandboxed.", es: ".env, claves y .git están protegidos de las herramientas de archivo, pero un comando aprobado no está aislado." },
  },
  { label: { en: "Fix", es: "Solución" }, text: { en: "switch to Sandbox to work in an isolated VM copy", es: "cambia a Sandbox para trabajar en una copia aislada en VM" } },
];

function sandboxLines(model: Extract<SecurityModel, { readonly kind: "sandbox" }>): readonly InfoCardLine[] {
  return [
    { label: { en: "Isolation", es: "Aislamiento" }, tone: "ok", text: fill({ en: "{t} · grade {g}", es: "{t} · grado {g}" }, { t: model.tier, g: model.grade }) },
    model.network === "bridge"
      ? { label: { en: "Network", es: "Red" }, tone: "warn", text: { en: "online · DNS + HTTPS 443 only (installs can leave)", es: "online · solo DNS + HTTPS 443 (las instalaciones pueden salir)" } }
      : { label: { en: "Network", es: "Red" }, tone: "ok", text: { en: "offline · no egress", es: "offline · sin salida a internet" } },
    { label: { en: "Copy", es: "Copia" }, text: { en: "the project copy excludes .env, .git, node_modules, symlinks and hard links", es: "la copia del proyecto excluye .env, .git, node_modules, symlinks y hard links" } },
    { label: { en: "Limits", es: "Límites" }, text: { en: "non-root, no capabilities, read-only rootfs, 2 CPU / 2 GB / 256 pids, no Docker socket", es: "sin root, sin capabilities, rootfs de solo lectura, 2 CPU / 2 GB / 256 pids, sin socket de Docker" } },
    { label: { en: "Changes", es: "Cambios" }, text: { en: "stay in the copy until you review and apply them", es: "se quedan en la copia hasta que los revises y apliques" } },
  ];
}

const DATA_LINE: InfoCardLine = {
  label: { en: "Data", es: "Datos" },
  text: { en: "see Privacy for what each provider does with your code and how to opt out", es: "mira Privacidad para saber qué hace cada proveedor con tu código y cómo evitarlo" },
};

/** `/seguridad` (P67's lines; the S9 location chip opens the same facts). */
export function securityCard(model: SecurityModel): InfoCard {
  return {
    kind: "security",
    title: { en: "Security & isolation", es: "Seguridad y aislamiento" },
    lines: [...(model.kind === "host" ? HOST_LINES : sandboxLines(model)), DATA_LINE],
  };
}

/** `/loops` (P34): the detectors are always on; the advisor's loop-break follows the setting. */
export function loopsCard(loops: LoopsStatus): InfoCard {
  return {
    kind: "loops",
    title: { en: "Loop detection", es: "Detección de bucles" },
    lines: [
      { tone: "ok", text: { en: "Loop Detector: active (exact-repeat · A↔B oscillation · error-thrash · no-progress · text-repeat)", es: "Detector de bucles: activo (repetición exacta · oscilación A↔B · bucle de error · sin progreso · texto repetido)" } },
      {
        text: fill({ en: "Automatic Advisor loop-break: {s} ({m})", es: "Recuperación automática con Asesor: {s} ({m})" }, {
          s: loops.autoAdvisor ? { en: "enabled", es: "activada" } : { en: "disabled", es: "desactivada" },
          m: loops.advisorModel ?? { en: "none", es: "ninguno" },
        }),
      },
    ],
  };
}

/** `/salida` (P23): the last command's whole output, or the TUI's "no output yet". */
export function outputCard(text: string | undefined, empty: Localized): InfoCard {
  return { kind: "output", title: { en: "Full output", es: "Salida completa" }, lines: text === undefined ? [{ text: empty }] : [], ...(text === undefined ? {} : { text }) };
}

/** `/contexto` (P20): the history estimate and the window when known. */
export function contextCard(facts: ContextFacts): InfoCard {
  const used: InfoCardLine = { text: fill({ en: "History estimate: ~{n} tokens", es: "Estimación del historial: ~{n} tokens" }, { n: facts.usedTokens }) };
  const window: readonly InfoCardLine[] = facts.window === undefined
    ? []
    : [{ text: fill({ en: "Context window: {n} tokens ({p}% used)", es: "Ventana de contexto: {n} tokens ({p} % usado)" }, { n: facts.window, p: facts.percent ?? 0 }) }];
  return { kind: "context", title: { en: "Context", es: "Contexto" }, lines: [used, ...window] };
}

const usd = (value: number): string => `$${value.toFixed(value >= 1 ? 2 : 4)}`;
const minutes = (ms: number): string => `${Math.max(0, Math.round(ms / 60_000))} min`;

/** `/estadisticas` (P75): the session's main facts, as the stats panel's first rows. */
export function statsCard(stats: SessionStatsSnapshot): InfoCard {
  return {
    kind: "stats",
    title: { en: "Session statistics", es: "Estadísticas de la sesión" },
    lines: [
      { label: { en: "Session", es: "Sesión" }, text: fill(stats.turns === 1 ? { en: "{t} · {n} turn · {r} req.", es: "{t} · {n} turno · {r} pet." } : { en: "{t} · {n} turns · {r} req.", es: "{t} · {n} turnos · {r} pet." }, { t: minutes(stats.elapsedMs), n: stats.turns, r: stats.totalRequests }) },
      { label: { en: "Tokens", es: "Tokens" }, text: fill({ en: "{i} in / {o} out · {c} from cache", es: "{i} ent. / {o} sal. · {c} desde caché" }, { i: stats.totalPromptTokens, o: stats.totalCompletionTokens, c: stats.totalCachedTokens }) },
      { label: { en: "Cost", es: "Coste" }, text: stats.budgetUsd === undefined ? same(usd(stats.totalCostUsd)) : fill({ en: "{c} of {b}", es: "{c} de {b}" }, { c: usd(stats.totalCostUsd), b: usd(stats.budgetUsd) }) },
      { label: { en: "Work", es: "Trabajo" }, text: fill({ en: "{f} files (+{a} −{d}) · {k} commands · {s} subtasks", es: "{f} archivos (+{a} −{d}) · {k} comandos · {s} subtareas" }, { f: stats.filesEdited, a: stats.linesAdded, d: stats.linesRemoved, k: stats.commandsRun, s: stats.subtasksRun }) },
      { label: { en: "Loops", es: "Bucles" }, text: fill({ en: "{n} detected · {r} resolved", es: "{n} detectados · {r} resueltos" }, { n: stats.loopsDetected, r: stats.loopsResolved }) },
    ],
  };
}
