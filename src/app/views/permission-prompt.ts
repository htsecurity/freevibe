import type { DiffLine, FileDiff, PermissionRequest } from "../../agent/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { hasInvisible, revealInvisible } from "../../lib/sanitize.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { wrapExact } from "../../tui/wrap.js";
import { boxInner, count, dotted, label, localized, originLabel, prose, proseLabel, SPACE, unreachable, type ViewContext } from "./format.js";

/**
 * Permission prompts (spec §5.2, §7.4). Security-critical (T5):
 * - the command, the working folder, the model's "why", the target path and every diff line pass
 *   revealInvisible, never stripTerminal or safeLabel, and are never truncated (box rows wrap
 *   losslessly). stripTerminal would hide the rest of a line after `ESC ]` (A15.4);
 * - the view decides "danger" itself and fails closed: a red classification, the classifier's own
 *   invisible flag, or any invisible character (newlines and tabs included, A15.4) in the command,
 *   folder or why turns the box red and removes the session grant, whatever `grantable` says;
 * - A16.4: when the full box does not fit the terminal (`!region.fits(frame)`), S15 commits
 *   `permissionScrollback()` first and opens the compact prompt, whose height does not depend on the
 *   command, the why or the diff (`placePermissionPrompt` does both).
 */

/** What the user chose; S15 maps it to a PermissionDecision ("deny-tell" opens the note input). */
export type PermissionChoice = "allow" | "allow-session" | "deny" | "deny-tell" | "show-diff";

export type PromptLayout = "full" | "compact";

export interface PermissionPromptOptions {
  readonly layout?: PromptLayout;
  /** §5.3: the once-per-session sentence on the first command prompt. */
  readonly firstCommand?: boolean;
}

/** §5.2: pending type-ahead is discarded and keys are ignored this long. */
export const PERMISSION_KEY_GUARD_MS = 250;

type CommandRequest = Extract<PermissionRequest, { kind: "command" }>;
type FileRequest = Extract<PermissionRequest, { kind: "file" }>;

/** A diff line hides something when it holds an invisible character other than a tab (code indentation). */
function lineHides(line: DiffLine): boolean {
  return hasInvisible(line.text.replaceAll("\t", ""));
}

/** Red box and no session grant (§7.4). Fails closed: the view re-checks every shown string. */
export function isDangerous(request: PermissionRequest): boolean {
  switch (request.kind) {
    case "command":
      return (
        request.classification.level === "red" ||
        request.classification.invisible ||
        hasInvisible(request.command) ||
        hasInvisible(request.cwd) ||
        (request.why !== undefined && hasInvisible(request.why))
      );
    case "file":
      return hasInvisible(request.diff.path) || request.diff.lines.some(lineHides);
    default:
      return unreachable(request);
  }
}

/** Option 2 ("no volver a preguntar") is offered only when every rule allows it (§5.2). */
export function offersSessionGrant(request: PermissionRequest): boolean {
  if (isDangerous(request)) return false;
  if (request.kind === "file") return true;
  const { classification } = request;
  return classification.grantable && !classification.compound && (classification.level === "other" || classification.level === "auto");
}

const quoted = (text: SafeText): SafeText => uiFormat({ en: "“{t}”", es: "«{t}»" }, { t: text });

function hintFor(request: PermissionRequest, options: number): SafeText {
  const keys = uiFormat({ en: "1-{n} or ↑↓ Enter · Esc = No", es: "1-{n} o ↑↓ Enter · Esc = No" }, { n: options });
  return request.kind === "file" ? joinSafe([keys, ui({ en: " · d = see the whole change", es: " · d = ver el cambio completo" })]) : keys;
}

function prompt(request: PermissionRequest, title: SafeText, body: readonly SafeText[], options: readonly ChoiceOption<PermissionChoice>[]): ChoicePrompt<PermissionChoice> {
  return {
    title,
    body,
    options,
    initialIndex: 0,
    cancelValue: "deny",
    tone: isDangerous(request) ? "danger" : "normal",
    keyGuardMs: PERMISSION_KEY_GUARD_MS,
    hint: hintFor(request, options.length),
    ...(request.kind === "file" ? { extraKeys: { d: "show-diff" as const } } : {}),
  };
}

/* ───────────────────────── Commands ───────────────────────── */

