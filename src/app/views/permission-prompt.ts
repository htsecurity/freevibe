import { isAfterChanges, isDangerous, offersSessionGrant, type PermissionChoice } from "../../agent/permissions/prompt-rules.js";
import type { CardSpec } from "../../agent/service/card-spec.js";
import { idnUnicodeHost, permissionCard } from "../../agent/service/cards.js";
import { COMMON_COPY, PERMISSION_COPY, WEB_COPY } from "../../agent/service/copy.js";
import { PERMISSION_KEY_GUARD_MS } from "../../agent/service/prompt-guard.js";
import type { AnswerOrigin, DiffLine, FileDiff, PermissionRequest } from "../../agent/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { revealInvisible } from "../../lib/sanitize.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { padCells, truncateCells, wrapExact } from "../../tui/wrap.js";
import { boxInner, cardText, count, dotted, label, localized, MAX_MODEL, modelName, prose, proseLabel, SPACE, unreachable, type ModelFacts, type ViewContext } from "./format.js";

/**
 * Permission prompts (spec §5.2, §7.4). Security-critical (T5):
 * - the command, the working folder, the model's "why", the target path and every diff line pass
 *   revealInvisible, never stripTerminal or safeLabel, and are never truncated (box rows wrap
 *   losslessly). stripTerminal would hide the rest of a line after `ESC ]` (A15.4);
 * - "danger" is decided by the core rules (agent/permissions/prompt-rules.ts, SC-14), which fail closed:
 *   a red classification, the classifier's own invisible flag, or any invisible character (newlines and
 *   tabs included, A15.4) in the command, folder or why turns the box red and removes the session
 *   grant, whatever `grantable` says; the loop re-checks a session answer with the same rules;
 * - A16.4: when the full box does not fit the terminal (`!region.fits(frame)`), S15 commits
 *   `permissionScrollback()` first and opens the compact prompt, whose height does not depend on the
 *   command, the why or the diff (`placePermissionPrompt` does both).
 * - Web spec D7: the options (values, order, labels), the default, the cancel value, the tone and the
 *   key guard come from the shared CardSpec (agent/service/cards.ts), and every word from
 *   agent/service/copy.ts, so the TUI and the web offer the same answers. The command, folder, why and
 *   diff are drawn here from the request, never from the card.
 */

/** What the user chose (S15 maps it to a PermissionDecision); the rules live in the core (SC-14). */
export type { PermissionChoice } from "../../agent/permissions/prompt-rules.js";
export { isAfterChanges, isDangerous, offersSessionGrant } from "../../agent/permissions/prompt-rules.js";

export type PromptLayout = "full" | "compact";

export interface PermissionPromptOptions {
  readonly layout?: PromptLayout;
  /** Live facts of the model that asked (request.requestedBy): «lo pide:» names it as the status line does. */
  readonly requesterFacts?: ModelFacts;
  /** The asking provider's catalog name (Kilo); without it «lo pide:» shows its id. */
  readonly requesterProvider?: string;
  /** §5.3: the once-per-session sentence on the first command prompt. */
  readonly firstCommand?: boolean;
  /** F4: the other agent's client, named on the dirty card (service/cards.ts otherAgentName). */
  readonly otherAgentClient?: string;
}

/** §5.2: pending type-ahead is discarded and keys are ignored this long (shared with the web, §5.4). */
export { PERMISSION_KEY_GUARD_MS };

type CommandRequest = Extract<PermissionRequest, { kind: "command" }>;
type FileRequest = Extract<PermissionRequest, { kind: "file" }>;
type WebRequest = Extract<PermissionRequest, { kind: "web" }>;

const quoted = (text: SafeText): SafeText => uiFormat(PERMISSION_COPY.quoted, { t: text });
const TITLE_SEPARATOR = (): SafeText => ui(COMMON_COPY.titleSeparator);

/**
 * `lo pide: kilo › Beam Contributor`: the provider and the model's display name (modelName, as the status
 * line shows it: the live catalog's name, else a tidy id), `(pedido)` while no model has answered yet.
 */
function askedBy(origin: AnswerOrigin, ctx: ViewContext, facts: ModelFacts | undefined, provider?: string): SafeText {
  const { theme } = ctx;
  const name = modelName(origin.served ?? origin.model, facts, MAX_MODEL);
  const model = origin.served !== undefined ? name : joinSafe([name, SPACE(), theme.style.textMuted(ui(PERMISSION_COPY.requestedModel))]);
  return uiFormat(PERMISSION_COPY.askedBy, { o: joinSafe([label(provider ?? origin.provider), SPACE(), theme.glyph.prompt, SPACE(), model]) });
}

