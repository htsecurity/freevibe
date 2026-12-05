import type { LostReason } from "../../agent/sandbox/types.js";
import type { AgentEvent, AnswerOrigin, AttemptSummary, LoopError, LoopQuestion, Notice, TurnSummary } from "../../agent/types.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import type { PrivacyClass } from "../../usage/types.js";
import { textWidth } from "../../tui/width.js";
import { spaces } from "../../tui/theme.js";
import { wrapText } from "../../tui/wrap.js";
import { clock, count, dotted, elapsed, failureText, indented, label, MAX_TEXT, originLabel, privacyBadge, SPACE, unreachable, type ViewContext } from "./format.js";

/**
 * The conversation as committed lines (spec §7.2, §7.5, §6.4, §6.7): the user's message, the answer
 * tag, reasoning, notices, errors and the turn summary. A13.11: every Notice variant and every
 * `stoppedBy` value has its own text (exhaustive switches); AgentEvent `sandbox` draws nothing until
 * S25. Streamed model text is S15's (createTerminalStripper + markdown); tool cards are tool-card.ts.
 */

const MARK = (): SafeText => ui({ en: " ", es: " " });

function line(glyph: SafeText, text: SafeText, ctx: ViewContext): SafeText[] {
  const head = joinSafe([MARK(), glyph, SPACE()]);
  const rows = wrapText(text, Math.max(1, ctx.width - textWidth(head)));
  return rows.map((row, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), row]));
}

/** ` › message` (the user's own input, multi-line). */
export function userLines(text: string, ctx: ViewContext): SafeText[] {
  return line(ctx.theme.style.accent(ctx.theme.glyph.prompt), stripTerminal(text), ctx);
}

/** ` ● provider › served model   badge`, badge right-aligned when it fits, else on the same line after ` · `. */
export function answerTag(origin: AnswerOrigin, privacy: PrivacyClass, ctx: ViewContext): SafeText[] {
  const left = joinSafe([MARK(), ctx.theme.glyph.active, SPACE(), originLabel(origin, ctx.theme)]);
  const badge = privacyBadge(privacy, ctx.theme, true);
  const gap = ctx.width - textWidth(left) - textWidth(badge);
  if (gap >= 2) return [joinSafe([left, spaces(gap), badge])];
  return line(ctx.theme.glyph.active, dotted([originLabel(origin, ctx.theme), badge]), ctx);
}

/** True when the tag must be printed: the provider or served model changed (§7.5). */
export function answerChanged(previous: AnswerOrigin | undefined, next: AnswerOrigin): boolean {
  return previous === undefined || previous.provider !== next.provider || (previous.served ?? previous.model) !== (next.served ?? next.model);
}

/** One dim line after the reasoning: `pensó 1.353 caracteres`. */
export function reasoningLine(chars: number, ctx: ViewContext): SafeText[] {
  return indented(ctx.theme.style.dim(uiFormat({ en: "thought {n} characters", es: "pensó {n} caracteres" }, { n: count(chars) })), ctx);
}

/* ───────────────────────── Spinner / status line (never model text) ───────────────────────── */

export function waitingStatus(target: { readonly provider: string; readonly model: string }, waitedMs: number): SafeText {
  return uiFormat(
    { en: "waiting for {p} › {m} · {t} · Esc to stop", es: "esperando a {p} › {m} · {t} · Esc para parar" },
    { p: label(target.provider), m: label(target.model, 60), t: elapsed(Math.floor(waitedMs / 1_000) * 1_000) },
  );
}

export function thinkingStatus(): SafeText {
  return ui({ en: "thinking…", es: "pensando…" });
}

/** `↪ gemini: límite (429) → probando groq › openai/gpt-oss-120b`. */
export function fallbackStatus(failed: AttemptSummary, next: { readonly provider: string; readonly model: string }, ctx: ViewContext): SafeText {
  return joinSafe([
    ctx.theme.glyph.fallback,
    SPACE(),
    uiFormat({ en: "{p}: {why} → trying {n} › {m}", es: "{p}: {why} → probando {n} › {m}" }, { p: label(failed.provider), why: failureText(failed.kind), n: label(next.provider), m: label(next.model, 60) }),
  ]);
}

/** §6.7: a short wait (≤ 120 s) before resending. */
export function countdownStatus(secondsLeft: number): SafeText {
  return uiFormat(
    { en: "every free AI for this model is at its limit: retrying in {n} s · Esc to stop", es: "todas las IA gratis de este modelo están en su límite: reintento en {n} s · Esc para parar" },
    { n: Math.max(0, Math.ceil(secondsLeft)) },
  );
}

