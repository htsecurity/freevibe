import type { LostReason } from "../../agent/sandbox/types.js";
import { coerceToolName } from "../../agent/tools/coerce.js";
import type { AgentEvent, AnswerOrigin, AttemptSummary, LoopError, LoopQuestion, Notice, ToolProgressEvent, TurnSummary } from "../../agent/types.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { modelFailedReason, questionCard } from "../../agent/service/cards.js";
import { HOST_COMMANDS_NOTICE, MODEL_FAILED_COPY, NOTICE_COPY, NOTICE_ESCALATION_REASONS, NOTICE_FORK_COPY, NOTICE_LOST_REASONS, NOTICE_RETRY_COPY, NOTICE_WAITING_COPY, PRIVACY_NOTICE_COPY, QUESTION_COPY } from "../../agent/service/copy.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import type { PrivacyClass } from "../../usage/types.js";
import { textWidth } from "../../tui/width.js";
import { spaces } from "../../tui/theme.js";
import { wrapText } from "../../tui/wrap.js";
import { EMPTY_SAFE } from "../../lib/safe-text.js";
import { byteSize, cardText, clock, count, dotted, elapsed, failureText, indented, isAliasModel, label, MAX_TEXT, modelName, originLabel, priceBadge, SPACE, unreachable, type ModelFacts, type ViewContext } from "./format.js";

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
export function answerTag(origin: AnswerOrigin, _privacy: PrivacyClass, ctx: ViewContext, facts?: ModelFacts, providerName?: string): SafeText[] {
  const { style } = ctx.theme;
  const raw = origin.served ?? origin.model;
  const requested = origin.served === undefined && isAliasModel(origin.model);
  const name = requested
    ? joinSafe([modelName(raw, facts), SPACE(), ui({ en: "(requested)", es: "(pedido)" })])
    : modelName(raw, facts);
  // The provider's catalog name (Kilo), not its id (kilo), when the caller knows it.
  const text = dotted([name, label(providerName ?? origin.provider, 40), facts ? priceBadge(facts, ctx.theme) : undefined]);
  return wrapText(style.textMuted(text), answerWidth(ctx)).map((row) => joinSafe([spaces(ANSWER_INDENT), row]));
}

/**
 * The privacy notice unless this provider already gave it for this class in the session. Keyed by
 * provider and class, so Ollama going from a local model to a `:cloud` one still warns.
 */
export function privacyNoticeOnce(seen: ReadonlySet<string>, provider: string, privacy: PrivacyClass, ctx: ViewContext, providerName?: string): { readonly lines: SafeText[]; readonly seen: ReadonlySet<string> } {
  const key = `${provider}\u0000${privacy}`;
  if (seen.has(key)) return { lines: [], seen };
  return { lines: privacyNoticeLines(provider, privacy, ctx, providerName), seen: new Set([...seen, key]) };
}

/**
 * What a provider's privacy class means for what the user sends (said once, see privacyNoticeOnce). The
 * provider is named by its catalog name (Kilo) when the caller knows it, else by its id.
 */
