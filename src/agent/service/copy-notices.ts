/**
 * Notice texts (web spec §1.2 copy.ts, P70–P72): the 18 core `Notice` kinds, the privacy-once line and the
 * outside-computer warning, as static `Localized` templates. The TUI fills them with its own sanitizers
 * (`uiFormat` + `label`, turn.ts and controller.ts); `noticeText` fills them with plain values for the web.
 * The words are the TUI's. Pure; values come from core (providers, models, counts, a loop summary).
 */
import type { LostReason } from "../sandbox/types.js";
import type { Notice } from "../types.js";
import type { PrivacyClass } from "../../usage/types.js";
import { formatUsd } from "../orchestrator/pricing.js";
import { clockTime } from "../../usage/reset-time.js";
import { fill, joinLocalized, same, type FillValue, type Localized } from "./card-spec.js";

export const NOTICE_COPY = {
  noToolsUsed: { en: "This model didn't use the tools: no file was changed ({o}).", es: "Este modelo no ha usado las herramientas: no se ha cambiado ningún archivo ({o})." },
  suggestModelSwitch: { en: "This model keeps ignoring the tools. Try another one with /model.", es: "Este modelo sigue sin usar las herramientas. Prueba otro con /modelo." },
  pruned: { en: "To fit the context, {n} old messages were left out (/context).", es: "Para que quepa en el contexto, he dejado fuera {n} mensajes antiguos (/contexto)." },
  silentTruncation: {
    en: "The model seems to have received only part of the conversation (cut without notice). Use /compact or a larger context (/local).",
    es: "Parece que el modelo recibió solo parte de la conversación (recortada sin avisar). Usa /compactar o un contexto mayor (/local).",
  },
  providerSwitch: { en: "now answering: {to} (before: {from})", es: "ahora responde {to} (antes {from})" },
  privacyWorse: { en: "! privacy changes: check the badge in the footer", es: "! cambia la privacidad: mira el aviso del pie" },
  nearQuota: { en: "{p}: {u}*/{l} {w}", es: "{p}: {u}*/{l} {w}" },
  nearQuotaShared: { en: " — shared with other traffic.", es: " — compartido con otro tráfico." },
  chatOnly: { en: "This model can't use tools: I can answer, but not touch files. /model to change.", es: "Este modelo no sabe usar herramientas: puedo responder, pero no tocar archivos. /modelo para cambiar." },
  lengthCut: { en: "The answer hit the length limit: {n} tool calls were cut off and not run.", es: "La respuesta llegó al límite de longitud: {n} llamadas a herramientas se cortaron y no se ejecutaron." },
  contextFull: {
    en: "One message alone no longer fits the context ({e} of {l} tokens): nothing was sent. Use /compact or /new.",
    es: "Un solo mensaje ya no cabe en el contexto ({e} de {l} tokens): no se ha enviado nada. Usa /compactar o /nuevo.",
  },
  landing: { en: "Close to this task's limit: the AI was asked to finish and summarise.", es: "Queda poco del límite de esta tarea: le he pedido a la IA que termine y resuma." },
  sandboxLost: { en: "The sandboxed copy stopped responding or changed ({r}). freevibe ran no command outside the copy.", es: "La copia aislada dejó de responder o cambió ({r}). freevibe no ejecutó ningún comando fuera de la copia." },
  loopDetected: { en: "Loop detected ({k}): {s}", es: "Bucle detectado ({k}): {s}" },
  loopDetectedAdvisor: { en: "Loop detected ({k}): {s} · advisor {a} stepped in.", es: "Bucle detectado ({k}): {s} · intervino el asesor {a}." },
  premiumWindow: {
    en: "Long request to a premium model: ~{t} tokens ≈ {c} without cache. freevibe trims what it sends and aims at about {cap} per request with the cache (change it in /settings); requests that trim old messages or summarize cost more. /compact shrinks the conversation; /maxcost caps the total.",
    es: "Petición larga a un modelo premium: ~{t} tokens ≈ {c} sin caché. freevibe recorta lo que envía y apunta a unos {cap} por petición con la caché (cámbialo en /ajustes); las que recortan mensajes antiguos o resumen cuestan más. /compactar reduce la conversación; /presupuesto limita el total.",
  },
  advisorUnavailable: { en: "advisor unavailable ({r})", es: "asesor no disponible ({r})" },
  advisorUnavailableFallback: { en: "advisor unavailable ({r}) · {m} reflected on its own instead", es: "asesor no disponible ({r}) · {m} ha reflexionado por su cuenta" },
  /** After a model id the router did not confirm (an alias route). */
  requested: { en: "(requested)", es: "(pedido)" },
  escalated: { en: "{r}: switching to the stronger model {to} for the rest of this turn (was {from}).", es: "{r}: paso al modelo más potente {to} durante el resto de este turno (antes {from})." },
} as const;