function hintFor(request: PermissionRequest, options: number): SafeText {
  const keys = uiFormat({ en: "1-{n} or ↑↓ Enter · Esc = No", es: "1-{n} o ↑↓ Enter · Esc = No" }, { n: options });
  return request.kind === "file" ? joinSafe([keys, ui({ en: " · d = see the whole change", es: " · d = ver el cambio completo" })]) : keys;
}

/** The card's structure, with labels drawn by `label` (the card's own words unless the TUI words them differently). */
function prompt(
  request: PermissionRequest,
  card: CardSpec,
  title: SafeText,
  body: readonly SafeText[],
  label: (option: CardSpec["options"][number]) => SafeText,
): ChoicePrompt<PermissionChoice> {
  const options = card.options.map((option): ChoiceOption<PermissionChoice> => ({ label: label(option), value: option.value as PermissionChoice }));
  return {
    title,
    body,
    options,
    initialIndex: Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue)),
    cancelValue: card.cancelValue as PermissionChoice,
    tone: card.tone === "danger" ? "danger" : "normal",
    keyGuardMs: card.keyGuardMs,
    hint: hintFor(request, options.length),
    ...(request.kind === "file" ? { extraKeys: { d: "show-diff" as const } } : {}),
  };
}

/**
 * A card option's label: the card's static copy words (cards.ts never fills a permission label), wrapped
 * at word breaks to the box. Short labels come out unchanged.
 */
function cardLabel(option: CardSpec["options"][number], ctx: ViewContext): SafeText {
  return proseLabel(cardText(option.label), ctx);
}

/* ───────────────────────── Commands ───────────────────────── */

function commandTitle(request: CommandRequest, ctx: ViewContext): SafeText {
  const base = ui(PERMISSION_COPY.commandTitle);
  const g = ctx.theme.glyph;
  if (isDangerous(request)) return joinSafe([base, TITLE_SEPARATOR(), g.fail, SPACE(), ui(PERMISSION_COPY.dangerousTag)]);
  if (request.classification.level === "amber") return joinSafe([base, TITLE_SEPARATOR(), g.warn, SPACE(), ui(PERMISSION_COPY.carefulTag)]);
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
  const paint = red ? theme.style.danger : theme.style.warning;
  const reasons = classification.reasons.map((reason) => paint(joinSafe([mark, SPACE(), localized(reason)])));
  const hidden = isDangerous(request) && !red
    ? [theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), ui(PERMISSION_COPY.commandInvisible)]))]
    : [];
  const project = classification.runsProjectCode ? [ui(PERMISSION_COPY.runsProjectCode)] : [];
  const noGrant = offersSessionGrant(request) ? [] : [ui(PERMISSION_COPY.noSessionGrant)];
  return [...reasons, ...hidden, ...project, ...noGrant].flatMap((text) => prose(text, ctx));
}

/** The command options: the card's, except that the full layout quotes the exact command in the session grant. */
function commandLabel(option: CardSpec["options"][number], request: CommandRequest, layout: PromptLayout, ctx: ViewContext): SafeText {
  if (option.value === "allow-session" && !isAfterChanges(request) && layout === "full") return sessionLabel(request, ctx);
  return cardLabel(option, ctx);
}

/** The grant quotes the exact command; when it doesn't fit one row, our words wrap at word breaks and the command keeps its own rows. */
function sessionLabel(request: CommandRequest, ctx: ViewContext): SafeText {
  const command = quoted(revealInvisible(request.command));
  const whole = uiFormat(PERMISSION_COPY.commandSessionQuoted, { c: command });
  if (textWidth(whole) <= boxInner(ctx) - 5) return whole;
  const lead = proseLabel(ui(PERMISSION_COPY.commandSessionLead), ctx);
  return joinSafe([lead, command], ui({ en: "\n", es: "\n" }));
}

function whyLine(why: string): SafeText {
  return uiFormat(PERMISSION_COPY.why, { w: revealInvisible(why) });
}

function commandPrompt(request: CommandRequest, ctx: ViewContext, options: PermissionPromptOptions): ChoicePrompt<PermissionChoice> {
  const layout = options.layout ?? "full";
  const card = permissionCard(request, { firstCommand: options.firstCommand === true, ...(options.otherAgentClient !== undefined ? { otherAgentClient: options.otherAgentClient } : {}) });
  const label = (option: CardSpec["options"][number]): SafeText => commandLabel(option, request, layout, ctx);
  const head = layout === "full"
    ? [ctx.theme.style.bold(revealInvisible(request.command)), ...whereLines(request, ctx), ...(request.why !== undefined ? [whyLine(request.why)] : [])]
    : [...prose(ctx.theme.style.warning(ui({ en: "long command: review it above", es: "comando largo: revísalo arriba" })), ctx), ...whereLines(request, ctx)];
  const requested = prose(ctx.theme.style.textMuted(askedBy(request.requestedBy, ctx, options.requesterFacts, options.requesterProvider)), ctx);
  if (isAfterChanges(request)) {
    // The card's own warnings (the dirty-card body, and the other-agent line, F4): sanitized like any card text.
    const warning = card.body.flatMap((line) => prose(ctx.theme.style.warning(joinSafe([ctx.theme.glyph.warn, SPACE(), cardText(line)])), ctx));
    return prompt(request, card, cardText(card.title), [...head, ...requested, ...warning], label);
  }
  const first = options.firstCommand ? prose(ctx.theme.style.textMuted(ui(PERMISSION_COPY.firstCommand)), ctx) : [];
  return prompt(request, card, commandTitle(request, ctx), [...head, ...requested, ...warningLines(request, ctx), ...first], label);
}

