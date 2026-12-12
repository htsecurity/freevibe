import type { EffortLevel, PermissionMode } from "../../agent/types.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { drawBox } from "../../tui/select-list.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells, wrapText } from "../../tui/wrap.js";
import { roleTitle } from "./role-labels.js";
import { compact, count, indented, label, MAX_PATH, modelBadge, SEP, shortFolder, SPACE, type ModelFacts, type ViewContext } from "./format.js";
import { modeLabel } from "./footer.js";
import { isAgentRoute, routeName } from "./model-picker.js";
import { styledEffort } from "./stats-panel.js";
import { lastSessionLines, type LastSession } from "./handoff.js";
import { MASCOT_COLUMNS, mascotLines, showMascot } from "./mascot.js";
import type { CommandHint } from "../../lib/command-install.js";
import { tr } from "../../lib/lang.js";
import { safeLabel, stripTerminal } from "../../lib/sanitize.js";

export interface WelcomeModel {
  readonly version: string;
  readonly folder: string;
  readonly git: boolean;
  /** The checked-out git branch, when the folder is a repository on a branch. */
  readonly branch?: string;
  readonly mode: PermissionMode;
  readonly model: string;
  /** Live facts (display name, price) of `model`, when the catalog knows it. */
  readonly facts?: ModelFacts;
  readonly ready: readonly { readonly name: string; readonly keyless: boolean }[];
  readonly local?: { readonly model: string; readonly contextTokens?: number };
  /** Shown by /estado; kept here so callers need not change. */
  readonly instructions: readonly { readonly name: string; readonly bytes: number }[];
  /** instructionsHeader(): which rule files were loaded, cut or left out; empty or absent when there are none. */
  readonly instructionsLine?: SafeText;
  readonly subfolder?: boolean;
  readonly roles?: { readonly advisor?: string; readonly worker?: string; readonly architect?: string };
  /** Live facts of the role models, by model id as given in `roles`. */
  readonly roleFacts?: Readonly<Record<string, ModelFacts>>;
  readonly sandbox?: "online" | "offline";
  readonly effort?: EffortLevel;
  readonly budgetUsd?: number;
  readonly goal?: string;
  /**
   * False when the session runs on the host (no isolation). The welcome no longer warns about it: the plain
   * line «Los comandos se ejecutan en tu ordenador…» shows once, before the first command approval (turn.ts).
   */
  readonly isolated?: boolean;
  /** This project's previous session, when it was updated less than 24 h ago (offers /continuar). */
  readonly lastSession?: LastSession;
  /** When typing `freevibe` would not open the app: how to make it (J38). */
  readonly commandHint?: CommandHint;
  /** Lines about the session's model under the card (the start model, the team kept on), already worded. */
  readonly notes?: readonly SafeText[];
}

/** The card never grows past this, so it reads as a compact header on wide terminals. */
export const WELCOME_MAX_WIDTH = 76;
const ROLE_ORDER: readonly ("architect" | "advisor" | "worker")[] = ["architect", "advisor", "worker"];
/** Cells between the mascot and the welcome text. */
const MASCOT_GAP = 2;

/** Text rows of the card; `broken` when a fact had to be wrapped inside itself or cut to fit a row. */
interface Flowed {
  readonly rows: readonly SafeText[];
  readonly broken: boolean;
}

interface FlowState extends Flowed {
  /** False after a segment that had to wrap: the next segment starts a new row. */
  readonly open: boolean;
}

/**
 * Whole segments joined by ` · ` into rows of at most `width` cells: a segment that does not fit
 * moves to the next row instead of being cut. Only a segment wider than a whole row wraps inside
 * itself (at word breaks, so a price such as `$0.10/$0.50` stays in one piece).
 */
function flow(segments: readonly (SafeText | undefined)[], width: number): Flowed {
  const parts = segments.flatMap((part) => (part !== undefined && part.length > 0 ? [part] : []));
  const start: FlowState = { rows: [], broken: false, open: false };
  const end = parts.reduce<FlowState>((state, part) => {
    if (textWidth(part) > width) return { rows: [...state.rows, ...wrapText(part, width)], broken: true, open: false };
    const last = state.rows.at(-1);
    if (state.open && last !== undefined && textWidth(last) + textWidth(SEP()) + textWidth(part) <= width) {
      return { ...state, rows: [...state.rows.slice(0, -1), joinSafe([last, SEP(), part])] };
    }
    return { ...state, rows: [...state.rows, part], open: true };
  }, start);
  return { rows: end.rows, broken: end.broken };
}