/* ───────────────────────── Notices ───────────────────────── */

export function lostReasonText(reason: LostReason): SafeText {
  switch (reason) {
    case "docker-error":
      return ui({ en: "Docker returned an error", es: "Docker devolvió un error" });
    case "inspect-mismatch":
      return ui({ en: "the container was not the expected one", es: "el contenedor no era el esperado" });
    case "engine-changed":
      return ui({ en: "the Docker engine changed", es: "cambió el motor de Docker" });
    case "vm-changed":
      return ui({ en: "the virtual machine restarted or changed", es: "la máquina virtual se reinició o cambió" });
    case "vm-stopped":
      return ui({ en: "the virtual machine stopped", es: "la máquina virtual se paró" });
    case "timeout":
      return ui({ en: "Docker stopped answering in time", es: "Docker dejó de responder a tiempo" });
    default:
      return unreachable(reason);
  }
}

function waitingText(notice: Extract<Notice, { kind: "waiting" }>, ctx: ViewContext): SafeText {
  const t = clock(notice.until, ctx.timeZone);
  switch (notice.reason) {
    case "pace":
      return uiFormat({ en: "Paused until {t}: keeping to the pace you chose.", es: "En pausa hasta las {t}: va al ritmo que elegiste." }, { t });
    case "shared-hour":
      return uiFormat({ en: "Paused until {t}: keyless Kilo is close to 200 requests this hour on this computer.", es: "En pausa hasta las {t}: Kilo sin clave está cerca de 200 peticiones esta hora en este ordenador." }, { t });
    case "bench":
      return uiFormat({ en: "Paused until {t}: this task's AI is resting after a limit.", es: "En pausa hasta las {t}: la IA de esta tarea descansa tras un límite." }, { t });
    case "quota":
      return uiFormat({ en: "Paused until {t}: this task's free AI ran out.", es: "En pausa hasta las {t}: se acabó la IA gratis de esta tarea." }, { t });
    default:
      return unreachable(notice.reason);
  }
}

function retryText(reason: Extract<Notice, { kind: "retrying" }>["reason"]): SafeText {
  switch (reason) {
    case "empty":
      return ui({ en: "Empty answer: retrying once with another model.", es: "Respuesta vacía: reintento una vez con otro modelo." });
    case "stream_broken":
      return ui({ en: "The answer was cut off: retrying once.", es: "La respuesta se cortó: reintento una vez." });
    case "stall":
      return ui({ en: "No answer for too long: retrying once.", es: "Sin respuesta durante demasiado tiempo: reintento una vez." });
    case "context":
      return ui({ en: "It didn't fit the context: removing old messages and retrying once.", es: "No cabía en el contexto: quito mensajes antiguos y reintento una vez." });
    default:
      return unreachable(reason);
  }
}

function switchLines(notice: Extract<Notice, { kind: "provider-switch" }>, ctx: ViewContext): SafeText[] {
  const text = uiFormat({ en: "now answering: {to} (before: {from})", es: "ahora responde {to} (antes {from})" }, { to: originLabel(notice.to, ctx.theme), from: label(notice.from.provider) });
  const worse = ui({ en: "! privacy changes: check the badge in the footer", es: "! cambia la privacidad: mira el aviso del pie" });
  const shown = notice.privacyWorse ? ctx.theme.style.yellow(dotted([text, worse])) : ctx.theme.style.dim(text);
  return line(ctx.theme.glyph.fallback, shown, ctx);
}

function contextFullText(notice: Extract<Notice, { kind: "context-full" }>): SafeText {
  const est = notice.estimate !== undefined ? joinSafe([ui({ en: "≈", es: "≈" }), count(notice.estimate)]) : ui({ en: "?", es: "?" });
  const limit = notice.limit !== undefined ? count(notice.limit) : ui({ en: "?", es: "?" });
  return uiFormat(
    { en: "One message alone no longer fits the context ({e} of {l} tokens): nothing was sent. Use /compact or /new.", es: "Un solo mensaje ya no cabe en el contexto ({e} de {l} tokens): no se ha enviado nada. Usa /compactar o /nuevo." },
    { e: est, l: limit },
  );
}

