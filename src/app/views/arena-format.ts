/**
 * Shared pieces of the arena's terminal views (design "Terminal"): lane colours, status marks, activity
 * and stop-reason words, money and time formats, the podium order and the cost bar. Pure: everything comes
 * in as data plus a ViewContext; untrusted text (model names, paths, commands) goes through label().
 */
import type { LaneActivity, LaneResult, LaneState, LaneStatus, StopReason } from "../../arena/types.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { repeatGlyph, type Theme } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import { label, MAX_MODEL, MAX_PATH, SPACE, unreachable } from "./format.js";

type Style = (text: SafeText) => SafeText;

/**
 * Lane colours, in lane order, from the theme's own tokens (the lane number is always shown too). Never a
 * status colour (success, danger) nor muted grey, which read as "done", "failed" or "disabled"; the theme
 * has five other hues, so a sixth lane reuses the first.
 */
export function laneStyle(lane: number, theme: Theme): Style {
  const { style } = theme;
  const styles: readonly Style[] = [style.accent, style.info, style.code, style.warning, style.text];
  return styles[(Math.max(1, lane) - 1) % styles.length] ?? style.accent;
}

/** A lane's coloured marker: `● 1`. */
export function laneMarker(lane: number, theme: Theme): SafeText {
  return joinSafe([laneStyle(lane, theme)(theme.glyph.active), SPACE(), theme.style.bold(safeNumber(lane))]);
}

/** Money on the board: four decimals under $10 so the counters tick visibly, then cents. */
export function usd(amount: number): SafeText {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return label(`$${safe < 10 ? safe.toFixed(4) : safe.toFixed(2)}`, 20);
}

/** A cap: cents (`$1.00`), four decimals only for a cap under one cent. */
export function capUsd(amount: number): SafeText {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return label(`$${safe > 0 && safe < 0.01 ? safe.toFixed(4) : safe.toFixed(2)}`, 20);
}

/** `m:ss` (or `h:mm:ss`) since the start, for the board header and the plain lines. */
export function stopwatch(ms: number): SafeText {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  const two = (value: number): SafeText => safeNumber(value, { minimumIntegerDigits: 2, useGrouping: false });
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (hours > 0) return uiFormat({ en: "{h}:{m}:{s}", es: "{h}:{m}:{s}" }, { h: hours, m: two(minutes), s: two(seconds % 60) });
  return uiFormat({ en: "{m}:{s}", es: "{m}:{s}" }, { m: minutes, s: two(seconds % 60) });
}

/** A lane's running time: ticked from `startedAt` while it works, the engine's figure once it stopped. */
export function laneMs(lane: Pick<LaneState, "status" | "startedAt" | "elapsedMs">, now: number): number {
  const live = lane.status === "running" && lane.startedAt !== undefined;
  return live ? Math.max(lane.elapsedMs, now - (lane.startedAt ?? now)) : lane.elapsedMs;
}

export const isWorking = (status: LaneStatus): boolean => status === "starting" || status === "running";

export function statusWord(status: LaneStatus): SafeText {
  switch (status) {
    case "starting": return ui({ en: "copying", es: "copiando" });
    case "running": return ui({ en: "running", es: "trabajando" });
    case "finished": return ui({ en: "finished", es: "terminado" });
    case "failed": return ui({ en: "failed", es: "falló" });
    case "stopped": return ui({ en: "stopped", es: "parado" });
    case "budget": return ui({ en: "cap hit", es: "tope" });
    case "limit": return ui({ en: "limit", es: "límite" });
    default: return unreachable(status);
  }
}

/** The status mark: the spinner frame while working, then ✓ ✗ ○ !. */
export function statusMark(status: LaneStatus, theme: Theme, frame: number): SafeText {
  const { glyph, style, spinner } = theme;
  const spin = spinner[Math.abs(frame) % spinner.length] ?? glyph.active;
  switch (status) {
    case "starting": return style.textMuted(spin);
    case "running": return style.accent(spin);
    case "finished": return style.success(glyph.ok);
    case "failed": return style.danger(glyph.fail);
    case "stopped": return style.warning(glyph.idle);
    case "budget":
    case "limit": return style.warning(glyph.warn);
    default: return unreachable(status);
  }
}

/** Mark and word, coloured by meaning. */
export function statusText(status: LaneStatus, theme: Theme, frame: number): SafeText {
  const word = statusWord(status);
  const { style } = theme;
  const painted = status === "finished" ? style.success(word) : status === "failed" ? style.danger(word) : isWorking(status) ? style.text(word) : style.warning(word);
  return joinSafe([statusMark(status, theme, frame), SPACE(), painted]);
}

export function stopReasonText(reason: StopReason): SafeText {
  switch (reason) {
    case "done": return ui({ en: "done", es: "hecho" });
    case "arena-cap": return ui({ en: "arena cap reached", es: "tope de la arena alcanzado" });
    case "lane-cap": return ui({ en: "lane cap reached", es: "tope del carril alcanzado" });
    case "requests": return ui({ en: "request limit reached", es: "límite de peticiones alcanzado" });
    case "time": return ui({ en: "time limit reached", es: "límite de tiempo alcanzado" });
    case "user": return ui({ en: "stopped by you", es: "parado por ti" });
    case "error": return ui({ en: "ended with an error", es: "terminó con un error" });
    case "quota": return ui({ en: "out of quota", es: "sin cuota" });
    case "stuck": return ui({ en: "stuck in a loop", es: "atascado en un bucle" });
    case "crashed": return ui({ en: "crashed", es: "se cayó" });
    default: return unreachable(reason);
  }
}

