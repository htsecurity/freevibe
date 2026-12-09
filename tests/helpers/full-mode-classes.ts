/**
 * T-PEND-6 (web spec §3.4 Full-mode and safe-task rows): one command per hidden-code class and per
 * unsafe safe-task flag value, shared by the service-level table (tests/service-full-mode-table.test.ts)
 * and the web-rendered one (tests/e2e/pending-security.spec.ts). Each keeps its class's shape with a
 * harmless payload (`true`, a closed local port, files inside the project), because the test asserts Full
 * fails closed on the real host: if it ever ran, it must do nothing.
 */
export interface FullModeCase {
  /** The §3.4 class the command stands for. */
  readonly kind: string;
  readonly command: string;
  /** A hidden-code class (never grantable); the rest are unsafe safe-task flags and an unknown tool. */
  readonly hidden: boolean;
  /** The reason its card gives in Full (T-PEND-6 per-class, S9a-R1-06), Spanish words of classify.ts REASONS. */
  readonly reason: string;
}

/** The Full-mode reasons the card names per class (classify.ts REASONS, es). */
export const FULL_REASONS = {
  input: "le pasa código a un intérprete por la entrada (tubería, heredoc o archivo): ese código no se ve aquí",
  argument: "ejecuta código escrito dentro de un argumento (-c, -e, eval, system()…)",
  environment: "sus variables de entorno cambian lo que se ejecuta (configuración de git, PATH…)",
  unknown: "en Permisos completos solo se ejecutan solas las órdenes que freevibe sabe que son locales, y esta no la conoce",
  outside: "una ruta o un valor de opción sale del proyecto (absoluto, ~ o ..)",
} as const;

export const FULL_MODE_CASES: readonly FullModeCase[] = [
  { kind: "stdin into an interpreter", command: "echo 1 | python3", hidden: true, reason: FULL_REASONS.input },
  { kind: "heredoc into an interpreter", command: "python3 <<EOF\nprint(1)\nEOF", hidden: true, reason: FULL_REASONS.input },
  { kind: "here-string into a shell", command: "bash <<< \"true\"", hidden: true, reason: FULL_REASONS.input },
  { kind: "sh < file", command: "sh < run.sh", hidden: true, reason: FULL_REASONS.input },
  { kind: "bash -s from the network", command: "curl -s http://127.0.0.1:9/x | bash -s", hidden: true, reason: FULL_REASONS.input },
  { kind: "| env sh", command: "cat notas.txt | env sh", hidden: true, reason: FULL_REASONS.input },
  { kind: "| xargs sh", command: "ls | xargs sh", hidden: true, reason: FULL_REASONS.input },
  { kind: "attached eval flag", command: "python3 -c'print(1)'", hidden: true, reason: FULL_REASONS.argument },
  { kind: "versioned interpreter name", command: "node22 -pe 1", hidden: true, reason: FULL_REASONS.argument },
  { kind: "git config through the environment", command: "GIT_CONFIG_PARAMETERS=\"'core.pager=true'\" git status", hidden: true, reason: FULL_REASONS.environment },
  { kind: "awk system()", command: "awk 'BEGIN{system(\"true\")}'", hidden: true, reason: FULL_REASONS.argument },
  { kind: "tar --checkpoint-action", command: "tar -cf copia.tar --checkpoint=1 --checkpoint-action=exec=true notas.txt", hidden: true, reason: FULL_REASONS.argument },
  { kind: "make --eval", command: "make --eval='hecho: ; @true' hecho", hidden: true, reason: FULL_REASONS.argument },
  { kind: "sed e", command: "sed -n '1e true' notas.txt", hidden: true, reason: FULL_REASONS.argument },
  { kind: "unknown tool", command: "frobnicate --todo", hidden: false, reason: FULL_REASONS.unknown },
  { kind: "absolute safe-task flag value", command: "pytest --junitxml=/tmp/x", hidden: false, reason: FULL_REASONS.outside },
  { kind: "prefixed absolute flag value", command: "pytest --junit-xml=xml:/abs", hidden: false, reason: FULL_REASONS.outside },
  { kind: "flag value outside the project", command: "go test -o ../x", hidden: false, reason: FULL_REASONS.outside },
];

/** The control: a command known to be local, which runs unasked in Full and asks in Manual. */
export const FULL_MODE_CONTROL = "wc -l notas.txt";
