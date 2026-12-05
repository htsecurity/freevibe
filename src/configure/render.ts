import { tr } from "../lib/lang.js";
import { c, out } from "../lib/term.js";
import { isUnchanged, type FileOutcome } from "./apply.js";
import { exportLine } from "./env.js";
import type { EnvExport, Plan, PlannedFile } from "./types.js";

const MAX_PREVIEW_LINES = 60;

/** Hides most of the token in previews (the written file has the full value). */
export function maskToken(text: string, token: string): string {
  return token.length > 0 ? text.split(token).join(`${token.slice(0, 12)}…`) : text;
}

/** Lines removed and added between two texts, after trimming the common head and tail. */
export function changedLines(before: string, after: string): { removed: string[]; added: string[] } {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  return { removed: a.slice(head, a.length - tail), added: b.slice(head, b.length - tail) };
}

function printLines(lines: readonly string[], prefix: string, paint: (text: string) => string): void {
  const shown = lines.slice(0, MAX_PREVIEW_LINES);
  for (const line of shown) out.line(`    ${paint(`${prefix}${line}`)}`);
  if (lines.length > shown.length) {
    out.line(`    ${c.gray(tr({ en: `… ${lines.length - shown.length} more lines`, es: `… ${lines.length - shown.length} líneas más` }))}`);
  }
}

function printFile(file: PlannedFile, token: string): void {
  if (isUnchanged(file)) {
    out.ok(tr({ en: `${file.path}: already configured`, es: `${file.path}: ya está configurado` }));
    return;
  }
  if (file.before === undefined) {
    out.info(tr({ en: `New file ${file.path}:`, es: `Archivo nuevo ${file.path}:` }));
    printLines(maskToken(file.after, token).trimEnd().split("\n"), "  ", c.green);
    return;
  }
  out.info(tr({ en: `Changes to ${file.path}:`, es: `Cambios en ${file.path}:` }));
  const diff = changedLines(maskToken(file.before, token), maskToken(file.after, token));
  printLines(diff.removed, "- ", c.red);
  printLines(diff.added, "+ ", c.green);
}

export function printEnv(env: readonly EnvExport[]): void {
  if (env.length === 0) return;
  out.line();
  out.info(tr({ en: "Set this in your shell (or your shell profile) before starting the tool:", es: "Pon esto en tu terminal (o en el perfil de tu shell) antes de abrir la herramienta:" }));
  out.line(`    ${c.gray("bash/zsh:")}`);
  for (const item of env) out.line(`      ${exportLine("posix", item)}`);
  out.line(`    ${c.gray("PowerShell:")}`);
  for (const item of env) out.line(`      ${exportLine("powershell", item)}`);
}

/** "crush   (ctrl+l switches model)": the command plus its translated tip. */
export function runLine(plan: Plan): string | undefined {
  if (!plan.run) return undefined;
  return plan.runHint ? `${plan.run}   (${tr(plan.runHint)})` : plan.run;
}

export function printNotes(plan: Plan): void {
  for (const note of plan.notes) out.hint(`• ${tr(note)}`);
}

/** What will happen, before asking. */
export function printPlan(plan: Plan, token: string): void {
  for (const file of plan.files) printFile(file, token);
}

/**
 * The text to paste by hand. Print-only plans show the full token (pasting is the only way). When freevibe could
 * write the file itself (--print, or no --yes), the token is shortened: `--yes` writes the real one.
 */
export function printSnippet(plan: Plan, token: string): void {
  if (!plan.snippet) return;
  const { path, text } = plan.snippet;
  const masked = plan.status === "writes" && token.length > 0 && text.includes(token);
  out.line();
  if (masked) {
    out.info(
      path
        ? tr({ en: `For reference, freevibe's part of ${path} (token shortened; --yes writes the full one):`, es: `Como referencia, la parte de freevibe en ${path} (token abreviado; --yes escribe el completo):` })
        : tr({ en: "For reference (token shortened; --yes writes the full one):", es: "Como referencia (token abreviado; --yes escribe el completo):" }),
    );
  } else {
    out.info(path ? tr({ en: `Paste this into ${path}:`, es: `Pega esto en ${path}:` }) : tr({ en: "Use this:", es: "Usa esto:" }));
  }
  const shown = masked ? maskToken(text, token) : text;
  for (const line of shown.trimEnd().split("\n")) out.line(`    ${line}`);
}

const octal = (mode: number): string => mode.toString(8).padStart(3, "0");

function printLinkHint(writtenTo: string): void {
  out.hint(tr({ en: `It is a link: the change went into ${writtenTo} and the link was kept.`, es: `Es un enlace: el cambio se ha escrito en ${writtenTo} y el enlace se mantiene.` }));
}

export function printOutcomes(outcomes: readonly FileOutcome[]): void {
  for (const outcome of outcomes) {
    if (outcome.result === "unchanged") out.ok(tr({ en: `${outcome.path}: already configured, nothing to do`, es: `${outcome.path}: ya estaba configurado, no hay nada que hacer` }));
    else if (outcome.result === "created") {
      out.ok(tr({ en: `Created ${outcome.path}`, es: `Creado ${outcome.path}` }));
      if (outcome.writtenTo) printLinkHint(outcome.writtenTo);
    } else {
      out.ok(tr({ en: `Updated ${outcome.path}`, es: `Actualizado ${outcome.path}` }));
      if (outcome.writtenTo) printLinkHint(outcome.writtenTo);
      if (outcome.tightenedFrom !== undefined) {
        const from = octal(outcome.tightenedFrom);
        const to = octal(outcome.mode);
        out.hint(tr({ en: `It holds your token and other users could read it (${from}): its permissions are now ${to}.`, es: `Guarda tu token y otros usuarios podían leerlo (${from}): ahora sus permisos son ${to}.` }));
      }
      if (outcome.backup) out.hint(tr({ en: `Backup: ${outcome.backup}`, es: `Copia de seguridad: ${outcome.backup}` }));
    }
  }
}