function commandTitle(request: CommandRequest, ctx: ViewContext): SafeText {
  const base = ui({ en: "Run command", es: "Ejecutar comando" });
  const g = ctx.theme.glyph;
  if (isDangerous(request)) return joinSafe([base, ui({ en: " · ", es: " · " }), g.fail, ui({ en: " DANGEROUS", es: " PELIGROSO" })]);
  if (request.classification.level === "amber") return joinSafe([base, ui({ en: " · ", es: " · " }), g.warn, ui({ en: " CAREFUL", es: " CUIDADO" })]);
  return base;
}

/** Where it runs. The folder is exact; when the line is too long, the folder gets its own row so our words are not split. */
function whereLines(request: CommandRequest, ctx: ViewContext): SafeText[] {
  const minutes = Math.max(1, Math.round(request.timeoutSeconds / 60));
  const cwd = revealInvisible(request.cwd);
  const shell = label(request.shell, 20);
  const whole = uiFormat({ en: "in {cwd} · {shell} · {m} min max", es: "en {cwd} · {shell} · máximo {m} min" }, { cwd, shell, m: minutes });
  if (textWidth(whole) <= boxInner(ctx)) return [whole];
  return [
    uiFormat({ en: "in {cwd}", es: "en {cwd}" }, { cwd }),
    ...prose(uiFormat({ en: "{shell} · {m} min max", es: "{shell} · máximo {m} min" }, { shell, m: minutes }), ctx),
  ];
}

function warningLines(request: CommandRequest, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const { classification } = request;
  const red = classification.level === "red";
  const mark = red ? theme.glyph.fail : theme.glyph.warn;
  const paint = red ? theme.style.red : theme.style.yellow;
  const reasons = classification.reasons.map((reason) => paint(joinSafe([mark, SPACE(), localized(reason)])));
  const hidden = isDangerous(request) && !red
    ? [theme.style.red(joinSafe([theme.glyph.fail, SPACE(), ui({ en: "It has invisible, control or line-break characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles, de control o saltos de línea, mostrados como ⟨U+…⟩." })]))]
    : [];
  const project = classification.runsProjectCode ? [ui({ en: "Runs project code, which the model can change.", es: "Ejecuta código del proyecto, que el modelo puede cambiar." })] : [];
  const noGrant = offersSessionGrant(request) ? [] : [ui({ en: "This command can't be allowed for the whole session.", es: "Esta orden no se puede permitir para toda la sesión." })];
  return [...reasons, ...hidden, ...project, ...noGrant].flatMap((text) => prose(text, ctx));
}

const FIRST_COMMAND = {
  en: "An approved command runs with your permissions and can read or change anything you can. freevibe does not sandbox commands.",
  es: "Un comando aprobado se ejecuta con tus permisos y puede leer o cambiar cualquier cosa a la que tú tengas acceso. freevibe no aísla los comandos.",
} as const;

function tellOption(ctx: ViewContext): ChoiceOption<PermissionChoice> {
  return { label: proseLabel(ui({ en: "No, and tell it what to do differently", es: "No, y explicarle qué hacer distinto" }), ctx), value: "deny-tell" };
}

function commandOptions(request: CommandRequest, layout: PromptLayout, ctx: ViewContext): ChoiceOption<PermissionChoice>[] {
  const tell = tellOption(ctx);
  if (isDangerous(request)) {
    return [
      { label: ui({ en: "No (recommended)", es: "No (recomendado)" }), value: "deny" },
      { label: ui({ en: "Yes, this time only", es: "Sí, solo esta vez" }), value: "allow" },
      tell,
    ];
  }
  const yes: ChoiceOption<PermissionChoice> = { label: ui({ en: "Yes", es: "Sí" }), value: "allow" };
  if (!offersSessionGrant(request)) return [yes, tell];
  const session = layout === "full"
    ? sessionLabel(request, ctx)
    : proseLabel(ui({ en: "Yes, and don't ask again for this exact command this session", es: "Sí, y no volver a preguntar por este comando exacto en esta sesión" }), ctx);
  return [yes, { label: session, value: "allow-session" }, tell];
}

