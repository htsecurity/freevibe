import type { LostReason } from "../../agent/sandbox/types.js";
import { coerceToolName } from "../../agent/tools/coerce.js";
import type { AgentEvent, AnswerOrigin, AttemptSummary, LoopError, LoopQuestion, Notice, ToolProgressEvent, TurnSummary } from "../../agent/types.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import type { PrivacyClass } from "../../usage/types.js";
import { textWidth } from "../../tui/width.js";
import { spaces } from "../../tui/theme.js";
import { wrapText } from "../../tui/wrap.js";
import { EMPTY_SAFE } from "../../lib/safe-text.js";
import { byteSize, clock, count, dotted, elapsed, failureText, indented, isAliasModel, label, MAX_TEXT, modelName, originLabel, priceBadge, SPACE, unreachable, type ModelFacts, type ViewContext } from "./format.js";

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
  return line(ctx.theme.style.accent(ctx.theme.glyph.prompt), ctx.theme.style.bold(stripTerminal(text)), ctx);
}

/**
 * One muted line when the answering model changes: `  Nemotron 3 Ultra · openrouter · gratis`.
 * The served model is named (rule 8); `(pedido)` marks an alias route whose real model is unknown.
 * Privacy is not repeated here: privacyNoticeLines says it once per provider.
 */
export function answerTag(origin: AnswerOrigin, _privacy: PrivacyClass, ctx: ViewContext, facts?: ModelFacts): SafeText[] {
  const { style } = ctx.theme;
  const raw = origin.served ?? origin.model;
  const requested = origin.served === undefined && isAliasModel(origin.model);
  const name = requested
    ? joinSafe([modelName(raw, facts), SPACE(), ui({ en: "(requested)", es: "(pedido)" })])
    : modelName(raw, facts);
  const text = dotted([name, label(origin.provider), facts ? priceBadge(facts, ctx.theme) : undefined]);
  return wrapText(style.textMuted(text), answerWidth(ctx)).map((row) => joinSafe([spaces(ANSWER_INDENT), row]));
}

/**
 * The privacy notice unless this provider already gave it for this class in the session. Keyed by
 * provider and class, so Ollama going from a local model to a `:cloud` one still warns.
 */
export function privacyNoticeOnce(seen: ReadonlySet<string>, provider: string, privacy: PrivacyClass, ctx: ViewContext): { readonly lines: SafeText[]; readonly seen: ReadonlySet<string> } {
  const key = `${provider}\u0000${privacy}`;
  if (seen.has(key)) return { lines: [], seen };
  return { lines: privacyNoticeLines(provider, privacy, ctx), seen: new Set([...seen, key]) };
}

/** What a provider's privacy class means for the user's prompts (said once, see privacyNoticeOnce). */
export function privacyNoticeLines(provider: string, privacy: PrivacyClass, ctx: ViewContext): SafeText[] {
  const p = label(provider);
  const text = ((): SafeText | undefined => {
    switch (privacy) {
      case "yes":
        return uiFormat({ en: "{p} may store or train on your prompts. For private code: /private", es: "{p} puede guardar o entrenar con tus prompts. Para código privado: /privado" }, { p });
      case "opt-out":
        return uiFormat({ en: "{p} trains on your prompts unless you opt out in your account.", es: "{p} entrena con tus prompts salvo que lo desactives en tu cuenta." }, { p });
      case "unknown":
        return uiFormat({ en: "{p}: privacy not confirmed; it may keep your prompts.", es: "{p}: privacidad sin confirmar; puede guardar tus prompts." }, { p });
      case "leaves-machine":
        return ui({ en: "Ollama Cloud: your prompts leave your computer.", es: "Ollama Cloud: tus prompts salen de tu ordenador." });
      case "no":
      case "local":
        return undefined;
      default:
        return unreachable(privacy);
    }
  })();
  if (text === undefined) return [];
  const { style, glyph } = ctx.theme;
  return marked(style.warning(glyph.warn), wrapText(style.warning(text), answerWidth(ctx)));
}

