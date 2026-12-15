/**
 * `freevibe arena`: the same task on several models at once, each pinned to its model in its own copy,
 * with the cost of each one live on a board (design docs/superpowers/specs/2026-12-10-arena-design.md,
 * "Terminal"). This file only registers the command; the work is loaded on use, so `freevibe --help` and
 * `--version` never load the engine.
 */
import type { Localized } from "../catalog/schema.js";
import { getLang, tr } from "../lib/lang.js";
import { safeLabel } from "../lib/sanitize.js";
import type { ArenaIo } from "./arena-io.js";
import type { Command, CommandContext } from "./types.js";

export interface ArenaCommandContext extends CommandContext {
  /** Every --allow value, in order (cli.ts collects them; `flags` keeps only the last). */
  readonly allow?: readonly string[];
}

const ARENA_USAGE: Localized = {
  en: 'freevibe arena "task" [--models a,b,c] [--max-cost 1] [--judge auto] [options] · freevibe arena history | open <run> [lane] | vote <run> <lane> | judge <run> [model]',
  es: 'freevibe arena "tarea" [--models a,b,c] [--max-cost 1] [--judge auto] [opciones] · freevibe arena history | open <carrera> [carril] | vote <carrera> <carril> | judge <carrera> [modelo]',
};

/** Parses, then runs the race or the subcommand with `io` (the real terminal unless a test passes its own). */
export async function runArenaCommand(context: ArenaCommandContext, io?: ArenaIo): Promise<number> {
  const { parseArenaArgs } = await import("./arena-args.js");
  const system = io ?? (await import("./arena-io.js")).systemArenaIo();
  const { challenge, reto, ...flags } = context.flags;
  let args = context.args;
  if (challenge !== undefined || reto !== undefined) {
    const code = challenge ?? reto;
    const brief = typeof code === "string" ? (await import("../arena/challenges.js")).challengeByCode(code, getLang()) : undefined;
    if (!brief || args.length !== 0 || (challenge !== undefined && reto !== undefined)) {
      system.stderr.write(tr({ en: "Use --challenge FV-001 to FV-120 instead of a task.\n", es: "Usa --reto con un código de FV-001 a FV-120 en lugar de la tarea.\n" }));
      return 2;
    }
    args = [brief.task];
  }
  const invocation = parseArenaArgs(args, flags, context.allow ?? []);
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

export const arenaCommand: Command = {
  name: "arena",
  summary: { en: "Race several AI models on the same task and compare cost and results live", es: "Pon a varios modelos de IA con la misma tarea y compara coste y resultados en directo" },
  // A getter: read in the language of the moment the help is printed.
  get usage(): string { return tr(ARENA_USAGE); },
  run: (context) => runArenaCommand(context),
};
