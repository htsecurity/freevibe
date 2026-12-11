/**
 * `freevibe arena history | open <run> [lane] | vote <run> <lane>` (design "Terminal"): the saved runs and
 * the leaderboard, a browser preview of one result (or its folder when it has no index.html), and the vote
 * that picks a run's winner.
 */
import { leaderboardOf, listRuns, loadRun, saveVote, startPreviewServer, type PreviewServer } from "../arena/index.js";
import type { LaneResult, RunRecord } from "../arena/types.js";
import { arenaHistoryLines } from "../app/views/arena-history.js";
import { rankLanes } from "../app/views/arena-format.js";
import { tr } from "../lib/lang.js";
import { safeLabel } from "../lib/sanitize.js";
import { createTheme, themeOptions, type Theme } from "../tui/theme.js";
import type { ArenaIo } from "./arena-io.js";
import { printColumns, viewContextFor, writeLines } from "./arena-live.js";

const EXIT_USAGE = 2;
const EXIT_FAILED = 1;

const clean = (text: string): string => safeLabel(text, Number.POSITIVE_INFINITY);

function lineTheme(io: ArenaIo): Theme {
  return createTheme(themeOptions({ env: io.env, platform: io.platform, isTTY: io.stdout.isTTY === true, mode: io.stdout.isTTY === true ? "rich" : "line" }));
}

export async function historyCommand(io: ArenaIo, json: boolean): Promise<number> {
  const runs = await listRuns();
  const board = leaderboardOf(runs);
  if (json) {
    io.stdout.write(`${JSON.stringify({ runs, leaderboard: board })}\n`);
    return 0;
  }
  writeLines(io.stdout, arenaHistoryLines(runs, board, viewContextFor(io, lineTheme(io), printColumns(io.stdout))));
  return 0;
}

async function finishedRun(io: ArenaIo, runId: string): Promise<RunRecord | undefined> {
  const run = await loadRun(runId);
  if (run === undefined) {
    io.stderr.write(`error ${clean(tr({ en: `No saved arena run ${runId}. See freevibe arena history.`, es: `No hay ninguna carrera de la arena ${runId} guardada. Mira freevibe arena history.` }))}\n`);
    return undefined;
  }
  if (run.result === undefined) {
    io.stderr.write(`error ${clean(tr({ en: `Run ${runId} has not finished (it is still running, or its process stopped before saving the results).`, es: `La carrera ${runId} no ha terminado (sigue en marcha o su proceso se paró antes de guardar los resultados).` }))}\n`);
    return undefined;
  }
  return run;
}

/** The lane `open` shows without a lane number: your vote, else the podium's first. */
export function defaultLane(run: RunRecord): LaneResult | undefined {
  const lanes = run.result?.lanes ?? [];
  return lanes.find((lane) => lane.lane === run.vote?.lane) ?? rankLanes(lanes)[0];
}

export async function openCommand(io: ArenaIo, runId: string, laneNumber: number | undefined): Promise<number> {
  const run = await finishedRun(io, runId);
  if (run === undefined) return EXIT_FAILED;
  const lane = laneNumber === undefined ? defaultLane(run) : run.result?.lanes.find((item) => item.lane === laneNumber);
  if (lane === undefined) {
    io.stderr.write(`error ${clean(tr({ en: `Run ${runId} has no lane ${laneNumber ?? ""}.`, es: `La carrera ${runId} no tiene el carril ${laneNumber ?? ""}.` }))}\n`);
    return EXIT_USAGE;
  }
  const where = tr({ en: `Lane ${lane.lane} (${lane.model}): ${lane.copyPath}`, es: `Carril ${lane.lane} (${lane.model}): ${lane.copyPath}` });
  io.stdout.write(`${clean(where)}\n`);
  if (lane.preview === undefined) {
    io.stdout.write(`${tr({ en: "No index.html to preview: open that folder to see what the model made.", es: "No hay index.html que previsualizar: abre esa carpeta para ver lo que hizo el modelo." })}\n`);
    return 0;
  }
  let server: PreviewServer;
  try {
    server = await startPreviewServer({ runId });
  } catch (error: unknown) {
    io.stderr.write(`error ${clean(tr({ en: `Could not start the preview: ${error instanceof Error ? error.message : String(error)}`, es: `No se pudo iniciar la vista previa: ${error instanceof Error ? error.message : String(error)}` }))}\n`);
    return EXIT_FAILED;
  }
  try {
    const url = server.url(runId, lane.lane, lane.preview);
    const opened = await io.openUrl(url);
    io.stdout.write(`${clean(tr({ en: `Preview (read-only, this computer only): ${url}`, es: `Vista previa (solo lectura, solo en este ordenador): ${url}` }))}\n`);
    if (!opened) io.stdout.write(`${tr({ en: "Open that address in your browser.", es: "Abre esa dirección en el navegador." })}\n`);
    io.stdout.write(`${tr({ en: "If the page looks blank, it may load files from absolute paths (/assets/…) or use localStorage, which the safe preview does not allow. Ctrl+C stops the preview.", es: "Si la página sale en blanco, puede que cargue archivos con rutas absolutas (/assets/…) o use localStorage, que la vista previa segura no permite. Ctrl+C para la vista previa." })}\n`);
    await io.waitForInterrupt();
    return 0;
  } finally {
    await server.close();
  }
}

export async function voteCommand(io: ArenaIo, runId: string, lane: number): Promise<number> {
  const saved = await saveVote(runId, lane, io.now());
  if (saved.ok) {
    const winner = saved.record.result?.lanes.find((item) => item.lane === lane);
    io.stdout.write(`${clean(tr({ en: `Saved: lane ${lane} (${winner?.model ?? "?"}) wins run ${runId}. See freevibe arena history.`, es: `Guardado: el carril ${lane} (${winner?.model ?? "?"}) gana la carrera ${runId}. Mira freevibe arena history.` }))}\n`);
    return 0;
  }
  const messages = {
    "no-run": { en: `No saved arena run ${runId}. See freevibe arena history.`, es: `No hay ninguna carrera de la arena ${runId} guardada. Mira freevibe arena history.` },
    "no-lane": { en: `Run ${runId} has no lane ${lane}.`, es: `La carrera ${runId} no tiene el carril ${lane}.` },
    running: { en: `Run ${runId} has not finished yet: vote when it is done.`, es: `La carrera ${runId} aún no ha terminado: vota cuando acabe.` },
  } as const;
  io.stderr.write(`error ${clean(tr(messages[saved.reason]))}\n`);
  return saved.reason === "no-lane" ? EXIT_USAGE : EXIT_FAILED;
}
