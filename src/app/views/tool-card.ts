import { z } from "zod";
import type { ToolCall, ToolResult } from "../../agent/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells, wrapText } from "../../tui/wrap.js";
import { count, dotted, label, localized, MAX_PATH, SPACE, unreachable, type ViewContext } from "./format.js";
import { diffRows } from "./permission-prompt.js";

/**
 * Tool cards (spec §7.5): one line per call, `○` read, `●` waiting for permission or running,
 * `✓` done, `✗` failed, `!` declined. Edits show up to 20 diff rows (`… 34 más (/diff)`); a running
 * command shows its last 8 output lines, then collapses to its summary.
 */

export const MAX_CARD_DIFF_ROWS = 20;
export const MAX_OUTPUT_TAIL = 8;
const MAX_COMMAND = 120;

export type ToolCardState =
  | { readonly kind: "running" }
  | { readonly kind: "awaiting" }
  | { readonly kind: "finished"; readonly result: ToolResult; readonly declined: boolean; readonly approved?: boolean };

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

function glyphOf(card: ToolCard, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  const { state } = card;
  switch (state.kind) {
    case "running":
    case "awaiting":
      return theme.style.accent(theme.glyph.active);
    case "finished":
      if (state.declined) return theme.style.yellow(theme.glyph.warn);
      if (!state.result.ok) return theme.style.red(theme.glyph.fail);
      return card.call.name === "read_file" || card.call.name === "list_files" || card.call.name === "grep" ? theme.style.dim(theme.glyph.idle) : theme.style.accent(theme.glyph.active);
    default:
      return unreachable(state);
  }
}

function statusOf(card: ToolCard, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  const { state } = card;
  switch (state.kind) {
    case "running":
      return theme.style.dim(ui({ en: "running…", es: "en marcha…" }));
    case "awaiting":
      return theme.style.yellow(ui({ en: "waiting for your permission", es: "esperando tu permiso" }));
    case "finished": {
      if (state.declined) return theme.style.yellow(joinSafe([theme.glyph.warn, SPACE(), ui({ en: "declined", es: "rechazado" })]));
      const summary = localized(state.result.summary, 120);
      const approved = state.approved ? ui({ en: "approved", es: "aprobado" }) : undefined;
      const more = state.result.fullOutput !== undefined ? ui({ en: "/output", es: "/salida" }) : undefined;
      const text = dotted([summary, more, approved]);
      return state.result.ok ? joinSafe([theme.style.green(theme.glyph.ok), SPACE(), text]) : theme.style.red(joinSafe([theme.glyph.fail, SPACE(), text]));
    }
    default:
      return unreachable(state);
  }
}

function changeCounts(result: ToolResult): SafeText | undefined {
  if (!result.diff) return undefined;
  return uiFormat({ en: "(+{a} −{r})", es: "(+{a} −{r})" }, { a: count(result.diff.added), r: count(result.diff.removed) });
}

function headLines(card: ToolCard, ctx: ViewContext): SafeText[] {
  const counts = card.state.kind === "finished" ? changeCounts(card.state.result) : undefined;
  const left = joinSafe([ui({ en: "   ", es: "   " }), glyphOf(card, ctx), SPACE(), ctx.theme.style.bold(verb(card.call.name)), ui({ en: "  ", es: "  " }), target(card), ...(counts ? [ui({ en: "  ", es: "  " }), counts] : [])]);
  const status = statusOf(card, ctx);
  const gap = ctx.width - textWidth(left) - textWidth(status);
  if (gap >= 2) return [joinSafe([left, spaces(gap), status])];
  const hang = spaces(5);
  return wrapText(dotted([left, status]), ctx.width).map((row, index) => (index === 0 ? row : joinSafe([hang, row]))).map((row) => truncateCells(row, ctx.width, ctx.theme));
}

const gutter = (ctx: ViewContext): SafeText => joinSafe([ui({ en: "     ", es: "     " }), ctx.theme.style.dim(ctx.theme.glyph.vertical), SPACE()]);

function bodyLines(card: ToolCard, ctx: ViewContext): SafeText[] {
  const room = Math.max(1, ctx.width - textWidth(gutter(ctx)));
  const fitRow = (row: SafeText): SafeText => joinSafe([gutter(ctx), truncateCells(row, room, ctx.theme)]);
  const { state } = card;
  if (state.kind === "running" && card.output && card.output.length > 0) {
    return card.output.slice(-MAX_OUTPUT_TAIL).map((output) => fitRow(ctx.theme.style.dim(stripTerminal(output.replaceAll("\t", "  ")))));
  }
  if (state.kind !== "finished" || state.declined || !state.result.diff) return [];
  const rows = diffRows(state.result.diff, ctx);
  const shown = rows.slice(0, MAX_CARD_DIFF_ROWS).map(fitRow);
  const hidden = rows.length - MAX_CARD_DIFF_ROWS;
  const more = hidden > 0 ? [fitRow(ctx.theme.style.dim(uiFormat({ en: "… {n} more (/diff)", es: "… {n} más (/diff)" }, { n: count(hidden) })))] : [];
  return [...shown, ...more];
}

export function toolCardLines(card: ToolCard, ctx: ViewContext): SafeText[] {
  return [...headLines(card, ctx), ...bodyLines(card, ctx)];
}