/** Every notice as committed lines (A13.11: exhaustive). */
export function noticeLines(notice: Notice, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const warn = (text: SafeText): SafeText[] => line(theme.style.yellow(theme.glyph.warn), text, ctx);
  const info = (text: SafeText): SafeText[] => line(theme.style.dim(theme.glyph.idle), theme.style.dim(text), ctx);
  switch (notice.kind) {
    case "no-tools-used":
      return warn(uiFormat({ en: "This model didn't use the tools: no file was changed ({o}).", es: "Este modelo no ha usado las herramientas: no se ha cambiado ningún archivo ({o})." }, { o: notice.served !== undefined ? originLabel({ provider: notice.provider, model: notice.served, served: notice.served }, theme) : label(notice.provider) }));
    case "suggest-model-switch":
      return warn(ui({ en: "This model keeps ignoring the tools. Try another one with /model.", es: "Este modelo sigue sin usar las herramientas. Prueba otro con /modelo." }));
    case "pruned":
      return info(uiFormat({ en: "To fit the context, {n} old messages were left out (/context).", es: "Para que quepa en el contexto, he dejado fuera {n} mensajes antiguos (/contexto)." }, { n: count(notice.messages) }));
    case "silent-truncation":
      return warn(ui({ en: "The model seems to have received only part of the conversation (cut without notice). Use /compact or a larger context (/local).", es: "Parece que el modelo recibió solo parte de la conversación (recortada sin avisar). Usa /compactar o un contexto mayor (/local)." }));
    case "provider-switch":
      return switchLines(notice, ctx);
    case "near-quota":
      return warn(nearQuotaText(notice));
    case "chat-only":
      return warn(ui({ en: "This model can't use tools: I can answer, but not touch files. /model to change.", es: "Este modelo no sabe usar herramientas: puedo responder, pero no tocar archivos. /modelo para cambiar." }));
    case "length-cut":
      return warn(uiFormat({ en: "The answer hit the length limit: {n} tool calls were cut off and not run.", es: "La respuesta llegó al límite de longitud: {n} llamadas a herramientas se cortaron y no se ejecutaron." }, { n: count(notice.calls) }));
    case "retrying":
      return info(retryText(notice.reason));
    case "context-full":
      return warn(contextFullText(notice));
    case "waiting":
      return warn(waitingText(notice, ctx));
    case "landing":
      return info(ui({ en: "Close to this task's limit: the AI was asked to finish and summarise.", es: "Queda poco del límite de esta tarea: le he pedido a la IA que termine y resuma." }));
    case "sandbox-lost":
      return line(theme.style.red(theme.glyph.fail), uiFormat({ en: "The sandboxed copy stopped responding or changed ({r}). freevibe ran no command outside the copy.", es: "La copia aislada dejó de responder o cambió ({r}). freevibe no ejecutó ningún comando fuera de la copia." }, { r: lostReasonText(notice.reason) }), ctx);
    default:
      return unreachable(notice);
  }
}

/** "Kilo: 160* of 200 last hour, shared": the used number is our own count, so it carries `*` (rule 3). */
function nearQuotaText(notice: Extract<Notice, { kind: "near-quota" }>): SafeText {
  const base = uiFormat({ en: "{p}: {u}*/{l} {w}", es: "{p}: {u}*/{l} {w}" }, { p: label(notice.provider), u: count(notice.used), l: count(notice.limit), w: label(notice.window, 40) });
  return notice.shared ? joinSafe([base, ui({ en: " — shared with other traffic.", es: " — compartido con otro tráfico." })]) : joinSafe([base, ui({ en: ".", es: "." })]);
}

/* ───────────────────────── Turn summary ───────────────────────── */

function stopText(summary: TurnSummary): { readonly ok: boolean; readonly text: SafeText } {
  const stopped = summary.stoppedBy ?? "done";
  switch (stopped) {
    case "done":
      return { ok: true, text: ui({ en: "Done", es: "Hecho" }) };
    case "step-cap":
      return { ok: false, text: uiFormat({ en: "I stopped after {n} steps to save your quota; type “continue” to go on.", es: "Paré tras {n} pasos para no gastar tu cupo; escribe «sigue» para continuar." }, { n: count(summary.requests) }) };
    case "user":
      return { ok: false, text: ui({ en: "You stopped it.", es: "Lo paraste tú." }) };
    case "error":
      return { ok: false, text: ui({ en: "It stopped because of an error.", es: "Paró por un error." }) };
    case "quota":
      return { ok: false, text: ui({ en: "It stopped: no free AI is available right now.", es: "Paró: ahora no queda IA gratis disponible." }) };
    case "requests":
      return { ok: false, text: uiFormat({ en: "It stopped at your request limit ({n} requests).", es: "Paró al llegar a tu límite de peticiones ({n})." }, { n: count(summary.requests) }) };
    case "deadline":
      return { ok: false, text: ui({ en: "It stopped at the time limit you set.", es: "Paró a la hora límite que pusiste." }) };
    case "stuck":
      return { ok: false, text: ui({ en: "It stopped because it wasn't making progress.", es: "Paró porque no avanzaba." }) };
    case "sandbox-lost":
      return { ok: false, text: ui({ en: "The sandboxed copy stopped responding or changed. freevibe ran no command outside the copy.", es: "La copia aislada dejó de responder o cambió. freevibe no ejecutó ningún comando fuera de la copia." }) };
    default:
      return unreachable(stopped);
  }
}