/** R4-1: a summary or wrap-up answered with a tool call; nothing ran. `{f}` is the fork's name below. */
export const NOTICE_FORK_COPY = {
  summary: { en: "summarizing", es: "resumir" },
  "wrap-up": { en: "wrapping up", es: "cerrar la tarea" },
  text: { en: "The AI tried to use a tool while {f}: it was not run and its text was kept.", es: "La IA intentó usar una herramienta al {f}: no se ejecutó y se usó su texto." },
  retry: { en: "The AI tried to use a tool while {f}: it was not run; asking it again to answer without tools.", es: "La IA intentó usar una herramienta al {f}: no se ejecutó; le pido de nuevo que responda sin herramientas." },
  "no-tools": { en: "The AI tried to use a tool while {f} again: it was not run; sending the request without tools.", es: "La IA volvió a intentar usar una herramienta al {f}: no se ejecutó; envío la petición sin herramientas." },
  "not-run": { en: "The AI tried to use a tool while {f}: it was not run (request limit reached).", es: "La IA intentó usar una herramienta al {f}: no se ejecutó (límite de peticiones alcanzado)." },
} as const satisfies Record<Extract<Notice, { kind: "fork-tool-call" }>["fork" | "action"], Localized>;

export const NOTICE_RETRY_COPY = {
  empty: { en: "Empty answer: retrying once with another model.", es: "Respuesta vacía: reintento una vez con otro modelo." },
  stream_broken: { en: "The answer was cut off: retrying once.", es: "La respuesta se cortó: reintento una vez." },
  stall: { en: "No answer for too long: retrying once.", es: "Sin respuesta durante demasiado tiempo: reintento una vez." },
  context: { en: "It didn't fit the context: removing old messages and retrying once.", es: "No cabía en el contexto: quito mensajes antiguos y reintento una vez." },
} as const satisfies Record<Extract<Notice, { kind: "retrying" }>["reason"], Localized>;

export const NOTICE_WAITING_COPY = {
  pace: { en: "Paused until {t}: keeping to the pace you chose.", es: "En pausa hasta las {t}: va al ritmo que elegiste." },
  "shared-hour": { en: "Paused until {t}: keyless Kilo is close to 200 requests this hour on this computer.", es: "En pausa hasta las {t}: Kilo sin clave está cerca de 200 peticiones esta hora en este ordenador." },
  bench: { en: "Paused until {t}: this task's AI is resting after a limit.", es: "En pausa hasta las {t}: la IA de esta tarea descansa tras un límite." },
  quota: { en: "Paused until {t}: this task's free AI ran out.", es: "En pausa hasta las {t}: se acabó la IA gratis de esta tarea." },
} as const satisfies Record<Extract<Notice, { kind: "waiting" }>["reason"], Localized>;

/** The sandbox-lost notice's reasons (the TUI's words; copy-sandbox.ts has the /sandbox failure line's own). */
export const NOTICE_LOST_REASONS = {
  "docker-error": { en: "Docker returned an error", es: "Docker devolvió un error" },
  "inspect-mismatch": { en: "the container was not the expected one", es: "el contenedor no era el esperado" },
  "engine-changed": { en: "the Docker engine changed", es: "cambió el motor de Docker" },
  "vm-changed": { en: "the virtual machine restarted or changed", es: "la máquina virtual se reinició o cambió" },
  "vm-stopped": { en: "the virtual machine stopped", es: "la máquina virtual se paró" },
  timeout: { en: "Docker stopped answering in time", es: "Docker dejó de responder a tiempo" },
} as const satisfies Record<LostReason, Localized>;

export const NOTICE_ESCALATION_REASONS = {
  repeat: { en: "Same result again and again", es: "El mismo resultado una y otra vez" },
  loop: { en: "Still looping", es: "Sigue en bucle" },
  empty: { en: "Two empty answers", es: "Dos respuestas vacías" },
  malformed: { en: "Three broken tool calls", es: "Tres llamadas a herramientas mal formadas" },
} as const satisfies Record<Extract<Notice, { kind: "escalated" }>["reason"], Localized>;

/** The privacy-once line (P70) per class that warns; `{p}` is the provider. Private classes say nothing. */
export const PRIVACY_NOTICE_COPY = {
  yes: { en: "{p} may store or train on your messages. For private code: /private", es: "{p} puede guardar o entrenar con tus mensajes. Para código privado: /privado" },
  "opt-out": { en: "{p} trains on your messages unless you opt out in your account.", es: "{p} entrena con tus mensajes salvo que lo desactives en tu cuenta." },
  unknown: { en: "{p}: privacy not confirmed; it may keep your messages.", es: "{p}: privacidad sin confirmar; puede guardar tus mensajes." },
  "leaves-machine": { en: "Ollama Cloud: your messages leave your computer.", es: "Ollama Cloud: tus mensajes salen de tu ordenador." },
} as const satisfies Partial<Record<PrivacyClass, Localized>>;

/** `notice {kind:"outside-computer"}` (P71): a network command on the host, outside the sandbox. */
export const OUTSIDE_COMPUTER_NOTICE = {
  en: "! No sandbox: this command runs on your computer and can send data out. Isolate it with /sandbox.",
  es: "! Sin sandbox: este comando se ejecuta en tu ordenador y puede enviar datos fuera. Aíslalo con /sandbox.",
} as const;