/** True when the tag must be printed: the provider or served model changed (§7.5). */
export function answerChanged(previous: AnswerOrigin | undefined, next: AnswerOrigin): boolean {
  return previous === undefined || previous.provider !== next.provider || (previous.served ?? previous.model) !== (next.served ?? next.model);
}

/** One dim line after the reasoning: `pensó 1.353 caracteres`. */
export function reasoningLine(chars: number, ctx: ViewContext): SafeText[] {
  return indented(ctx.theme.style.textMuted(uiFormat({ en: "thought {n} characters", es: "pensó {n} caracteres" }, { n: count(chars) })), ctx);
}

/* ───────────────────────── Spinner / status line (never model text) ───────────────────────── */

/** The Esc hint lives in the status bar (footer.ts hintSegment) while a turn runs, not here too (F5). */
export function waitingStatus(target: { readonly provider: string; readonly name: SafeText }, waitedMs: number): SafeText {
  return uiFormat(
    { en: "waiting for {p} › {m} · {t}", es: "esperando a {p} › {m} · {t}" },
    { p: label(target.provider), m: target.name, t: elapsed(Math.floor(waitedMs / 1_000) * 1_000) },
  );
}

/** The live part of the thinking status: time since the phase started and the model answering. */
export interface StatusTimer {
  readonly elapsedMs: number;
  readonly model: SafeText;
}

export function thinkingStatus(chars?: number, timer?: StatusTimer): SafeText {
  if (timer) {
    const t = elapsed(Math.floor(timer.elapsedMs / 1_000) * 1_000);
    return chars !== undefined && chars > 0
      ? uiFormat({ en: "thinking… {n} chars · {m} · {t}", es: "pensando… {n} car. · {m} · {t}" }, { n: count(chars), m: timer.model, t })
      : uiFormat({ en: "thinking… · {m} · {t}", es: "pensando… · {m} · {t}" }, { m: timer.model, t });
  }
  if (chars !== undefined && chars > 0) {
    return uiFormat({ en: "thinking… {n} chars", es: "pensando… {n} car." }, { n: count(chars) });
  }
  return ui({ en: "thinking…", es: "pensando…" });
}

/** Characters of a streamed path shown in the status line. */
const STATUS_PATH_CHARS = 60;

/**
 * The live line while a model writes a tool call: `✎ escribiendo src/app.ts… 4,1 kB` (the path shows
 * once its string has closed; edits say "editando", any other tool "preparando <tool>").
 */
export function writingStatus(progress: Pick<ToolProgressEvent, "name" | "chars" | "path">, ctx: ViewContext): SafeText {
  const size = byteSize(progress.chars);
  const path = progress.path === undefined ? undefined : label(progress.path, STATUS_PATH_CHARS);
  return joinSafe([ctx.theme.style.accent(ctx.theme.glyph.write), SPACE(), writingText(progress.name, path, size)]);
}

/** The verb comes from the tool (aliases such as `write` or `str_replace` included), never from a path. */
function writingText(name: string, path: SafeText | undefined, size: SafeText): SafeText {
  const tool = coerceToolName(name);
  if (tool === "edit_file") {
    return path ? uiFormat({ en: "editing {p}… {s}", es: "editando {p}… {s}" }, { p: path, s: size }) : uiFormat({ en: "editing… {s}", es: "editando… {s}" }, { s: size });
  }
  if (tool === "write_file") {
    return path ? uiFormat({ en: "writing {p}… {s}", es: "escribiendo {p}… {s}" }, { p: path, s: size }) : uiFormat({ en: "writing… {s}", es: "escribiendo… {s}" }, { s: size });
  }
  return uiFormat({ en: "preparing {t}… {s}", es: "preparando {t}… {s}" }, { t: label(name || "tool", 32), s: size });
}