/** The flowed rows of each part, one after another. */
function stack(parts: readonly Flowed[]): Flowed {
  return { rows: parts.flatMap((part) => part.rows), broken: parts.some((part) => part.broken) };
}

function projectRows(model: WelcomeModel, inner: number, ctx: ViewContext): Flowed {
  const { style, glyph } = ctx.theme;
  const git = model.git
    ? style.textMuted(model.branch ? uiFormat({ en: "git {b}", es: "git {b}" }, { b: label(model.branch, 32) }) : ui({ en: "git", es: "git" }))
    : undefined;
  const mode = joinSafe([style.accent(glyph.mode), SPACE(), style.bold(modeLabel(model.mode))]);
  // A folder path has no word breaks: when it alone is wider than a row it is cut from the right.
  const folder = shortFolder(model.folder, MAX_PATH);
  const fitted = truncateCells(folder, inner, ctx.theme);
  const rows = flow([fitted, git, mode], inner);
  return { rows: rows.rows, broken: rows.broken || fitted !== folder };
}

/**
 * How many AI services are connected. Nothing while the only one is the built-in keyless service:
 * a new user did not connect it, so a count would be one more word to decode on the first screen.
 */
function readyText(model: WelcomeModel, ctx: ViewContext): SafeText | undefined {
  const { style } = ctx.theme;
  const readyCount = model.ready.length + (model.local ? 1 : 0);
  if (readyCount === 0) return style.warning(ui({ en: "no AI service (/connect)", es: "sin servicio de IA (/conectar)" }));
  if (!model.local && model.ready.every((provider) => provider.keyless)) return undefined;
  return style.textMuted(readyCount === 1
    ? ui({ en: "1 AI service", es: "1 servicio de IA" })
    : uiFormat({ en: "{n} AI services", es: "{n} servicios de IA" }, { n: count(readyCount) }));
}

function engineRows(model: WelcomeModel, inner: number, ctx: ViewContext): Flowed {
  const { theme } = ctx;
  const { style } = theme;
  const active = isAgentRoute(model.model) ? style.bold(routeName(model.model)) : style.bold(modelBadge(model.model, model.facts, theme, 30));
  const local = model.local
    ? style.textMuted(model.local.contextTokens !== undefined
        ? uiFormat({ en: "local {m} ({c})", es: "local {m} ({c})" }, { m: label(model.local.model, 20), c: compact(model.local.contextTokens) })
        : uiFormat({ en: "local {m}", es: "local {m}" }, { m: label(model.local.model, 20) }))
    : undefined;
  return flow([
    active,
    model.effort ? joinSafe([style.textMuted(ui({ en: "effort ", es: "esfuerzo " })), styledEffort(model.effort, ctx)]) : undefined,
    capFact(model.budgetUsd, ctx),
    readyText(model, ctx),
    local,
  ], inner);
}

/** A labelled row wrapped at word breaks under its value (at most `maxRows` rows). */
function hanging(name: SafeText, value: SafeText, inner: number, maxRows: number, ctx: ViewContext): SafeText[] {
  const head = ctx.theme.style.textMuted(name);
  const rows = wrapText(value, Math.max(1, inner - textWidth(head)));
  const kept = rows.slice(0, maxRows).map((row, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), row]));
  if (rows.length <= maxRows) return kept;
  return [...kept.slice(0, -1), truncateCells(joinSafe([kept.at(-1) ?? head, ctx.theme.glyph.ellipsis]), inner, ctx.theme)];
}

/** Labelled flowed segments: the first row starts with `name`, the next ones are indented under it. */
function hangingFlow(name: SafeText, segments: readonly SafeText[], inner: number, ctx: ViewContext): Flowed {
  const head = ctx.theme.style.textMuted(name);
  const body = flow(segments, Math.max(1, inner - textWidth(head)));
  return { rows: body.rows.map((row, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), row])), broken: body.broken };
}

const NO_ROWS: Flowed = { rows: [], broken: false };