/**
 * The host-commands line (Task 9): once per session, before the first command approval on the host, in
 * place of the welcome's old «Más seguro: /sandbox» warning.
 */
export const HOST_COMMANDS_NOTICE = {
  en: "Commands run on your computer. To isolate them, use /sandbox.",
  es: "Los comandos se ejecutan en tu ordenador. Para aislarlos, usa /sandbox.",
} as const;

/** A write-epoch bump failed (F4, S3-R1-04): this write stays local, other agents miss it. `{r}` is the redacted reason. */
export const WRITE_EPOCH_COPY = {
  failed: {
    en: "Could not tell other freevibe agents about this change ({r}): one working in this folder may run the project's code without asking.",
    es: "No se pudo avisar a otros agentes de freevibe de este cambio ({r}): uno que trabaje en esta carpeta podría ejecutar el código del proyecto sin preguntar.",
  },
} as const;

/** The privacy-once line for this class, or undefined when the class needs none. */
export function privacyNoticeText(provider: string, privacy: PrivacyClass): Localized | undefined {
  if (privacy === "no" || privacy === "local") return undefined;
  return fill(PRIVACY_NOTICE_COPY[privacy], { p: provider });
}

/** `provider › model` as the TUI's origin label writes it (plain); an unconfirmed model is marked "(pedido)". */
function origin(provider: string, model: string, served = true): Localized {
  const text = same(`${provider} › ${model}`);
  return served ? text : joinLocalized([text, NOTICE_COPY.requested], " ");
}

/** The template and values of one notice (everything except the kinds with extra parts). */
function templateOf(notice: Notice, timeZone: string): { readonly template: Localized; readonly values?: Readonly<Record<string, FillValue>> } {
  switch (notice.kind) {
    case "no-tools-used": return { template: NOTICE_COPY.noToolsUsed, values: { o: notice.served !== undefined ? origin(notice.provider, notice.served) : notice.provider } };
    case "suggest-model-switch": return { template: NOTICE_COPY.suggestModelSwitch };
    case "pruned": return { template: NOTICE_COPY.pruned, values: { n: notice.messages } };
    case "silent-truncation": return { template: NOTICE_COPY.silentTruncation };
    case "provider-switch": return { template: NOTICE_COPY.providerSwitch, values: { to: origin(notice.to.provider, notice.to.served ?? notice.to.model, notice.to.served !== undefined), from: notice.from.provider } };
    case "near-quota": return { template: NOTICE_COPY.nearQuota, values: { p: notice.provider, u: notice.used, l: notice.limit, w: notice.window } };
    case "chat-only": return { template: NOTICE_COPY.chatOnly };
    case "length-cut": return { template: NOTICE_COPY.lengthCut, values: { n: notice.calls } };
    case "retrying": return { template: NOTICE_RETRY_COPY[notice.reason] };
    case "context-full": return { template: NOTICE_COPY.contextFull, values: { e: notice.estimate !== undefined ? fill(same("≈{n}"), { n: notice.estimate }) : "?", l: notice.limit ?? "?" } };
    case "waiting": return { template: NOTICE_WAITING_COPY[notice.reason], values: { t: clockTime(notice.until, timeZone) } };
    case "landing": return { template: NOTICE_COPY.landing };
    case "sandbox-lost": return { template: NOTICE_COPY.sandboxLost, values: { r: NOTICE_LOST_REASONS[notice.reason] } };
    case "loop-detected": return notice.advisorUsed === undefined
      ? { template: NOTICE_COPY.loopDetected, values: { k: notice.loopKind, s: notice.summary } }
      : { template: NOTICE_COPY.loopDetectedAdvisor, values: { k: notice.loopKind, s: notice.summary, a: notice.advisorUsed } };
    case "premium-window": return { template: NOTICE_COPY.premiumWindow, values: { t: notice.promptTokens, c: formatUsd(notice.costUsd), cap: formatUsd(notice.stepCapUsd) } };
    case "advisor-unavailable": return notice.fallback === undefined
      ? { template: NOTICE_COPY.advisorUnavailable, values: { r: notice.reason } }
      : { template: NOTICE_COPY.advisorUnavailableFallback, values: { r: notice.reason, m: notice.fallback } };
    case "escalated": return { template: NOTICE_COPY.escalated, values: { r: NOTICE_ESCALATION_REASONS[notice.reason], to: notice.to, from: notice.from } };
    case "fork-tool-call": return { template: NOTICE_FORK_COPY[notice.action], values: { f: NOTICE_FORK_COPY[notice.fork] } };
    default: {
      const never: never = notice;
      return never;
    }
  }
}

/** A core notice's words for the web (P72), filled; `timeZone` formats the `waiting` notice's time. */
export function noticeText(notice: Notice, timeZone: string): Localized {
  const { template, values } = templateOf(notice, timeZone);
  const text = fill(template, values ?? {});
  if (notice.kind === "provider-switch" && notice.privacyWorse) return joinLocalized([text, NOTICE_COPY.privacyWorse], " · ");
  if (notice.kind === "near-quota") return joinLocalized([text, notice.shared ? NOTICE_COPY.nearQuotaShared : same(".")]);
  return text;
}