/* ───────────────────────── Web addresses (web_fetch) ───────────────────────── */

/** The card's labels; option 3 names the host, drawn through revealInvisible like the address. */
function webLabel(option: CardSpec["options"][number], request: WebRequest, ctx: ViewContext): SafeText {
  if (option.value !== "allow-session") return cardLabel(option, ctx);
  return proseLabel(uiFormat(WEB_COPY.session, { h: revealInvisible(request.host) }), ctx);
}

function redirectLine(from: string): SafeText {
  return uiFormat(WEB_COPY.redirect, { f: revealInvisible(from) });
}

/** No first and on Esc (cancel-first); the whole URL as it will be fetched, never cut. */
function webPrompt(request: WebRequest, ctx: ViewContext, options: PermissionPromptOptions): ChoicePrompt<PermissionChoice> {
  const { theme } = ctx;
  const card = permissionCard(request);
  const address = (options.layout ?? "full") === "full"
    ? [theme.style.bold(revealInvisible(request.url))]
    : prose(theme.style.warning(ui(WEB_COPY.longAddress)), ctx);
  const host = uiFormat(WEB_COPY.site, { h: revealInvisible(request.host) });
  // F8: a punycode host may imitate another site; its Unicode form is shown and the session option is gone.
  const unicode = idnUnicodeHost(request.host);
  const idn = unicode !== undefined ? prose(theme.style.warning(joinSafe([theme.glyph.warn, SPACE(), uiFormat(WEB_COPY.idn, { u: revealInvisible(unicode) })])), ctx) : [];
  const from = request.redirectFrom !== undefined ? prose(redirectLine(request.redirectFrom), ctx) : [];
  const requested = prose(theme.style.textMuted(askedBy(request.requestedBy, ctx, options.requesterFacts, options.requesterProvider)), ctx);
  const risk = prose(theme.style.warning(joinSafe([theme.glyph.warn, SPACE(), ui(WEB_COPY.risk)])), ctx);
  const hidden = isDangerous(request)
    ? prose(theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), ui(PERMISSION_COPY.fileInvisible)])), ctx)
    : [];
  const title = isDangerous(request) ? joinSafe([ui(WEB_COPY.title), TITLE_SEPARATOR(), theme.glyph.fail, SPACE(), ui(PERMISSION_COPY.invisibleTag)]) : ui(WEB_COPY.title);
  return prompt(request, card, title, [...address, host, ...idn, ...from, ...requested, ...risk, ...hidden], (option) => webLabel(option, request, ctx));
}

/* ───────────────────────── File changes ───────────────────────── */

/** How diff rows fill their space: the card cuts rows to fit; prompts never cut (§7.4) and wrap instead. */
export interface DiffRowFill {
  /** Cells an added or removed row's background reaches (rows that fit only). */
  readonly width: number;
  /** Cut rows to the width (tool cards). Permission prompts never set it. */
  readonly truncate?: boolean;
}

/**
 * `12   text`, `13 − text`, `13 + text`: faint right-aligned number, coloured sign, text through
 * revealInvisible in the terminal's own colour. Added and removed rows carry the diff background
 * up to `fill.width` when colour is on and the row fits (a longer prompt row wraps as it is).
 */
function diffRow(line: DiffLine, numberWidth: number, ctx: ViewContext, fill: DiffRowFill): SafeText {
  const { style } = ctx.theme;
  const number = style.textFaint(joinSafe([spaces(Math.max(0, numberWidth - String(line.line).length)), uiFormat({ en: "{n}", es: "{n}" }, { n: line.line })]));
  const text = revealInvisible(line.text);
  const sign = line.kind === "add" ? style.success(ui({ en: "+", es: "+" })) : line.kind === "remove" ? style.danger(ui({ en: "−", es: "−" })) : SPACE();
  const whole = joinSafe([number, SPACE(), sign, SPACE(), text]);
  const row = fill.truncate ? truncateCells(whole, fill.width, ctx.theme) : whole;
  switch (line.kind) {
    case "context":
      return row;
    case "add":
    case "remove": {
      const background = line.kind === "add" ? style.diffAddBg : style.diffDelBg;
      const padded = ctx.theme.options.color && textWidth(row) <= fill.width ? padCells(row, fill.width) : row;
      return background(padded);
    }
    default:
      return unreachable(line.kind);
  }
}

