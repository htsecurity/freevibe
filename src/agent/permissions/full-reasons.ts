/**
 * Why Full mode asks for a command (web spec §3.4 Full-mode and safe-task rows, T-PEND-6, P54, S9a-R1-06):
 * one plain line per class, shown on the command card in both clients. classify.ts adds these lines only
 * to a Full classification (the caller asked for the Full grammar), so cards in the other modes keep
 * their words. A hidden-code class names how the code is hidden; a command that is not known to be local
 * says so, or that an option value leaves the project; a known command the closed grammar cannot read
 * says that. A command Full runs gets no line. es-ES first.
 */
import type { Localized } from "../../catalog/schema.js";

export const FULL_REASONS = {
  codeOnInput: {
    es: "le pasa código a un intérprete por la entrada (tubería, heredoc o archivo): ese código no se ve aquí",
    en: "feeds code to an interpreter on its input (pipe, heredoc or file): that code isn't shown here",
  },
  codeInArgument: { es: "ejecuta código escrito dentro de un argumento (-c, -e, eval, system()…)", en: "runs code written inside an argument (-c, -e, eval, system()…)" },
  nestedCommand: { es: "ejecuta otra orden escrita dentro de esta (sh -c, find -exec, un alias de git)", en: "runs another command written inside this one (sh -c, find -exec, a git alias)" },
  gitConfig: { es: "cambia la configuración de git en la propia orden (-c), que puede ejecutar programas", en: "changes git's configuration in the command itself (-c), which can run programs" },
  environment: { es: "sus variables de entorno cambian lo que se ejecuta (configuración de git, PATH…)", en: "its environment variables change what runs (git config, PATH…)" },
  computed: { es: "parte de la orden se calcula al ejecutarse ($…, comodines o un nombre variable)", en: "part of the command is computed when it runs ($…, wildcards or a variable name)" },
  unknown: {
    es: "en Permisos completos solo se ejecutan solas las órdenes que freevibe sabe que son locales, y esta no la conoce",
    en: "in Full permissions only commands freevibe knows are local run by themselves, and it doesn't know this one",
  },
  outside: { es: "una ruta o un valor de opción sale del proyecto (absoluto, ~ o ..)", en: "a path or option value leaves the project (absolute, ~ or ..)" },
  unreadable: { es: "en Permisos completos freevibe no puede leer con seguridad toda esta línea de órdenes", en: "in Full permissions freevibe can't safely read this whole command line" },
} as const satisfies Record<string, Localized>;

/** What a Full classification knows when it decides its reason lines. */
export interface FullFacts {
  readonly level: "auto" | "other" | "amber" | "red";
  readonly runsHiddenCommand: boolean;
  /** The hidden-code classes found (FULL_REASONS lines), in order. */
  readonly hiddenReasons: readonly Localized[];
  readonly network: boolean;
  readonly known: boolean;
  /** A word of a command not known to be local leaves the project (absolute, `~`, `..`). */
  readonly leavesProject: boolean;
  readonly invisible: boolean;
  readonly grammar: boolean;
}

/**
 * The Full reason lines for one command. None when Full runs it, or when the card already says why
 * (network and red commands carry their own reasons, invisible characters their own line).
 */
export function fullModeReasons(facts: FullFacts): readonly Localized[] {
  if (facts.level === "auto") return [];
  if (facts.runsHiddenCommand) return facts.hiddenReasons;
  if (facts.network || facts.level === "red" || facts.invisible) return [];
  if (!facts.known) return [facts.leavesProject ? FULL_REASONS.outside : FULL_REASONS.unknown];
  return facts.grammar ? [] : [FULL_REASONS.unreadable];
}