export function privacyNoticeLines(provider: string, privacy: PrivacyClass, ctx: ViewContext, providerName?: string): SafeText[] {
  const p = label(providerName ?? provider, 40);
  const text = ((): SafeText | undefined => {
    switch (privacy) {
      case "yes":
        return uiFormat(PRIVACY_NOTICE_COPY.yes, { p });
      case "opt-out":
        return uiFormat(PRIVACY_NOTICE_COPY["opt-out"], { p });
      case "unknown":
        return uiFormat(PRIVACY_NOTICE_COPY.unknown, { p });
      case "leaves-machine":
        return ui(PRIVACY_NOTICE_COPY["leaves-machine"]);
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

/**
 * «Los comandos se ejecutan en tu ordenador. Para aislarlos, usa /sandbox.»: printed once per session, before
 * the first command approval on the host (controller.ts #choosePermission).
 */
export function hostCommandsNoticeLines(ctx: ViewContext): SafeText[] {
  return indented(ctx.theme.style.warning(ui(HOST_COMMANDS_NOTICE)), ctx);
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

/** A free model that has not started answering after this long gets the hint under the status line (a4#2). */
export const SLOW_WAIT_HINT_MS = 10_000;

/** Under the waiting status of a free model once the wait is long: this is normal when it is busy, and the two ways out. */
export function slowWaitHint(waitedMs: number, ctx: ViewContext): SafeText[] {
  if (waitedMs < SLOW_WAIT_HINT_MS) return [];
  return indented(ctx.theme.style.textMuted(ui({
    en: "Free models can take a minute or more when they are busy. Esc stops · /model picks another",
    es: "Los modelos gratis pueden tardar un minuto o más cuando están ocupados. Esc para parar · /modelo para elegir otro",
  })), ctx);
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
  // Picked by key, so it goes through cardText (safeLabel), not ui() (the brand check's rule).
  return cardText(NOTICE_LOST_REASONS[reason]);
}

function waitingText(notice: Extract<Notice, { kind: "waiting" }>, ctx: ViewContext): SafeText {
  const t = clock(notice.until, ctx.timeZone);
  switch (notice.reason) {
    case "pace":
      return uiFormat(NOTICE_WAITING_COPY.pace, { t });
    case "shared-hour":
      return uiFormat(NOTICE_WAITING_COPY["shared-hour"], { t });
    case "bench":
      return uiFormat(NOTICE_WAITING_COPY.bench, { t });
    case "quota":
      return uiFormat(NOTICE_WAITING_COPY.quota, { t });
    default:
      return unreachable(notice.reason);
  }
}

function retryText(reason: Extract<Notice, { kind: "retrying" }>["reason"]): SafeText {
  return cardText(NOTICE_RETRY_COPY[reason]);
}

function switchLines(notice: Extract<Notice, { kind: "provider-switch" }>, ctx: ViewContext): SafeText[] {
  const text = uiFormat(NOTICE_COPY.providerSwitch, { to: originLabel(notice.to, ctx.theme), from: label(notice.from.provider) });
  const worse = ui(NOTICE_COPY.privacyWorse);
  const shown = notice.privacyWorse ? ctx.theme.style.warning(dotted([text, worse])) : ctx.theme.style.textMuted(text);
  return line(ctx.theme.glyph.fallback, shown, ctx);
}

function contextFullText(notice: Extract<Notice, { kind: "context-full" }>): SafeText {
  const est = notice.estimate !== undefined ? joinSafe([ui({ en: "≈", es: "≈" }), count(notice.estimate)]) : ui({ en: "?", es: "?" });
  const limit = notice.limit !== undefined ? count(notice.limit) : ui({ en: "?", es: "?" });
  return uiFormat(NOTICE_COPY.contextFull, { e: est, l: limit });
}

/** R4-1: a summary or wrap-up answered with a tool call; nothing ran. */
function forkToolCallText(notice: Extract<Notice, { kind: "fork-tool-call" }>): SafeText {
  const f = notice.fork === "summary" ? ui(NOTICE_FORK_COPY.summary) : ui(NOTICE_FORK_COPY["wrap-up"]);
  switch (notice.action) {
    case "text":
      return uiFormat(NOTICE_FORK_COPY.text, { f });
    case "retry":
      return uiFormat(NOTICE_FORK_COPY.retry, { f });
    case "no-tools":
      return uiFormat(NOTICE_FORK_COPY["no-tools"], { f });
    case "not-run":
      return uiFormat(NOTICE_FORK_COPY["not-run"], { f });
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
      return warn(uiFormat(NOTICE_COPY.noToolsUsed, { o: notice.served !== undefined ? originLabel({ provider: notice.provider, model: notice.served, served: notice.served }, theme) : label(notice.provider) }));
    case "suggest-model-switch":
      return warn(ui(NOTICE_COPY.suggestModelSwitch));
    case "pruned":
      return info(uiFormat(NOTICE_COPY.pruned, { n: count(notice.messages) }));
    case "silent-truncation":
      return warn(ui(NOTICE_COPY.silentTruncation));
    case "provider-switch":
      return switchLines(notice, ctx);
    case "near-quota":
      return warn(nearQuotaText(notice));
    case "chat-only":
      return warn(ui(NOTICE_COPY.chatOnly));
    case "length-cut":
      return warn(uiFormat(NOTICE_COPY.lengthCut, { n: count(notice.calls) }));
    case "retrying":
      return info(retryText(notice.reason));
    case "context-full":
      return warn(contextFullText(notice));
    case "waiting":
      return warn(waitingText(notice, ctx));
    case "landing":
      return info(ui(NOTICE_COPY.landing));
    case "sandbox-lost":
      return line(theme.style.danger(theme.glyph.fail), uiFormat(NOTICE_COPY.sandboxLost, { r: lostReasonText(notice.reason) }), ctx);
    case "loop-detected":
      return warn(notice.advisorUsed
        ? uiFormat(NOTICE_COPY.loopDetectedAdvisor, { k: label(notice.loopKind, 24), s: label(notice.summary, 140), a: label(notice.advisorUsed, 40) })
        : uiFormat(NOTICE_COPY.loopDetected, { k: label(notice.loopKind, 24), s: label(notice.summary, 140) }));
    case "premium-window":
      return warn(uiFormat(NOTICE_COPY.premiumWindow, { t: count(notice.promptTokens), c: label(formatUsd(notice.costUsd), 16), cap: label(formatUsd(notice.stepCapUsd), 16) }));
    case "advisor-unavailable":
      return warn(notice.fallback === undefined
        ? uiFormat(NOTICE_COPY.advisorUnavailable, { r: label(notice.reason, 24) })
        : uiFormat(NOTICE_COPY.advisorUnavailableFallback, { r: label(notice.reason, 24), m: label(notice.fallback, 60) }));
    case "fork-tool-call":
      return info(forkToolCallText(notice));
    case "escalated":
      return warn(uiFormat(NOTICE_COPY.escalated, { r: escalationReasonText(notice.reason), to: label(notice.to, 60), from: label(notice.from, 60) }));
    default:
      return unreachable(notice);
  }
}

function escalationReasonText(reason: Extract<Notice, { kind: "escalated" }>["reason"]): SafeText {
  return cardText(NOTICE_ESCALATION_REASONS[reason]);
}

/** "Kilo: 160* of 200 last hour, shared": the used number is our own count, so it carries `*` (rule 3). */
function nearQuotaText(notice: Extract<Notice, { kind: "near-quota" }>): SafeText {
  const base = uiFormat(NOTICE_COPY.nearQuota, { p: label(notice.provider), u: count(notice.used), l: count(notice.limit), w: label(notice.window, 40) });
  return notice.shared ? joinSafe([base, ui(NOTICE_COPY.nearQuotaShared)]) : joinSafe([base, ui({ en: ".", es: "." })]);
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
      return { ok: false, text: ui({ en: "It stopped at your cost limit for this session (/maxcost).", es: "Paró al llegar al tope de gasto de esta sesión (/presupuesto)." }) };
    default:
      return unreachable(stopped);
  }
}

/** `15 requests (coder 7 · subtasks 7 · advisor 1)`: the helpers use the same quota, so they are in the total. */
function teamRequestsText(coder: number, helpers: NonNullable<TurnSummary["helperRequests"]>): SafeText {
  const all = coder + helpers.subtasks + helpers.advisor;
  const total = all === 1 ? ui({ en: "1 request", es: "1 petición" }) : uiFormat({ en: "{n} requests", es: "{n} peticiones" }, { n: count(all) });
  const roles = dotted([
    uiFormat({ en: "coder {n}", es: "programador {n}" }, { n: count(coder) }),
    helpers.subtasks > 0 ? uiFormat({ en: "subtasks {n}", es: "subtareas {n}" }, { n: count(helpers.subtasks) }) : undefined,
    helpers.advisor > 0 ? uiFormat({ en: "advisor {n}", es: "asesor {n}" }, { n: count(helpers.advisor) }) : undefined,
  ]);
  return joinSafe([total, ui({ en: " (", es: " (" }), roles, ui({ en: ")", es: ")" })]);
}

/** How the controller words the summary: providers by their catalog name, and whether the model team is on. */
export interface SummaryOptions {
  /** A provider's catalog name (Kilo) for its id (kilo); without it the id is shown. */
  readonly providerName?: (id: string) => string;
  /** False: one model for everything, so a turn on one provider needs no breakdown. Unset keeps it. */
  readonly team?: boolean;
}

function requestsText(summary: TurnSummary, options: SummaryOptions): SafeText {
  const helpers = summary.helperRequests;
  if (helpers !== undefined && helpers.subtasks + helpers.advisor > 0) return teamRequestsText(summary.requests, helpers);
  const providers = Object.entries(summary.byProvider).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const total = summary.requests === 1 ? ui({ en: "1 request", es: "1 petición" }) : uiFormat({ en: "{n} requests", es: "{n} peticiones" }, { n: count(summary.requests) });
  if (providers.length === 0 || (options.team === false && providers.length === 1)) return total;
  const name = options.providerName ?? ((id: string): string => id);
  const parts = joinSafe(providers.map(([id, n]) => uiFormat({ en: "{p} ×{n}", es: "{p} ×{n}" }, { p: label(name(id)), n: count(n) })), ui({ en: ", ", es: ", " }));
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

/** `✓ Hecho · 5 peticiones (Kilo ×4, Groq ×1) · 2 archivos (+31 −1) · 9,8 s` (A13.11: every stoppedBy). */
export function turnSummaryLines(summary: TurnSummary, ctx: ViewContext, options: SummaryOptions = {}): SafeText[] {
  const { theme } = ctx;
  const stop = stopText(summary);
  const commands = summary.commandsRun > 0 ? (summary.commandsRun === 1 ? ui({ en: "1 command", es: "1 comando" }) : uiFormat({ en: "{n} commands", es: "{n} comandos" }, { n: count(summary.commandsRun) })) : undefined;
  const stats = dotted([requestsText(summary, options), filesText(summary), commands, elapsed(summary.ms)]);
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
export type QuestionChoice = "continue" | "stop" | "tell" | "retry-other-model" | "retry" | "pick-model" | "use-local";

/**
 * `repeating`, `markup-leak`, `spend-checkpoint` and `model-failed` (the quota question is quota-card.ts). The options,
 * default and cancel come from the shared CardSpec (agent/service/cards.ts, web spec D7); the words from
 * agent/service/copy.ts.
 */
export function questionPrompt(question: Exclude<LoopQuestion, { kind: "quota" }>, ctx: ViewContext, modelLabel?: SafeText): ChoicePrompt<QuestionChoice> {
  const card = questionCard(question);
  // model-failed: the caller names the model as the footer does (its live name); the card's own words carry the ref.
  const named = question.kind === "model-failed" && modelLabel !== undefined;
  const options = card.options.map((option) => ({
    label: named && option.value === "retry" ? uiFormat(MODEL_FAILED_COPY.retry, { m: modelLabel }) : cardText(option.label),
    value: option.value as QuestionChoice,
  }));
  const shape = {
    options,
    initialIndex: Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue)),
    cancelValue: card.cancelValue as QuestionChoice,
    tone: "normal" as const,
  };
  switch (question.kind) {
    case "repeating":
      return {
        ...shape,
        title: uiFormat(QUESTION_COPY.repeatingTitle, { n: count(question.times) }),
        body: [uiFormat(QUESTION_COPY.repeatingBody, { t: label(question.tool) })],
      };
    case "markup-leak":
      return {
        ...shape,
        title: ui(QUESTION_COPY.markupLeakTitle),
        body: [uiFormat(QUESTION_COPY.markupLeakBody, { o: originLabel(question.origin, ctx.theme) })],
      };
    case "spend-checkpoint":
      return {
        ...shape,
        title: uiFormat(QUESTION_COPY.spendTitle, { s: label(formatUsd(question.spentUsd), 16) }),
        body: [uiFormat(QUESTION_COPY.spendEvery, { e: label(formatUsd(question.everyUsd), 16) }), ui(QUESTION_COPY.spendCap)],
      };
    case "model-failed":
      // The option labels name the model and the local model: they come from the card (cardText sanitizes them).
      return {
        ...shape,
        title: uiFormat(MODEL_FAILED_COPY.title, { m: modelLabel ?? label(question.model, MAX_TEXT) }),
        body: [cardText(modelFailedReason(question.error))],
      };
    default:
      return unreachable(question);
  }
}