/** What the lane is doing, one line; the model's paths and commands are already redacted by the engine. */
export function activityText(activity: LaneActivity, theme: Theme): SafeText {
  const { glyph, style } = theme;
  switch (activity.kind) {
    case "starting": return style.textMuted(ui({ en: "copying the project", es: "copiando el proyecto" }));
    case "thinking": return joinSafe([style.accent(glyph.thought), SPACE(), ui({ en: "thinking", es: "pensando" })]);
    case "writing": return joinSafe([style.accent(glyph.write), SPACE(), uiFormat({ en: "writing {p}", es: "escribiendo {p}" }, { p: style.code(label(activity.path, MAX_PATH)) })]);
    case "reading": return joinSafe([style.textMuted(glyph.prompt), SPACE(), uiFormat({ en: "reading {p}", es: "leyendo {p}" }, { p: style.code(label(activity.path, MAX_PATH)) })]);
    case "running": return joinSafe([style.warning(glyph.prompt), SPACE(), uiFormat({ en: "running {c}", es: "ejecutando {c}" }, { c: style.code(label(activity.command, MAX_PATH)) })]);
    case "browsing": return joinSafe([style.info(glyph.prompt), SPACE(), ui({ en: "reading the web", es: "leyendo la web" })]);
    case "tool": return joinSafe([style.textMuted(glyph.prompt), SPACE(), uiFormat({ en: "using {t}", es: "usando {t}" }, { t: label(activity.name, 60) })]);
    case "waiting": return style.warning(uiFormat({ en: "waiting {n} s for the provider", es: "esperando {n} s al proveedor" }, { n: Math.max(0, Math.ceil(activity.seconds)) }));
    case "checking": return joinSafe([style.info(glyph.thought), SPACE(), ui({ en: "running the check", es: "ejecutando la comprobación" })]);
    case "done": return style.success(ui({ en: "done", es: "hecho" }));
    case "stopped": return style.textMuted(stopReasonText(activity.reason));
    default: return unreachable(activity);
  }
}

/** A model name as the board shows it: the full `provider/model` ref, bounded. */
export function modelLabel(model: string): SafeText {
  return label(model, MAX_MODEL);
}

const withoutProvider = (model: string): string => (model.indexOf("/") > 0 ? model.slice(model.indexOf("/") + 1) : model);

/**
 * The model name in `width` cells. The lanes in `others` are named alike: when every full
 * `provider/model` ref fits, each keeps it; when one does not, every lane drops its provider (only
 * when no other lane has the same id, so two providers of one model never look alike). A name that
 * still does not fit is cut.
 */
export function fitModel(model: string, width: number, theme: Theme, others: readonly string[] = []): SafeText {
  const full = modelLabel(model);
  const fits = (ref: string): boolean => textWidth(modelLabel(ref)) <= width;
  const short = withoutProvider(model);
  const unique = others.every((other) => other === model || withoutProvider(other) !== short);
  if (fits(model) && (!unique || [model, ...others].every(fits))) return full;
  return truncateCells(unique ? modelLabel(short) : full, width, theme);
}

/** `█████░░░` of `width` cells for a ratio in [0, 1]; the filled part in `paint`. */
export function bar(ratio: number, width: number, theme: Theme, paint: Style): SafeText {
  const cells = Math.max(0, Math.floor(width));
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * cells)) : 0;
  return joinSafe([paint(repeatGlyph(theme.glyph.barFull, filled)), theme.style.textFaint(repeatGlyph(theme.glyph.barEmpty, cells - filled))]);
}

/** A ratio as a whole percentage, `4%` (`4 %` in Spanish). */
export function percent(ratio: number): SafeText {
  const value = Number.isFinite(ratio) ? Math.round(Math.max(0, ratio) * 100) : 0;
  return uiFormat({ en: "{p}%", es: "{p} %" }, { p: value });
}

/**
 * Lanes marked "cheapest", once that is settled: among lanes that answered at least once and did not
 * fail, the lowest cost of a lane that stopped working (its cost is final), when every other lane has
 * already spent more (a lane still working can only spend more). Nothing while fewer than two lanes
 * compete, while they all cost the same (all free) or while a working lane is still below.
 */