/** The grant quotes the exact command; when it doesn't fit one row, our words wrap at word breaks and the command keeps its own rows. */
function sessionLabel(request: CommandRequest, ctx: ViewContext): SafeText {
  const command = quoted(revealInvisible(request.command));
  const whole = uiFormat({ en: "Yes, and don't ask again for {c} this session", es: "Sí, y no volver a preguntar por {c} en esta sesión" }, { c: command });
  if (textWidth(whole) <= boxInner(ctx) - 5) return whole;
  const lead = proseLabel(ui({ en: "Yes, and don't ask again this session for:", es: "Sí, y no volver a preguntar en esta sesión por:" }), ctx);
  return joinSafe([lead, command], ui({ en: "\n", es: "\n" }));
}

function whyLine(why: string): SafeText {
  return uiFormat({ en: "The model says: “{w}”", es: "El modelo dice: «{w}»" }, { w: revealInvisible(why) });
}

function commandPrompt(request: CommandRequest, ctx: ViewContext, options: PermissionPromptOptions): ChoicePrompt<PermissionChoice> {
  const layout = options.layout ?? "full";
  const head = layout === "full"
    ? [ctx.theme.style.bold(revealInvisible(request.command)), ...whereLines(request, ctx), ...(request.why !== undefined ? [whyLine(request.why)] : [])]
    : [...prose(ctx.theme.style.yellow(ui({ en: "long command: review it above", es: "comando largo: revísalo arriba" })), ctx), ...whereLines(request, ctx)];
  const requested = prose(ctx.theme.style.dim(uiFormat({ en: "asked by: {o}", es: "lo pide: {o}" }, { o: originLabel(request.requestedBy, ctx.theme) })), ctx);
  const first = options.firstCommand ? prose(ctx.theme.style.dim(ui(FIRST_COMMAND)), ctx) : [];
  return prompt(request, commandTitle(request, ctx), [...head, ...requested, ...warningLines(request, ctx), ...first], commandOptions(request, layout, ctx));
}

/* ───────────────────────── File changes ───────────────────────── */

/** `12   text`, `13 − text`, `13 + text`: number right-aligned, text through revealInvisible. */
function diffRow(line: DiffLine, numberWidth: number, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  const number = uiFormat({ en: "{n}", es: "{n}" }, { n: line.line });
  const pad = spaces(Math.max(0, numberWidth - String(line.line).length));
  const text = revealInvisible(line.text);
  switch (line.kind) {
    case "context":
      return joinSafe([pad, style.dim(number), ui({ en: "   ", es: "   " }), text]);
    case "add":
      return style.green(joinSafe([pad, number, ui({ en: " + ", es: " + " }), text]));
    case "remove":
      return style.red(joinSafe([pad, number, ui({ en: " − ", es: " − " }), text]));
    default:
      return unreachable(line.kind);
  }
}

/** Diff rows with a dim `…` where a hunk ends and the next begins. */
export function diffRows(diff: FileDiff, ctx: ViewContext): SafeText[] {
  const numberWidth = Math.max(1, ...diff.lines.map((line) => String(line.line).length));
  const gap = ctx.theme.style.dim(ctx.theme.glyph.ellipsis);
  return diff.lines.flatMap((line, index) => {
    const before = diff.lines[index - 1];
    const jump = before !== undefined && line.kind !== "remove" && before.kind !== "remove" && line.line > before.line + 1;
    return jump ? [gap, diffRow(line, numberWidth, ctx)] : [diffRow(line, numberWidth, ctx)];
  });
}

function changeCounts(diff: FileDiff, ctx: ViewContext): SafeText {
  return joinSafe([ctx.theme.style.green(uiFormat({ en: "+{n}", es: "+{n}" }, { n: count(diff.added) })), SPACE(), ctx.theme.style.red(uiFormat({ en: "−{n}", es: "−{n}" }, { n: count(diff.removed) }))]);
}

function fileOptions(request: FileRequest, ctx: ViewContext): ChoiceOption<PermissionChoice>[] {
  const yes: ChoiceOption<PermissionChoice> = { label: ui({ en: "Yes", es: "Sí" }), value: "allow" };
  const tell = tellOption(ctx);
  if (!offersSessionGrant(request)) return [yes, tell];
  return [yes, { label: proseLabel(ui({ en: "Yes, and don't ask again about file changes this session", es: "Sí, y no volver a preguntar por cambios de archivos en esta sesión" }), ctx), value: "allow-session" }, tell];
}