/** The /maxcost ceiling: 0 means free models only (commands/index.ts capStatusLine), so it never reads "cap $0.00". */
function capFact(budgetUsd: number | undefined, ctx: ViewContext): SafeText | undefined {
  if (budgetUsd === undefined) return undefined;
  const { style } = ctx.theme;
  if (budgetUsd === 0) return style.success(ui({ en: "free only", es: "solo gratis" }));
  return style.success(uiFormat({ en: "cap {b}", es: "tope {b}" }, { b: label(formatUsd(budgetUsd), 16) }));
}

/**
 * `Equipo: Arquitecto Gemini 4 Hydrogen $1.5/$7.5 · Asesor Haiku 5.5 $0.1/$0.5`; one hue for roles.
 * With the model team off the caller passes no roles: one model for everything, no Team row.
 * A role that uses the session's own model is not listed: the row above already names that model, so
 * with one model for everything (a new user on the built-in free model) there is no Team row at all.
 */
function teamRows(model: WelcomeModel, inner: number, ctx: ViewContext): Flowed {
  const roles = model.roles;
  if (!roles) return NO_ROWS;
  const { theme } = ctx;
  const parts = ROLE_ORDER.flatMap((role) => {
    const ref = roles[role];
    // A route (automatic, local only) stays listed: there the row says which route the helpers really take.
    if (!ref || (ref === model.model && (role === "architect" || !isAgentRoute(ref)))) return [];
    const name = isAgentRoute(ref) ? routeName(ref) : modelBadge(ref, model.roleFacts?.[ref], theme, 22);
    return [joinSafe([theme.style.info(roleTitle(role)), SPACE(), name])];
  });
  if (parts.length === 0) return NO_ROWS;
  return hangingFlow(ui({ en: "Team: ", es: "Equipo: " }), parts, inner, ctx);
}

function sandboxRows(sandbox: WelcomeModel["sandbox"], inner: number, ctx: ViewContext): Flowed {
  if (!sandbox) return NO_ROWS;
  const { style } = ctx.theme;
  const network = sandbox === "online"
    ? ui({ en: "online (auto-exec + packages)", es: "con red (auto-ejecución + paquetes)" })
    : ui({ en: "offline (isolated)", es: "sin red (aislada)" });
  return flow([style.info(ui({ en: "Sandbox: persistent VM", es: "Sandbox: VM persistente" })), style.info(network)], inner);
}

/** Every text row of the card for a text column of `inner` cells. The goal is prose: two rows at most. */
function cardText(model: WelcomeModel, inner: number, ctx: ViewContext): Flowed {
  const goal = model.goal
    ? { rows: hanging(ui({ en: "Goal: ", es: "Objetivo: " }), ctx.theme.style.accent(label(model.goal, 160)), inner, 2, ctx), broken: false }
    : NO_ROWS;
  return stack([projectRows(model, inner, ctx), engineRows(model, inner, ctx), teamRows(model, inner, ctx), goal, sandboxRows(model.sandbox, inner, ctx)]);
}

/** True when a model in use has a known price above zero. */
function usesPaid(model: WelcomeModel): boolean {
  const facts = [model.facts, ...Object.values(model.roleFacts ?? {})];
  return facts.some((item) => item !== undefined && !item.isFree && (item.inputPer1M > 0 || item.outputPer1M > 0));
}

function warningLines(model: WelcomeModel, ctx: ViewContext): SafeText[] {
  const { style, glyph } = ctx.theme;
  const room = Math.max(1, ctx.width - 3);
  const warn = (text: SafeText): SafeText[] =>
    wrapText(style.warning(text), room).map((row, index) => joinSafe([SPACE(), index === 0 ? joinSafe([style.warning(glyph.warn), SPACE()]) : spaces(2), row]));
  return [
    ...(model.budgetUsd === undefined && usesPaid(model) ? warn(ui({ en: "You use paid models with no cap: /maxcost 20", es: "Usas modelos de pago sin tope: /presupuesto 20" })) : []),
    ...(model.subfolder ? warn(ui({ en: "Working only inside this subfolder.", es: "El agente solo verá esta subcarpeta." })) : []),
  ];
}

