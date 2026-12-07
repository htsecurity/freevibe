import { z } from "zod";
import type { FileDiff, ToolCall, ToolResult } from "../../agent/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells, wrapText } from "../../tui/wrap.js";
import { count, dotted, label, localized, MAX_PATH, SPACE, unreachable, type ViewContext } from "./format.js";
import { diffRows } from "./permission-prompt.js";

/**
 * Tool cards, Claude Code style:
 *
 *   ● Editar(src/math.js)
 *     ⎿  +4 −0
 *         15 + export function square(x) {
 *
 * The head is the state glyph (spinner while running, `●` waiting or done, `✗` failed, `!` declined),
 * the bold verb and the target in brackets. Everything else hangs under `⎿`: the diff counts (once),
 * at most 20 diff rows then `… N más (/diff)`, a running command's last 5 output lines, or the
 * finished command collapsed to `salida 0 · 1,2 s · 12 líneas (/salida)`.
 */

export const MAX_CARD_DIFF_ROWS = 20;
export const MAX_OUTPUT_TAIL = 5;
const MAX_COMMAND = 120;
/** Same pace as the live status spinner (rich-screen.ts). */
const SPINNER_FRAME_MS = 90;
/** A failed call that is not a command explains itself in its first lines. */
const MAX_REASON_LINES = 4;

export type ToolCardState =
  | { readonly kind: "running" }
  | { readonly kind: "awaiting" }
  | {
      readonly kind: "finished";
      readonly result: ToolResult;
      readonly declined: boolean;
      /** The user approved this call in a permission prompt. */
      readonly approved?: boolean;
      /** The whole diff is already in the scrollback (compact prompt, line mode or `d`), so the card does not repeat it. */
      readonly diffShown?: boolean;
    };
export interface ToolCard {
  readonly call: ToolCall;
  readonly state: ToolCardState;
  /** Output lines seen so far (run_command), newest last. */
  readonly output?: readonly string[];
}

/** The model's arguments are untrusted JSON: only these fields are read, and only when they are strings. */
const shownArgs = z.object({ path: z.string().optional(), command: z.string().optional(), pattern: z.string().optional() });