function filePrompt(request: FileRequest, ctx: ViewContext, options: PermissionPromptOptions): ChoicePrompt<PermissionChoice> {
  const { diff } = request;
  const { theme } = ctx;
  const danger = isDangerous(request);
  const base = diff.isNewFile ? ui({ en: "Create file", es: "Crear archivo" }) : ui({ en: "Change file", es: "Cambiar archivo" });
  const title = danger ? joinSafe([base, ui({ en: " · ", es: " · " }), theme.glyph.fail, ui({ en: " INVISIBLE CHARACTERS", es: " CARACTERES INVISIBLES" })]) : base;
  const head = dotted([theme.style.bold(revealInvisible(diff.path)), changeCounts(diff, ctx), theme.style.dim(uiFormat({ en: "asked by: {o}", es: "lo pide: {o}" }, { o: originLabel(request.requestedBy, theme) }))]);
  const body = (options.layout ?? "full") === "full" ? diffRows(diff, ctx) : prose(theme.style.yellow(ui({ en: "long change: review it above", es: "cambio largo: revísalo arriba" })), ctx);
  const warning = danger
    ? prose(theme.style.red(joinSafe([theme.glyph.fail, SPACE(), ui({ en: "It has invisible or control characters, shown as ⟨U+…⟩.", es: "Tiene caracteres invisibles o de control, mostrados como ⟨U+…⟩." })])), ctx)
    : [];
  const question = diff.isNewFile ? ui({ en: "Create this file?", es: "¿Crear este archivo?" }) : ui({ en: "Apply this change?", es: "¿Aplicar este cambio?" });
  return prompt(request, title, [head, ...body, ...warning, question], fileOptions(request, ctx));
}

/* ───────────────────────── Public API ───────────────────────── */

export function permissionPrompt(request: PermissionRequest, ctx: ViewContext, options: PermissionPromptOptions = {}): ChoicePrompt<PermissionChoice> {
  switch (request.kind) {
    case "command":
      return commandPrompt(request, ctx, options);
    case "file":
      return filePrompt(request, ctx, options);
    default:
      return unreachable(request);
  }
}

/** The whole diff for the scrollback (`d`, and before a compact file prompt). Rows wrap losslessly. */
export function fullDiffLines(diff: FileDiff, ctx: ViewContext): SafeText[] {
  const gap = ctx.theme.style.dim(ctx.theme.glyph.gap);
  const head = dotted([ctx.theme.style.bold(revealInvisible(diff.path)), changeCounts(diff, ctx)]);
  return [head, ...diffRows(diff, ctx)].flatMap((row) => wrapExact(row, ctx.width, gap));
}

/** What S15 commits before a compact prompt: the whole command and why, or the whole diff (A16.4). */
export function permissionScrollback(request: PermissionRequest, ctx: ViewContext): SafeText[] {
  if (request.kind === "file") return fullDiffLines(request.diff, ctx);
  const gap = ctx.theme.style.dim(ctx.theme.glyph.gap);
  const title = ctx.theme.style.bold(ui({ en: "Command to approve (in full):", es: "Comando que se pide aprobar (completo):" }));
  const lines = [title, revealInvisible(request.command), ...(request.why !== undefined ? [whyLine(request.why)] : [])];
  return lines.flatMap((line) => wrapExact(line, ctx.width, gap));
}

export interface PlacedPrompt {
  readonly prompt: ChoicePrompt<PermissionChoice>;
  /** Commit these first (empty when the full prompt fits). */
  readonly scrollback: readonly SafeText[];
}

/**
 * A16.4: the full prompt when `fits` says the live region can draw it whole, otherwise the
 * scrollback lines plus the compact prompt. S15 passes `fits` built from `region.fits(renderSelect(...))`.
 */
export function placePermissionPrompt(request: PermissionRequest, ctx: ViewContext, fits: (prompt: ChoicePrompt<PermissionChoice>) => boolean, options: Omit<PermissionPromptOptions, "layout"> = {}): PlacedPrompt {
  const full = permissionPrompt(request, ctx, { ...options, layout: "full" });
  if (fits(full)) return { prompt: full, scrollback: [] };
  return { prompt: permissionPrompt(request, ctx, { ...options, layout: "compact" }), scrollback: permissionScrollback(request, ctx) };
}