/** One faint line before a step's output: `✻ Pensó 2,3 s · Ctrl+T` (the full thought is one key away). */
export function thoughtSummaryLines(ms: number, _chars: number, ctx: ViewContext): SafeText[] {
  const { style, glyph } = ctx.theme;
  const text = uiFormat({ en: "Thought for {t} · Ctrl+T", es: "Pensó {t} · Ctrl+T" }, { t: elapsed(ms) });
  return marked(style.textFaint(glyph.thought), wrapText(style.textFaint(text), answerWidth(ctx)));
}

/* ───────────────────────── Assistant answers ───────────────────────── */

/** Cells the answer marker takes (`● ` on the first row, two spaces after). */
export const ANSWER_INDENT = 2;

/** The cells an answer row may use once the marker or indent is in front of it. */
export function answerWidth(ctx: Pick<ViewContext, "width">): number {
  return Math.max(1, ctx.width - ANSWER_INDENT);
}

const isBlank = (row: SafeText): boolean => row.trim().length === 0;

/** `glyph ` in front of the first row, the two-space indent in front of the others (column 0). */
function marked(glyph: SafeText, rows: readonly SafeText[]): SafeText[] {
  return rows.map((row, index) => joinSafe([index === 0 ? joinSafe([glyph, SPACE()]) : spaces(ANSWER_INDENT), row]));
}

/**
 * Rows of an assistant message, already rendered and wrapped to answerWidth, laid out like Claude
 * Code: the message's first row gets an accent `●` and a space, every other row a two-space indent.
 * `first` says whether these rows open the message; then leading blank rows are dropped, so a bare
 * marker is never printed. Blank rows stay empty (no trailing spaces).
 */
export function answerLines(rows: readonly SafeText[], first: boolean, ctx: ViewContext): SafeText[] {
  const start = first ? rows.findIndex((row) => !isBlank(row)) : 0;
  if (start === -1) return [];
  const marker = joinSafe([ctx.theme.style.accent(ctx.theme.glyph.active), SPACE()]);
  const indent = spaces(ANSWER_INDENT);
  return rows.slice(start).map((row, index) => {
    if (isBlank(row)) return EMPTY_SAFE;
    return joinSafe([first && index === 0 ? marker : indent, row]);
  });
}

const THOUGHT_MAX_LINES = 400;