function requestsText(summary: TurnSummary): SafeText {
  const providers = Object.entries(summary.byProvider).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const total = summary.requests === 1 ? ui({ en: "1 request", es: "1 petición" }) : uiFormat({ en: "{n} requests", es: "{n} peticiones" }, { n: count(summary.requests) });
  if (providers.length === 0) return total;
  const parts = joinSafe(providers.map(([name, n]) => uiFormat({ en: "{p} ×{n}", es: "{p} ×{n}" }, { p: label(name), n: count(n) })), ui({ en: ", ", es: ", " }));
  return joinSafe([total, ui({ en: " (", es: " (" }), parts, ui({ en: ")", es: ")" })]);
}

function filesText(summary: TurnSummary): SafeText | undefined {
  const files = summary.filesChanged.length;
  if (files === 0) return undefined;
  const added = summary.filesChanged.reduce((sum, file) => sum + file.added, 0);
  const removed = summary.filesChanged.reduce((sum, file) => sum + file.removed, 0);
  const noun = files === 1 ? ui({ en: "1 file", es: "1 archivo" }) : uiFormat({ en: "{n} files", es: "{n} archivos" }, { n: count(files) });
  return uiFormat({ en: "{f} (+{a} −{r})", es: "{f} (+{a} −{r})" }, { f: noun, a: count(added), r: count(removed) });
}

/** `✓ Hecho · 5 peticiones (kilo ×5) · 2 archivos (+31 −1) · 9,8 s` (A13.11: every stoppedBy). */
export function turnSummaryLines(summary: TurnSummary, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const stop = stopText(summary);
  const commands = summary.commandsRun > 0 ? (summary.commandsRun === 1 ? ui({ en: "1 command", es: "1 comando" }) : uiFormat({ en: "{n} commands", es: "{n} comandos" }, { n: count(summary.commandsRun) })) : undefined;
  const stats = dotted([requestsText(summary), filesText(summary), commands, elapsed(summary.ms)]);
  if (stop.ok) return line(theme.style.green(theme.glyph.ok), dotted([theme.style.bold(stop.text), stats]), ctx);
  const glyph = summary.stoppedBy === "error" || summary.stoppedBy === "sandbox-lost" ? theme.style.red(theme.glyph.fail) : theme.style.yellow(theme.glyph.warn);
  return [...line(glyph, stop.text, ctx), ...indented(theme.style.dim(stats), ctx)];
}

/* ───────────────────────── Errors ───────────────────────── */

function attemptLines(attempts: readonly AttemptSummary[], ctx: ViewContext): SafeText[] {
  return attempts.flatMap((attempt) => indented(uiFormat({ en: "{p} › {m}: {why}", es: "{p} › {m}: {why}" }, { p: label(attempt.provider), m: label(attempt.model, 60), why: failureText(attempt.kind) }), ctx));
}

