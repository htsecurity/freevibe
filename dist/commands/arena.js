import { tr } from "../lib/lang.js";
import { safeLabel } from "../lib/sanitize.js";
const ARENA_USAGE = {
    en: 'freevibe arena "task" [--models a,b,c] [--max-cost 1] [--judge auto] [options] · freevibe arena history | open <run> [lane] | vote <run> <lane> | judge <run> [model]',
    es: 'freevibe arena "tarea" [--models a,b,c] [--max-cost 1] [--judge auto] [opciones] · freevibe arena history | open <carrera> [carril] | vote <carrera> <carril> | judge <carrera> [modelo]',
};
/** Parses, then runs the race or the subcommand with `io` (the real terminal unless a test passes its own). */
export async function runArenaCommand(context, io) {
    const { parseArenaArgs } = await import("./arena-args.js");
    const invocation = parseArenaArgs(context.args, context.flags, context.allow ?? []);
    const system = io ?? (await import("./arena-io.js")).systemArenaIo();
    switch (invocation.kind) {
        case "error":
            system.stderr.write(`error ${safeLabel(tr(invocation.message), Number.POSITIVE_INFINITY)}\n`);
            return 2;
        case "race":
            return (await import("./arena-run.js")).runRace(invocation.options, system);
        case "history":
            return (await import("./arena-history.js")).historyCommand(system, invocation.json);
        case "open":
            return (await import("./arena-history.js")).openCommand(system, invocation.runId, invocation.lane);
        case "vote":
            return (await import("./arena-history.js")).voteCommand(system, invocation.runId, invocation.lane);
        case "judge":
            return (await import("./arena-judge.js")).judgeCommand(system, invocation.options);
    }
}
export const arenaCommand = {
    name: "arena",
    summary: { en: "Race several AI models on the same task and compare cost and results live", es: "Pon a varios modelos de IA con la misma tarea y compara coste y resultados en directo" },
    // A getter: read in the language of the moment the help is printed.
    get usage() { return tr(ARENA_USAGE); },
    run: (context) => runArenaCommand(context),
};