/** The full thought, dim and wrapped under a heading. Model text: never styled by markdown. */
export function thoughtBlockLines(index: number, total: number, text: string, ctx: ViewContext): SafeText[] {
  const head = uiFormat({ en: "Thought {i} of {n}", es: "Pensamiento {i} de {n}" }, { i: count(index), n: count(total) });
  const body = wrapText(ctx.theme.style.textMuted(stripTerminal(text)), Math.max(10, ctx.width - 3))
    .slice(0, THOUGHT_MAX_LINES)
    .map((row) => joinSafe([spaces(3), row]));
  return [EMPTY_SAFE, ...line(ctx.theme.style.info(ctx.theme.glyph.idle), ctx.theme.style.bold(head), ctx), ...body, EMPTY_SAFE];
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
  const shown = notice.privacyWorse ? ctx.theme.style.warning(dotted([text, worse])) : ctx.theme.style.textMuted(text);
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

/** R4-1: a summary or wrap-up answered with a tool call; nothing ran. */
function forkToolCallText(notice: Extract<Notice, { kind: "fork-tool-call" }>): SafeText {
  const f = notice.fork === "summary" ? ui({ en: "summarizing", es: "resumir" }) : ui({ en: "wrapping up", es: "cerrar la tarea" });
  switch (notice.action) {
    case "text":
      return uiFormat({ en: "The AI tried to use a tool while {f}: it was not run and its text was kept.", es: "La IA intentó usar una herramienta al {f}: no se ejecutó y se usó su texto." }, { f });
    case "retry":
      return uiFormat({ en: "The AI tried to use a tool while {f}: it was not run; asking it again to answer without tools.", es: "La IA intentó usar una herramienta al {f}: no se ejecutó; le pido de nuevo que responda sin herramientas." }, { f });
    case "no-tools":
      return uiFormat({ en: "The AI tried to use a tool while {f} again: it was not run; sending the request without tools.", es: "La IA volvió a intentar usar una herramienta al {f}: no se ejecutó; envío la petición sin herramientas." }, { f });
    case "not-run":
      return uiFormat({ en: "The AI tried to use a tool while {f}: it was not run (request limit reached).", es: "La IA intentó usar una herramienta al {f}: no se ejecutó (límite de peticiones alcanzado)." }, { f });
    default:
      return unreachable(notice.action);
  }
}

/** Every notice as committed lines (A13.11: exhaustive). */
export function noticeLines(notice: Notice, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const warn = (text: SafeText): SafeText[] => line(theme.style.warning(theme.glyph.warn), text, ctx);
  const info = (text: SafeText): SafeText[] => line(theme.style.textMuted(theme.glyph.idle), theme.style.textMuted(text), ctx);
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
      return line(theme.style.danger(theme.glyph.fail), uiFormat({ en: "The sandboxed copy stopped responding or changed ({r}). freevibe ran no command outside the copy.", es: "La copia aislada dejó de responder o cambió ({r}). freevibe no ejecutó ningún comando fuera de la copia." }, { r: lostReasonText(notice.reason) }), ctx);
    case "loop-detected":
      return warn(notice.advisorUsed
        ? uiFormat({ en: "Loop detected ({k}): {s} · advisor {a} stepped in.", es: "Bucle detectado ({k}): {s} · intervino el asesor {a}." }, { k: label(notice.loopKind, 24), s: label(notice.summary, 140), a: label(notice.advisorUsed, 40) })
        : uiFormat({ en: "Loop detected ({k}): {s}", es: "Bucle detectado ({k}): {s}" }, { k: label(notice.loopKind, 24), s: label(notice.summary, 140) }));
    case "premium-window":
      return warn(uiFormat(
        {
          en: "Long request to a premium model: ~{t} tokens ≈ {c} without cache. freevibe trims what it sends and aims at about {cap} per request with the cache (change it in /settings); requests that trim old messages or summarize cost more. /compact shrinks the conversation; /maxcost caps the total.",
          es: "Petición larga a un modelo premium: ~{t} tokens ≈ {c} sin caché. freevibe recorta lo que envía y apunta a unos {cap} por petición con la caché (cámbialo en /ajustes); las que recortan mensajes antiguos o resumen cuestan más. /compactar reduce la conversación; /maxcost limita el total.",
        },
        { t: count(notice.promptTokens), c: label(formatUsd(notice.costUsd), 16), cap: label(formatUsd(notice.stepCapUsd), 16) },
      ));
    case "advisor-unavailable":
      return warn(notice.fallback === undefined
        ? uiFormat({ en: "advisor unavailable ({r})", es: "asesor no disponible ({r})" }, { r: label(notice.reason, 24) })
        : uiFormat({ en: "advisor unavailable ({r}) · {m} reflected on its own instead", es: "asesor no disponible ({r}) · {m} ha reflexionado por su cuenta" }, { r: label(notice.reason, 24), m: label(notice.fallback, 60) }));
    case "fork-tool-call":
      return info(forkToolCallText(notice));
    case "escalated":
      return warn(uiFormat({ en: "{r}: switching to the stronger model {to} for the rest of this turn (was {from}).", es: "{r}: paso al modelo más potente {to} durante el resto de este turno (antes {from})." }, { r: escalationReasonText(notice.reason), to: label(notice.to, 60), from: label(notice.from, 60) }));
    default:
      return unreachable(notice);
  }
}