/** Diff rows with a dim `…` where a hunk ends and the next begins. */
export function diffRows(diff: FileDiff, ctx: ViewContext, fill: DiffRowFill = { width: ctx.width }): SafeText[] {
  const numberWidth = Math.max(1, ...diff.lines.map((line) => String(line.line).length));
  const gap = ctx.theme.style.textMuted(ctx.theme.glyph.ellipsis);
  return diff.lines.flatMap((line, index) => {
    const before = diff.lines[index - 1];
    const jump = before !== undefined && line.kind !== "remove" && before.kind !== "remove" && line.line > before.line + 1;
    const row = diffRow(line, numberWidth, ctx, fill);
    return jump ? [gap, row] : [row];
  });
}

function changeCounts(diff: FileDiff, ctx: ViewContext): SafeText {
  return joinSafe([ctx.theme.style.success(uiFormat({ en: "+{n}", es: "+{n}" }, { n: count(diff.added) })), SPACE(), ctx.theme.style.danger(uiFormat({ en: "−{n}", es: "−{n}" }, { n: count(diff.removed) }))]);
}

function filePrompt(request: FileRequest, ctx: ViewContext, options: PermissionPromptOptions): ChoicePrompt<PermissionChoice> {
  const { diff } = request;
  const { theme } = ctx;
  const danger = isDangerous(request);
  const card = permissionCard(request);
  const base = diff.isNewFile ? ui(PERMISSION_COPY.createFileTitle) : ui(PERMISSION_COPY.changeFileTitle);
  const title = danger ? joinSafe([base, TITLE_SEPARATOR(), theme.glyph.fail, SPACE(), ui(PERMISSION_COPY.invisibleTag)]) : base;
  const head = dotted([theme.style.bold(revealInvisible(diff.path)), changeCounts(diff, ctx), theme.style.textMuted(askedBy(request.requestedBy, ctx, options.requesterFacts, options.requesterProvider))]);
  const body = (options.layout ?? "full") === "full" ? diffRows(diff, ctx, { width: boxInner(ctx) }) : prose(theme.style.warning(ui({ en: "long change: review it above", es: "cambio largo: revísalo arriba" })), ctx);
  const warning = danger
    ? prose(theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), ui(PERMISSION_COPY.fileInvisible)])), ctx)
    : [];
  const question = diff.isNewFile ? ui(PERMISSION_COPY.createQuestion) : ui(PERMISSION_COPY.changeQuestion);
  return prompt(request, card, title, [head, ...body, ...warning, question], (option) => cardLabel(option, ctx));
}

/* ───────────────────────── Public API ───────────────────────── */

export function permissionPrompt(request: PermissionRequest, ctx: ViewContext, options: PermissionPromptOptions = {}): ChoicePrompt<PermissionChoice> {
  switch (request.kind) {
    case "command":
      return commandPrompt(request, ctx, options);
    case "file":
      return filePrompt(request, ctx, options);
    case "mcp": {
      const card = permissionCard(request);
      const lines = [request.server, request.endpoint, request.tool, request.arguments].map(revealInvisible);
      return prompt(request, card, localized(card.title), [...lines, ...card.body.map(localized)], (option) => cardLabel(option, ctx));
    }
    case "web":
      return webPrompt(request, ctx, options);
    default:
      return unreachable(request);
  }
}

/** The whole diff for the scrollback (`d`, and before a compact file prompt). Rows wrap losslessly. */
export function fullDiffLines(diff: FileDiff, ctx: ViewContext): SafeText[] {
  const gap = ctx.theme.style.textFaint(ctx.theme.glyph.gap);
  const head = dotted([ctx.theme.style.bold(revealInvisible(diff.path)), changeCounts(diff, ctx)]);
  return [head, ...diffRows(diff, ctx)].flatMap((row) => wrapExact(row, ctx.width, gap));
}

/** What S15 commits before a compact prompt: the whole command and why, the whole URL, or the whole diff (A16.4). */
export function permissionScrollback(request: PermissionRequest, ctx: ViewContext): SafeText[] {
  if (request.kind === "mcp") return [request.server, request.endpoint, request.tool, request.arguments].map(revealInvisible);
  if (request.kind === "file") return fullDiffLines(request.diff, ctx);
  const gap = ctx.theme.style.textFaint(ctx.theme.glyph.gap);
  if (request.kind === "web") {
    const title = ctx.theme.style.bold(ui(WEB_COPY.scrollbackTitle));
    const lines = [title, revealInvisible(request.url), ...(request.redirectFrom !== undefined ? [redirectLine(request.redirectFrom)] : [])];
    return lines.flatMap((line) => wrapExact(line, ctx.width, gap));
  }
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