export function loopErrorLines(error: LoopError, ctx: ViewContext): SafeText[] {
  const fail = (text: SafeText): SafeText[] => line(ctx.theme.style.red(ctx.theme.glyph.fail), text, ctx);
  switch (error.kind) {
    case "rate_limited":
      return [...fail(ui({ en: "Every free AI for this model is at its limit.", es: "Todas las IA gratis de este modelo están en su límite." })), ...attemptLines(error.attempts, ctx)];
    case "all_failed": {
      const auth = error.attempts.some((attempt) => attempt.kind === "auth");
      const next = auth ? ui({ en: "Check your account or key (/keys).", es: "Revisa tu cuenta o tu clave (/claves)." }) : ui({ en: "Try another model with /model.", es: "Prueba otro modelo con /modelo." });
      return [...fail(ui({ en: "No provider could answer:", es: "Ningún proveedor pudo responder:" })), ...attemptLines(error.attempts, ctx), ...indented(next, ctx)];
    }
    case "no_providers":
      return fail(ui({ en: "No provider for this model is ready: /setup or /local.", es: "Ningún proveedor de este modelo está listo: /setup o /local." }));
    case "http":
      return fail(uiFormat({ en: "The provider rejected the request ({s}): {m}", es: "El proveedor rechazó la petición ({s}): {m}" }, { s: error.status, m: label(error.message, MAX_TEXT) }));
    case "stream_broken":
      return fail(ui({ en: "The answer was cut off halfway (cut).", es: "La respuesta se cortó a mitad (cortado)." }));
    case "stall":
      return fail(ui({ en: "The provider stopped answering.", es: "El proveedor dejó de responder." }));
    case "aborted":
      return line(ctx.theme.style.yellow(ctx.theme.glyph.warn), ui({ en: "Stopped.", es: "Parado." }), ctx);
    case "network":
      return fail(uiFormat({ en: "freevibe couldn't reach its own gateway: {m}", es: "freevibe no pudo hablar con su propio gateway: {m}" }, { m: label(error.message, MAX_TEXT) }));
    case "malformed":
      return fail(uiFormat({ en: "{p} › {m} sent malformed tool calls 3 times in a row; stopping here. Try another model with /model.", es: "{p} › {m} envió llamadas mal formadas 3 veces seguidas; paro aquí. Prueba otro modelo con /modelo." }, { p: label(error.provider), m: label(error.model, 60) }));
    case "empty":
      return fail(uiFormat({ en: "{p} › {m} answered empty again. Try another model with /model.", es: "{p} › {m} volvió a responder vacío. Prueba otro modelo con /modelo." }, { p: label(error.provider), m: label(error.model, 60) }));
    default:
      return unreachable(error);
  }
}

/* ───────────────────────── Events ───────────────────────── */

/**
 * The committed lines for one loop event (A13.11: exhaustive over AgentEvent). Events that only
 * change the live region (step-start, upstream tracking, text, tool output, countdown) give none
 * here; `sandbox` gives none until S25 renders it. Tool cards come from tool-card.ts.
 */
export function eventLines(event: AgentEvent, ctx: ViewContext, previous?: AnswerOrigin): SafeText[] {
  switch (event.type) {
    case "answer":
      return answerChanged(previous, event.origin) ? answerTag(event.origin, event.privacy, ctx) : [];
    case "reasoning":
      return reasoningLine(event.chars, ctx);
    case "notice":
      return noticeLines(event.notice, ctx);
    case "turn-end":
      return turnSummaryLines(event.summary, ctx);
    case "error":
      return loopErrorLines(event.error, ctx);
    case "sandbox":
      return [];
    case "step-start":
    case "attempt":
    case "upstream":
    case "served-model":
    case "text":
    case "tool-start":
    case "tool-output":
    case "tool-end":
    case "countdown":
      return [];
    default:
      return unreachable(event);
  }
}

/* ───────────────────────── Questions (§6.4) ───────────────────────── */

/** What the user picked; S15 maps it to a LoopAnswer ("tell" opens the note input). */
export type QuestionChoice = "continue" | "stop" | "tell" | "retry-other-model";

/** `repeating` and `markup-leak` (the quota question is quota-card.ts). */
export function questionPrompt(question: Exclude<LoopQuestion, { kind: "quota" }>, ctx: ViewContext): ChoicePrompt<QuestionChoice> {
  switch (question.kind) {
    case "repeating":
      return {
        title: uiFormat({ en: "The model keeps repeating itself ({n} times)", es: "El modelo repite lo mismo ({n} veces)" }, { n: count(question.times) }),
        body: [uiFormat({ en: "Same call: {t}", es: "Misma llamada: {t}" }, { t: label(question.tool) })],
        options: [
          { label: ui({ en: "Continue", es: "Seguir" }), value: "continue" },
          { label: ui({ en: "Stop", es: "Parar" }), value: "stop" },
          { label: ui({ en: "Tell it something", es: "Decirle algo" }), value: "tell" },
        ],
        initialIndex: 0,
        cancelValue: "stop",
        tone: "normal",
      };
    case "markup-leak":
      return {
        title: ui({ en: "The model wrote tool calls as text", es: "El modelo escribió llamadas a herramientas como texto" }),
        body: [uiFormat({ en: "{o}: they were not run.", es: "{o}: no se han ejecutado." }, { o: originLabel(question.origin, ctx.theme) })],
        options: [
          { label: ui({ en: "Retry with another model", es: "Reintentar con otro modelo" }), value: "retry-other-model" },
          { label: ui({ en: "Stop", es: "Parar" }), value: "stop" },
        ],
        initialIndex: 0,
        cancelValue: "stop",
        tone: "normal",
      };
    default:
      return unreachable(question);
  }
}