export function cheapestLanes(lanes: readonly Pick<LaneState, "lane" | "costUsd" | "requests" | "status">[]): ReadonlySet<number> {
  const competing = lanes.filter((lane) => lane.requests > 0 && lane.status !== "failed");
  if (competing.length < 2) return new Set();
  const costs = competing.map((lane) => lane.costUsd);
  if (Math.max(...costs) - Math.min(...costs) < 1e-9) return new Set();
  const settled = competing.filter((lane) => !isWorking(lane.status));
  if (settled.length === 0) return new Set();
  const low = Math.min(...settled.map((lane) => lane.costUsd));
  const marked = settled.filter((lane) => lane.costUsd - low < 1e-9);
  // A lane still working can only spend more, and one on its first request may answer for less: the mark
  // waits until every other lane still in the race has spent more.
  const inRace = lanes.filter((lane) => lane.status !== "failed" && (lane.requests > 0 || isWorking(lane.status)));
  const settledLow = inRace.every((lane) => marked.includes(lane) || lane.costUsd - low > 1e-9);
  return settledLow ? new Set(marked.map((lane) => lane.lane)) : new Set();
}

const checkRank = (result: LaneResult): number => (result.check?.status === "passed" ? 0 : 1);

/**
 * How much a lane did: 0 finished, 1 worked (answered at least once) but was stopped by a cap, a limit
 * or the user, 2 failed or never answered. A lane that crashed at $0 must never outrank one that worked.
 */
export function laneTier(result: Pick<LaneResult, "status" | "requests">): number {
  if (result.status === "finished") return 0;
  return result.status !== "failed" && result.requests > 0 ? 1 : 2;
}

/** The podium order (design "Terminal"): finished, then worked, then failed; then a passed check, then cheapest, then fastest. */
export function rankLanes(results: readonly LaneResult[]): readonly LaneResult[] {
  return [...results].sort((a, b) =>
    laneTier(a) - laneTier(b)
    || checkRank(a) - checkRank(b)
    || a.costUsd - b.costUsd
    || a.ms - b.ms
    || a.lane - b.lane);
}

/** `1st`, `2nd`, `3rd`, `4th` (`1.º` in Spanish). */
export function place(rank: number): SafeText {
  switch (rank) {
    case 1: return ui({ en: "1st", es: "1.º" });
    case 2: return ui({ en: "2nd", es: "2.º" });
    case 3: return ui({ en: "3rd", es: "3.º" });
    default: return uiFormat({ en: "{n}th", es: "{n}.º" }, { n: rank });
  }
}

/** Added and removed lines of a lane's changed files: `3 files +40 −2`. */
export function filesSummary(result: Pick<LaneResult, "files" | "filesTruncated">, theme: Theme): SafeText {
  const added = result.files.reduce((sum, file) => sum + file.added, 0);
  const removed = result.files.reduce((sum, file) => sum + file.removed, 0);
  const files = result.files.length === 1 ? ui({ en: "1 file", es: "1 archivo" }) : uiFormat({ en: "{n} files", es: "{n} archivos" }, { n: result.files.length });
  return joinSafe([
    files,
    ...(result.filesTruncated ? [ui({ en: "+", es: "+" })] : []),
    SPACE(),
    theme.style.success(uiFormat({ en: "+{n}", es: "+{n}" }, { n: added })),
    SPACE(),
    theme.style.danger(uiFormat({ en: "-{n}", es: "-{n}" }, { n: removed })),
  ]);
}

/** The check result in a few words; `short` for the results table. */
export function checkText(result: Pick<LaneResult, "check">, theme: Theme, short = false): SafeText {
  const check = result.check;
  const { style, glyph } = theme;
  if (check === undefined) return style.textFaint(short ? ui({ en: "-", es: "-" }) : ui({ en: "no check", es: "sin comprobación" }));
  switch (check.status) {
    case "passed": return style.success(joinSafe([glyph.ok, SPACE(), short ? ui({ en: "passed", es: "pasa" }) : ui({ en: "check passed", es: "comprobación superada" })]));
    case "failed": return style.danger(joinSafe([glyph.fail, SPACE(), short ? ui({ en: "failed", es: "falla" }) : ui({ en: "check failed", es: "comprobación falló" })]));
    case "timeout": return style.warning(joinSafe([glyph.warn, SPACE(), short ? ui({ en: "timeout", es: "sin tiempo" }) : ui({ en: "check timed out", es: "comprobación sin tiempo" })]));
    case "skipped": return style.textMuted(short ? ui({ en: "skipped", es: "omitida" }) : ui({ en: "check skipped", es: "comprobación omitida" }));
    default: return unreachable(check.status);
  }
}

/** The models that answered besides the lane's own, when the engine flagged a mismatch. */
export function otherServers(lane: Pick<LaneState, "model" | "servedBy" | "mismatch">): readonly string[] {
  if (!lane.mismatch) return [];
  const others = lane.servedBy.filter((served) => served !== lane.model);
  return others.length > 0 ? others : lane.servedBy;
}

/** `! also answered by: x/y` for a lane with a mismatch (anti-goal: never hide another model answering). */
export function mismatchText(lane: Pick<LaneState, "model" | "servedBy" | "mismatch">, theme: Theme): SafeText | undefined {
  const others = otherServers(lane);
  if (others.length === 0) return undefined;
  return theme.style.warning(joinSafe([
    theme.glyph.warn,
    SPACE(),
    uiFormat({ en: "answered by another model: {m}", es: "respondió otro modelo: {m}" }, { m: label(others.join(", "), MAX_MODEL * 2) }),
  ]));
}