/** How to open freevibe next time by typing just `freevibe`, when that would not work now (J38). */
function installLines(model: WelcomeModel, ctx: ViewContext): SafeText[] {
  const hint = model.commandHint;
  if (hint === undefined) return [];
  const { style } = ctx.theme;
  const lead = indented(style.textMuted(safeLabel(tr(hint.lead), Number.POSITIVE_INFINITY)), ctx, SPACE());
  if (hint.command === undefined) return lead;
  // The command is a row of its own and never wrapped: copying the row copies exactly what to paste
  // (the scrollback keeps a long row whole and the terminal folds it).
  // stripTerminal, not safeLabel: a folder name may hold two spaces in a row, and the line must keep them.
  return [...lead, joinSafe([SPACE(), style.accent(stripTerminal(hint.command))])];
}

/**
 * The mascot at the left and the text rows to its right, the shorter of the two vertically centred.
 * Every text row is already fitted to its column, so the joined row is exactly as wide as the box.
 */
function besideMascot(art: readonly SafeText[], text: readonly SafeText[]): SafeText[] {
  const height = Math.max(art.length, text.length);
  const artTop = Math.floor((height - art.length) / 2);
  const textTop = Math.floor((height - text.length) / 2);
  return Array.from({ length: height }, (_, row) =>
    joinSafe([art[row - artTop] ?? spaces(MASCOT_COLUMNS), spaces(MASCOT_GAP), text[row - textTop] ?? spaces(0)]),
  );
}

/**
 * What to do first, under the card: write a request (with one example task), then where the commands
 * are. Two rows, so the sentence a beginner needs is never pushed off the row by command names.
 */
function startLines(ctx: ViewContext): SafeText[] {
  const { style } = ctx.theme;
  const task = ui({
    en: "Type what you want, for example: make a to-do list page",
    es: "Escribe lo que quieres, por ejemplo: haz una página con una lista de tareas",
  });
  const commands = ui({
    en: "/help shows the commands · /model changes the AI",
    es: "/ayuda muestra los comandos · /modelo cambia la IA",
  });
  return [...indented(style.text(task), ctx, SPACE()), ...indented(style.textMuted(commands), ctx, SPACE())];
}

/**
 * The welcome card (spec §2): a compact box, at most 76 cells wide — project, git branch and mode;
 * model with its price badge, effort, cap and APIs; the team — with the purple-suited capybara at
 * its left when the terminal has colour, Unicode and room (6 rows then), then one warning line per
 * real risk and how to start. Facts move to the next row rather than being cut, and the mascot
 * gives way when beside it a fact would have to wrap inside itself or be cut.
 */
export function welcomeLines(model: WelcomeModel, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const boxWidth = Math.min(WELCOME_MAX_WIDTH, ctx.width);
  const wide = Math.max(1, boxWidth - 4);
  const beside = showMascot(ctx) ? cardText(model, Math.max(1, wide - MASCOT_COLUMNS - MASCOT_GAP), ctx) : undefined;
  const mascot = beside !== undefined && !beside.broken;
  const text = mascot ? beside.rows : cardText(model, wide, ctx).rows;
  const title = joinSafe([
    theme.style.accent(theme.glyph.thought),
    SPACE(),
    theme.style.accent(ui({ en: "freevibe", es: "freevibe" })),
    SPACE(),
    theme.style.textMuted(label(model.version, 16)),
  ]);
  const rows = mascot ? besideMascot(mascotLines(theme), text) : text;
  // Line mode (screen readers, simple terminals): the same facts as plain lines, with no box around them.
  const plainTitle = joinSafe([ui({ en: "freevibe", es: "freevibe" }), SPACE(), label(model.version, 16)]);
  const card = theme.options.plain ? [plainTitle, ...text] : drawBox({ title, lines: rows, width: boxWidth, tone: "normal", theme });
  const start = startLines(ctx);
  const last = model.lastSession ? lastSessionLines(model.lastSession, ctx) : [];
  // The rules freevibe loaded (AGENTS.md, the user's own file), so a beginner sees they count.
  const rules = model.instructionsLine ? indented(theme.style.textMuted(model.instructionsLine), ctx, SPACE()) : [];
  const notes = (model.notes ?? []).flatMap((note) => indented(theme.style.info(note), ctx, SPACE()));
  return [...card, ...warningLines(model, ctx), ...notes, ...rules, ...last, ...start, ...installLines(model, ctx)];
}
