import { joinSafe, safeNumber, ui, uiFormat } from "../../lib/safe-text.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { padCells, truncateCells } from "../../tui/wrap.js";
import { fitModel, laneMarker, percent, rankLanes, stopwatch, usd } from "./arena-format.js";
import { ago, heading, label, SPACE } from "./format.js";
const INDENT = 3;
/** Most runs listed; older ones stay on disk. */
export const HISTORY_RUNS = 15;
const MODEL_WIDTH = 32;
/** The winner's model name once the Judge column is shown: the column's 7 cells come out of it, not the task's. */
const JUDGED_WINNER_MODEL_WIDTH = 24;
function rows(cells, right, ctx) {
    const widths = cells.reduce((max, row) => row.map((cell, index) => Math.max(max[index] ?? 0, textWidth(cell))), []);
    return cells.map((row) => truncateCells(joinSafe([spaces(INDENT), joinSafe(row.map((cell, index) => {
            const width = widths[index] ?? 0;
            return right.has(index) ? joinSafe([spaces(width - textWidth(cell)), cell]) : padCells(cell, width);
        }), spaces(2))]), ctx.width, ctx.theme));
}
const DAY_MS = 24 * 60 * 60 * 1_000;
/** "55 min ago" within a day, then the date and time in the user's zone. */
function when(at, ctx) {
    if (ctx.now - at < DAY_MS)
        return ago(ctx.now - at);
    const locale = ui({ en: "en-GB", es: "es-ES" });
    return label(new Intl.DateTimeFormat(locale, { timeZone: ctx.timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(at), 40);
}
/** The winner column; `named` are every model the column shows, so they are all named alike (fitModel), in `width` cells. */
function winnerOf(run, theme, named, width) {
    const result = run.result;
    if (result === undefined)
        return theme.style.warning(ui({ en: "unfinished", es: "sin terminar" }));
    const voted = run.vote === undefined ? undefined : result.lanes.find((lane) => lane.lane === run.vote?.lane);
    if (voted !== undefined)
        return joinSafe([theme.style.accent(theme.glyph.score), SPACE(), laneMarker(voted.lane, theme), SPACE(), fitModel(voted.model, width, theme, named)]);
    const best = rankLanes(result.lanes)[0];
    if (best === undefined)
        return theme.style.textMuted(ui({ en: "no lanes", es: "sin carriles" }));
    return joinSafe([theme.style.textMuted(ui({ en: "no vote · best:", es: "sin voto · mejor:" })), SPACE(), laneMarker(best.lane, theme), SPACE(), fitModel(best.model, width, theme, named)]);
}
/**
 * The AI judge's pick of a run: its lane marker alone (the model is one `freevibe arena judge <id>` away;
 * a model name here would cost the task its room), "no pick" when it found no usable entry, "-" when
 * never judged.
 */
function judgePickOf(run, theme) {
    const verdict = run.judge;
    if (verdict === undefined)
        return theme.style.textFaint(ui({ en: "-", es: "-" }));
    const picked = verdict.winner === undefined ? undefined : run.result?.lanes.find((lane) => lane.lane === verdict.winner);
    if (picked === undefined)
        return theme.style.textMuted(ui({ en: "no pick", es: "sin elección" }));
    return laneMarker(picked.lane, theme);
}
const judged = (runs) => runs.some((run) => run.judge !== undefined);
function runLines(runs, ctx) {
    const { theme } = ctx;
    if (runs.length === 0) {
        return [joinSafe([spaces(INDENT), theme.style.textMuted(ui({ en: 'No runs yet. Start one: freevibe arena "your task"', es: 'Aún no hay carreras. Empieza una: freevibe arena "tu tarea"' }))])];
    }
    const shown = runs.slice(0, HISTORY_RUNS);
    const named = shown.flatMap((run) => run.result?.lanes.map((lane) => lane.model) ?? []);
    // The task is last: it is the column a narrow terminal cuts. The judge's pick (a lane marker) comes
    // before the winner, whose long model name a narrow terminal cuts next.
    const withJudge = judged(shown);
    const winnerWidth = withJudge ? JUDGED_WINNER_MODEL_WIDTH : MODEL_WIDTH;
    const table = rows([
        [
            ui({ en: "Run", es: "Ejecución" }), ui({ en: "When", es: "Cuándo" }), ui({ en: "Models", es: "Modelos" }), ui({ en: "Cost", es: "Coste" }),
            ...(withJudge ? [ui({ en: "Judge", es: "Juez" })] : []), ui({ en: "Winner", es: "Ganador" }), ui({ en: "Task", es: "Tarea" }),
        ].map((title) => theme.style.textMuted(title)),
        ...shown.map((run) => [
            theme.style.accent(label(run.runId, 40)),
            when(run.createdAt, ctx),
            safeNumber(run.spec.models.length),
            usd(run.result?.totalCostUsd ?? run.lanes.reduce((sum, lane) => sum + lane.costUsd, 0)),
            ...(withJudge ? [judgePickOf(run, theme)] : []),
            winnerOf(run, theme, named, winnerWidth),
            theme.style.textMuted(label(`"${run.spec.task}"`, 60)),
        ]),
    ], new Set([2, 3]), ctx);
    const more = runs.length > shown.length
        ? [joinSafe([spaces(INDENT), theme.style.textMuted(uiFormat({ en: "… and {n} older runs", es: "… y {n} carreras más antiguas" }, { n: runs.length - shown.length }))])]
        : [];
    return [...table, ...more];
}
/** `withJudge`: the AI judge's picks get their own column beside your wins, never added to them. */
function boardLines(board, ctx, withJudge) {
    const { theme } = ctx;
    if (board.length === 0)
        return [joinSafe([spaces(INDENT), theme.style.textMuted(ui({ en: "No finished runs yet.", es: "Aún no hay carreras terminadas." }))])];
    return rows([
        [
            ui({ en: "Model", es: "Modelo" }), ui({ en: "Wins", es: "Victorias" }), ...(withJudge ? [ui({ en: "Judge", es: "Juez" })] : []),
            ui({ en: "Runs", es: "Carreras" }), ui({ en: "Finished", es: "Terminadas" }), ui({ en: "Median cost", es: "Coste mediano" }), ui({ en: "Median time", es: "Tiempo mediano" }),
        ].map((title) => theme.style.textMuted(title)),
        ...board.map((row, index) => [
            joinSafe([index === 0 && row.wins > 0 ? theme.style.accent(theme.glyph.score) : SPACE(), SPACE(), theme.style.bold(fitModel(row.model, MODEL_WIDTH, theme, board.map((item) => item.model)))]),
            theme.style.bold(safeNumber(row.wins)),
            ...(withJudge ? [safeNumber(row.judgeWins)] : []),
            safeNumber(row.runs),
            percent(row.finishRate),
            // Medians cover finished lanes only: a model that never finished has none.
            row.finished > 0 ? usd(row.medianCostUsd) : theme.style.textFaint(ui({ en: "-", es: "-" })),
            row.finished > 0 ? stopwatch(row.medianMs) : theme.style.textFaint(ui({ en: "-", es: "-" })),
        ]),
    ], new Set([1, 2, 3, 4, 5].concat(withJudge ? [6] : [])), ctx);
}
export function arenaHistoryLines(runs, board, ctx) {
    const section = (title) => joinSafe([spaces(INDENT), ctx.theme.style.bold(title)]);
    return [
        ...heading(ui({ en: "Arena history", es: "Historial de la arena" }), ctx),
        spaces(0),
        section(ui({ en: "Leaderboard (wins come from your votes)", es: "Clasificación (las victorias salen de tus votos)" })),
        ...boardLines(board, ctx, judged(runs)),
        spaces(0),
        section(ui({ en: "Runs, newest first", es: "Ejecuciones, la más reciente primero" })),
        ...runLines(runs, ctx),
        spaces(0),
        joinSafe([spaces(INDENT), ctx.theme.style.textMuted(ui({ en: "Open one: freevibe arena open <run> [lane] · vote: freevibe arena vote <run> <lane>", es: "Abre una: freevibe arena open <carrera> [carril] · vota: freevibe arena vote <carrera> <carril>" }))]),
    ];
}