function argsOf(call: ToolCall): z.infer<typeof shownArgs> {
  try {
    const parsed = shownArgs.safeParse(JSON.parse(call.args));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function verb(name: string): SafeText {
  switch (name) {
    case "read_file":
      return ui({ en: "Read", es: "Leer" });
    case "write_file":
      return ui({ en: "Write", es: "Escribir" });
    case "edit_file":
      return ui({ en: "Edit", es: "Editar" });
    case "list_files":
      return ui({ en: "List folder", es: "Ver carpeta" });
    case "grep":
      return ui({ en: "Search", es: "Buscar" });
    case "run_command":
      return ui({ en: "Run", es: "Ejecutar" });
    case "project_map":
      return ui({ en: "Map", es: "Mapa" });
    case "ask_advisor":
      return ui({ en: "Advisor", es: "Asesor" });
    case "run_subtask":
      return ui({ en: "Subtask", es: "Subtarea" });
    case "web_search":
      return ui({ en: "Web search", es: "Buscar web" });
    case "web_fetch":
      return ui({ en: "Web fetch", es: "Leer web" });
    default:
      return label(name, 40);
  }
}

function target(card: ToolCard): SafeText {
  const args = argsOf(card.call);
  if (args.command !== undefined) return label(args.command, MAX_COMMAND);
  if (args.pattern !== undefined) return dotted([label(args.pattern, 60), args.path !== undefined ? label(args.path, MAX_PATH) : undefined]);
  return args.path !== undefined ? label(args.path, MAX_PATH) : ui({ en: ".", es: "." });
}

function spinnerFrame(ctx: ViewContext): SafeText {
  const frames = ctx.theme.spinner;
  return frames[Math.floor(ctx.now / SPINNER_FRAME_MS) % frames.length] ?? ctx.theme.glyph.active;
}

function glyphOf(card: ToolCard, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  const { state } = card;
  switch (state.kind) {
    case "running":
      return theme.style.accent(spinnerFrame(ctx));
    case "awaiting":
      return theme.style.accent(theme.glyph.active);
    case "finished":
      if (state.declined) return theme.style.warning(theme.glyph.warn);
      if (!state.result.ok) return theme.style.danger(theme.glyph.fail);
      return theme.style.accent(theme.glyph.active);
    default:
      return unreachable(state);
  }
}

/** `● Editar(src/math.js)`; a long target wraps under the verb. */
function headLines(card: ToolCard, ctx: ViewContext): SafeText[] {
  const head = joinSafe([glyphOf(card, ctx), SPACE(), ctx.theme.style.bold(verb(card.call.name)), ui({ en: "(", es: "(" }), target(card), ui({ en: ")", es: ")" })]);
  const hang = spaces(2);
  const room = Math.max(1, ctx.width - textWidth(hang));
  return wrapText(head, room).map((row, index) => truncateCells(index === 0 ? row : joinSafe([hang, row]), ctx.width, ctx.theme));
}

/** `  ⎿  ` and the blank indent of the rows under it. */
function resultPrefix(ctx: ViewContext): { readonly first: SafeText; readonly rest: SafeText } {
  const first = joinSafe([spaces(2), ctx.theme.style.textFaint(ctx.theme.glyph.result), spaces(2)]);
  return { first, rest: spaces(textWidth(first)) };
}

/** Rows hung under `⎿`, each cut to the width (tool output and reasons are never wrapped). */
function hung(rows: readonly SafeText[], ctx: ViewContext): SafeText[] {
  const prefix = resultPrefix(ctx);
  const room = Math.max(1, ctx.width - textWidth(prefix.first));
  return rows.map((row, index) => joinSafe([index === 0 ? prefix.first : prefix.rest, truncateCells(row, room, ctx.theme)]));
}

function outputRows(lines: readonly string[], ctx: ViewContext): SafeText[] {
  return lines.map((text) => ctx.theme.style.textMuted(stripTerminal(text.replaceAll("\t", "  "))));
}

/** Non-empty lines of a command's output, without the trailing blank one. */
function outputLines(fullOutput: string): string[] {
  const lines = fullOutput.split("\n");
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
}

function counts(added: number, removed: number, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  return joinSafe([style.success(uiFormat({ en: "+{n}", es: "+{n}" }, { n: count(added) })), SPACE(), style.danger(uiFormat({ en: "−{n}", es: "−{n}" }, { n: count(removed) }))]);
}

type Finished = Extract<ToolCardState, { kind: "finished" }>;

/** `+4 −0 · aprobado` then the diff rows, unless the approved diff is already in the scrollback. */
function diffResult(state: Finished, diff: FileDiff, ctx: ViewContext): SafeText[] {
  const approved = state.approved ? ctx.theme.style.textMuted(ui({ en: "approved", es: "aprobado" })) : undefined;
  const summary = dotted([counts(diff.added, diff.removed, ctx), approved]);
  if (state.approved && state.diffShown) return hung([summary], ctx);
  const indent = resultPrefix(ctx).rest;
  const room = Math.max(1, ctx.width - textWidth(indent));
  const rows = diffRows(diff, ctx, { width: room, truncate: true });
  const hidden = rows.length - MAX_CARD_DIFF_ROWS;
  const more = hidden > 0 ? [ctx.theme.style.textMuted(uiFormat({ en: "… {n} more (/diff)", es: "… {n} más (/diff)" }, { n: count(hidden) }))] : [];
  return [...hung([summary], ctx), ...[...rows.slice(0, MAX_CARD_DIFF_ROWS), ...more].map((row) => joinSafe([indent, row]))];
}

/** `salida 0 · 1,2 s · 12 líneas (/salida)`; a failed command adds its last output lines. */
function commandResult(state: Finished, fullOutput: string, ctx: ViewContext): SafeText[] {
  const lines = outputLines(fullOutput);
  const size = lines.length > 0 ? uiFormat({ en: "{n} lines", es: "{n} líneas" }, { n: count(lines.length) }) : undefined;
  const more = joinSafe([dotted([localized(state.result.summary, 120), size]), SPACE(), ui({ en: "(/output)", es: "(/salida)" })]);
  const { style } = ctx.theme;
  if (state.result.ok) return hung([style.textMuted(more)], ctx);
  return hung([style.danger(more), ...outputRows(lines.slice(-MAX_OUTPUT_TAIL), ctx)], ctx);
}

function finishedResult(state: Finished, ctx: ViewContext): SafeText[] {
  const { style } = ctx.theme;
  const { result } = state;
  if (state.declined) return hung([style.warning(ui({ en: "declined", es: "rechazado" }))], ctx);
  if (result.diff) return diffResult(state, result.diff, ctx);
  if (result.fullOutput !== undefined) return commandResult(state, result.fullOutput, ctx);
  const summary = localized(result.summary, 120);
  if (result.ok) return hung([style.textMuted(summary)], ctx);
  // A refused or failed call explains itself: its reason in the user's language when the tool gives one,
  // else the first lines of what the model reads, never hidden.
  if (result.reason !== undefined) return hung([style.danger(summary), style.textMuted(localized(result.reason, 400))], ctx);
  const reason = stripTerminal(result.content).split("\n").map((text) => text.trim()).filter((text) => text.length > 0).slice(0, MAX_REASON_LINES);
  return hung([style.danger(summary), ...reason.map((text) => style.textMuted(label(text, 400)))], ctx);
}

function resultLines(card: ToolCard, ctx: ViewContext): SafeText[] {
  const { state } = card;
  const { style } = ctx.theme;
  switch (state.kind) {
    case "running":
      return card.output && card.output.length > 0
        ? hung(outputRows(card.output.slice(-MAX_OUTPUT_TAIL), ctx), ctx)
        : hung([style.textMuted(ui({ en: "running…", es: "en marcha…" }))], ctx);
    case "awaiting":
      return hung([style.warning(ui({ en: "waiting for your permission", es: "esperando tu permiso" }))], ctx);
    case "finished":
      return finishedResult(state, ctx);
    default:
      return unreachable(state);
  }
}

export function toolCardLines(card: ToolCard, ctx: ViewContext): SafeText[] {
  return [...headLines(card, ctx), ...resultLines(card, ctx)];
}