function escalationReasonText(reason: Extract<Notice, { kind: "escalated" }>["reason"]): SafeText {
  switch (reason) {
    case "repeat":
      return ui({ en: "Same result again and again", es: "El mismo resultado una y otra vez" });
    case "loop":
      return ui({ en: "Still looping", es: "Sigue en bucle" });
    case "empty":
      return ui({ en: "Two empty answers", es: "Dos respuestas vacías" });
    case "malformed":
      return ui({ en: "Three broken tool calls", es: "Tres llamadas a herramientas mal formadas" });
    default:
      return unreachable(reason);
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
    case "budget":
      return { ok: false, text: ui({ en: "It stopped at your cost limit for this session (/maxcost).", es: "Paró al llegar al tope de gasto de esta sesión (/maxcost)." }) };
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
  if (stop.ok) return line(theme.style.success(theme.glyph.ok), dotted([theme.style.bold(stop.text), stats]), ctx);
  const glyph = summary.stoppedBy === "error" || summary.stoppedBy === "sandbox-lost" ? theme.style.danger(theme.glyph.fail) : theme.style.warning(theme.glyph.warn);
  return [...line(glyph, stop.text, ctx), ...indented(theme.style.textMuted(stats), ctx)];
}

/* ───────────────────────── Errors ───────────────────────── */

function attemptLines(attempts: readonly AttemptSummary[], ctx: ViewContext): SafeText[] {
  return attempts.flatMap((attempt) => indented(uiFormat({ en: "{p} › {m}: {why}", es: "{p} › {m}: {why}" }, { p: label(attempt.provider), m: label(attempt.model, 60), why: failureText(attempt.kind) }), ctx));
}

export function loopErrorLines(error: LoopError, ctx: ViewContext): SafeText[] {
  const fail = (text: SafeText): SafeText[] => line(ctx.theme.style.danger(ctx.theme.glyph.fail), text, ctx);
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
      return line(ctx.theme.style.warning(ctx.theme.glyph.warn), ui({ en: "Stopped.", es: "Parado." }), ctx);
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
    case "advisor":
      return line(ctx.theme.style.info(ctx.theme.glyph.active), ctx.theme.style.info(uiFormat({ en: "advisor {m} ({r})", es: "asesor {m} ({r})" }, { m: label(event.model, 48), r: label(event.reason, 60) })), ctx);
    case "subtask-start":
      return line(ctx.theme.style.info(ctx.theme.glyph.active), ctx.theme.style.info(uiFormat({ en: "subtask [{r}] › {m}: {t}", es: "subtarea [{r}] › {m}: {t}" }, { r: label(event.role, 16), m: label(event.model, 48), t: label(event.task, 80) })), ctx);
    case "subtask-end":
      return indented(ctx.theme.style.textMuted(uiFormat({ en: "subtask [{r}] {s}", es: "subtarea [{r}] {s}" }, { r: label(event.role, 16), s: event.ok ? ui({ en: "done", es: "lista" }) : ui({ en: "failed", es: "falló" }) })), ctx);
    case "step-start":
    case "attempt":
    case "upstream":
    case "served-model":
    case "text":
    case "tool-progress":
    case "tool-start":
    case "tool-output":
    case "tool-end":
    case "countdown":
    case "request-done":
      return [];
    default:
      return unreachable(event);
  }
}

/* ───────────────────────── Questions (§6.4) ───────────────────────── */

/** What the user picked; S15 maps it to a LoopAnswer ("tell" opens the note input). */
export type QuestionChoice = "continue" | "stop" | "tell" | "retry-other-model";

/** `repeating`, `markup-leak` and `spend-checkpoint` (the quota question is quota-card.ts). */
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
    case "spend-checkpoint":
      return {
        title: uiFormat({ en: "This session has spent ~{s}", es: "Esta sesión lleva ~{s} gastados" }, { s: label(formatUsd(question.spentUsd), 16) }),
        body: [
          uiFormat({ en: "freevibe pauses every {e} spent so you decide whether to go on.", es: "freevibe se para cada {e} gastados para que decidas si sigue." }, { e: label(formatUsd(question.everyUsd), 16) }),
          ui({ en: "Set a cap with /maxcost to stop asking.", es: "Pon un tope con /maxcost para que no vuelva a preguntar." }),
        ],
        options: [
          { label: ui({ en: "Stop", es: "Parar" }), value: "stop" },
          { label: ui({ en: "Continue", es: "Seguir" }), value: "continue" },
        ],
        initialIndex: 0,
        cancelValue: "stop",
        tone: "normal",
      };
    default:
      return unreachable(question);
  }
}
