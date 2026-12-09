/**
 * The sandbox apply review card (web spec §7.5 step 3, F5): `confirm/sandbox-apply` for both clients.
 * Cancel is the default and Esc; "Aplicar {n} archivos" applies the code and media groups (media only
 * while a hook source is unreadable, J29: then "Aplicar también {n} archivos de código" adds the code); "Aplicar
 * también {k} señalados" (danger, offered only when k > 0) adds the flagged group. Blocked and deleted
 * entries are never applicable. J0: no header or option claims a file is safe or reviewed; the code
 * header says its files can run, and the line under it says when (applyRunLines). The entries themselves (paths and risky lines are untrusted) travel in
 * the prompt's detail; the card holds only freevibe's words and counts. Pure.
 */
import { BLOCK_LABELS, FLAG_LABELS } from "../sandbox/review/flags.js";
import { isApplicable, NO_PROJECT_RUNS, type ApplyGroup, type ApplyReviewEntry, type ProjectRuns } from "../sandbox/review/apply-review.js";
import { revealInvisible } from "../../lib/sanitize.js";
import { fill, type CardOption, type CardSpec, type Localized } from "./card-spec.js";
import { COMMON_COPY } from "./copy.js";

export const SANDBOX_APPLY_COPY = {
  title: { en: "Apply the sandbox changes to your project?", es: "¿Aplicar los cambios del sandbox a tu proyecto?" },
  blocked: { en: "Blocked ({n}): never applied", es: "Bloqueados ({n}): no se aplican nunca" },
  flagged: { en: "Flagged ({n}): left out unless you add them; review them first", es: "Señalados ({n}): no se aplican salvo que los añadas; revísalos antes" },
  code: { en: "Code and other files ({n}): they can run on your computer", es: "Código y otros archivos ({n}): pueden ejecutarse en tu ordenador" },
  media: { en: "Images, fonts and audio/video ({n}): they don't run unless a script of yours runs them", es: "Imágenes, fuentes y audio/vídeo ({n}): no se ejecutan salvo que un script tuyo los ejecute" },
  deleted: { en: "Deleted in the copy ({n}): listed, never applied", es: "Borrados en la copia ({n}): se listan, no se aplican" },
  applyNormal: { en: "Apply {n} files", es: "Aplicar {n} archivos" },
  applyNormalOne: { en: "Apply 1 file", es: "Aplicar 1 archivo" },
  applyFlagged: { en: "Also apply {k} flagged files", es: "Aplicar también {k} señalados" },
  applyFlaggedOne: { en: "Also apply 1 flagged file", es: "Aplicar también 1 señalado" },
  applyCode: { en: "Also apply {n} code files", es: "Aplicar también {n} archivos de código" },
  applyCodeOne: { en: "Also apply 1 code file", es: "Aplicar también 1 archivo de código" },
  applyFlaggedHeld: { en: "Also apply {k} flagged files and the code", es: "Aplicar también {k} señalados y el código" },
  applyFlaggedHeldOne: { en: "Also apply 1 flagged file and the code", es: "Aplicar también 1 señalado y el código" },
  moreNormal: { en: "…and {n} more files", es: "…y {n} archivos más" },
  unreadableSources: { en: "freevibe couldn't read {sources}, so it doesn't know what your project runs on its own.", es: "freevibe no pudo leer {sources}: no sabe qué ejecuta tu proyecto por su cuenta." },
  sourcesMore: { en: "{list} and {n} more", es: "{list} y {n} más" },
  runsOnItsOwn: { en: "Your project runs code on its own {m}: it can run these files without you asking.", es: "Tu proyecto ejecuta código por su cuenta {m}: puede ejecutar estos archivos sin que se lo pidas." },
  runsGit: { en: "when you use git ({source})", es: "al usar git ({source})" },
  runsInstall: { en: "when you install dependencies ({script})", es: "al instalar dependencias ({script})" },
  runsBoth: { en: "{git} and {install}", es: "{git} y {install}" },
  runsDefault: { en: "They run when you start, test or build the project, or when git, your editor or another AI tool uses them.", es: "Se ejecutan cuando arrancas, pruebas o compilas el proyecto, o cuando los usan git, tu editor u otra IA." },
  reviewBeforeCommit: { en: "Review what you applied before your next commit or install: your project can run it then.", es: "Revisa lo aplicado antes de tu próximo commit o instalación: tu proyecto puede ejecutarlo entonces." },
  tagBlocked: { en: "blocked", es: "bloqueado" },
  tagFlagged: { en: "flagged", es: "señalado" },
  tagCode: { en: "can run", es: "puede ejecutarse" },
  tagMedia: { en: "media", es: "multimedia" },
  tagDeleted: { en: "deleted", es: "borrado" },
  applied: { en: "Applied: {a} · skipped: {s}", es: "Aplicados: {a} · omitidos: {s}" },
  unticked: { en: "{n} not ticked: not applied", es: "{n} sin marcar: no se aplican" },
  untickedOne: { en: "1 not ticked: not applied", es: "1 sin marcar: no se aplica" },
  skipLine: { en: "{p}: {r}", es: "{p}: {r}" },
  changedAfter: { en: "changed after you reviewed it", es: "cambió después de revisarlo" },
  deletedSkip: { en: "deleted in the copy: not applied", es: "borrado en la copia: no se aplica" },
  denied: { en: "protected file: freevibe doesn't write it", es: "archivo protegido: freevibe no lo escribe" },
  unreadable: { en: "could not be read from the copy", es: "no se pudo leer de la copia" },
  invalidPath: { en: "not a valid path in the project", es: "no es una ruta válida en el proyecto" },
  busy: { en: "Not applied: something is running now. Try again when it ends.", es: "No se ha aplicado: hay algo en marcha. Vuelve a intentarlo cuando termine." },
  gone: { en: "Not applied: the sandbox closed after the review.", es: "No se ha aplicado: el sandbox se cerró después de la revisión." },
  empty: { en: "No changes to apply.", es: "No hay cambios que aplicar." },
  noFile: { en: "Nothing selected to apply.", es: "No hay nada seleccionado para aplicar." },
} as const;

/** The answer values of the card. */
export const APPLY_VALUES = { cancel: "cancel", normal: "apply-normal", code: "apply-code", flagged: "apply-flagged" } as const;

/**
 * J29: while a hook source is unreadable or unmodelled, freevibe can't tell which code files the project runs
 * on its own, so code is held out of the main option: "Aplicar n archivos" writes media only and code needs
 * its own option ("Aplicar también n archivos de código"); the web starts its boxes unticked.
 */
export const codeHeld = (runs: ProjectRuns): boolean => runs.unreadable.length > 0;

/** The groups an answer value writes (before a selection narrows them). */
export function offeredGroups(value: string, held: boolean): readonly ApplyGroup[] {
  if (value === APPLY_VALUES.flagged) return ["code", "media", "flagged"];
  if (value === APPLY_VALUES.code) return held ? ["code", "media"] : [];
  if (value === APPLY_VALUES.normal) return held ? ["media"] : ["code", "media"];
  return [];
}

export type ApplyCounts = Readonly<Record<ApplyGroup, number>>;

export function applyCounts(entries: readonly ApplyReviewEntry[]): ApplyCounts {
  const count = (group: ApplyGroup): number => entries.filter((entry) => entry.group === group).length;
  const applicable = (group: ApplyGroup): number => entries.filter((entry) => entry.group === group && isApplicable(entry)).length;
  return { blocked: count("blocked"), flagged: applicable("flagged"), code: applicable("code"), media: applicable("media"), deleted: count("deleted") };
}

/** The panel's tag for an entry's group (J0 §4.7). */
export const GROUP_TAGS: Readonly<Record<ApplyGroup, Localized>> = {
  blocked: SANDBOX_APPLY_COPY.tagBlocked,
  flagged: SANDBOX_APPLY_COPY.tagFlagged,
  code: SANDBOX_APPLY_COPY.tagCode,
  media: SANDBOX_APPLY_COPY.tagMedia,
  deleted: SANDBOX_APPLY_COPY.tagDeleted,
};

/** Sources named in the unreadable line before "y {n} más". */
const NAMED_SOURCES = 2;

/** How a project path is shown in the run lines: revealed, and for the wire redacted as sent (J28). */
export type RevealPath = (text: string) => string;

function sourceList(sources: readonly string[], reveal: RevealPath): Localized {
  const named = sources.slice(0, NAMED_SOURCES).map((source) => reveal(source)).join(", ");
  const more = sources.length - NAMED_SOURCES;
  return more > 0 ? fill(SANDBOX_APPLY_COPY.sourcesMore, { list: named, n: more }) : { es: named, en: named };
}

/**
 * The line or two under the code header (J0 §4.2): the unreadable sources, if any, then either the
 * mechanism found (git, install, or both) or the default line. Wording only. Paths are the project's text:
 * every invisible or control character in them is spelled out (revealInvisible) before they join the card;
 * the service passes the wire's reveal (revealForWire), so a key an invisible character splits leaves redacted.
 */
export function applyRunLines(runs: ProjectRuns, reveal: RevealPath = revealInvisible): readonly Localized[] {
  const unreadable = runs.unreadable.length > 0 ? [fill(SANDBOX_APPLY_COPY.unreadableSources, { sources: sourceList(runs.unreadable, reveal) })] : [];
  const git = runs.git !== undefined ? fill(SANDBOX_APPLY_COPY.runsGit, { source: reveal(runs.git) }) : undefined;
  const install = runs.install !== undefined ? fill(SANDBOX_APPLY_COPY.runsInstall, { script: reveal(runs.install) }) : undefined;
  const mechanism = git !== undefined && install !== undefined ? fill(SANDBOX_APPLY_COPY.runsBoth, { git, install }) : git ?? install;
  const second = mechanism !== undefined ? fill(SANDBOX_APPLY_COPY.runsOnItsOwn, { m: mechanism }) : SANDBOX_APPLY_COPY.runsDefault;
  return [...unreadable, second];
}

/** A mechanism or an unreadable source was found: the after-apply line applies (J0 §4.6). */
export const runsOnItsOwn = (runs: ProjectRuns): boolean => runs.unreadable.length > 0 || runs.git !== undefined || runs.install !== undefined;

/** "Aplicar 1 archivo" / "Aplicar {n} archivos". */
export const applyNormalLabel = (n: number): Localized => (n === 1 ? SANDBOX_APPLY_COPY.applyNormalOne : fill(SANDBOX_APPLY_COPY.applyNormal, { n }));
/** "Aplicar también 1 señalado" / "Aplicar también {k} señalados". */
export const applyFlaggedLabel = (k: number): Localized => (k === 1 ? SANDBOX_APPLY_COPY.applyFlaggedOne : fill(SANDBOX_APPLY_COPY.applyFlagged, { k }));
/** J29: "Aplicar también 1 archivo de código" / "Aplicar también {n} archivos de código". */
const applyCodeLabel = (n: number): Localized => (n === 1 ? SANDBOX_APPLY_COPY.applyCodeOne : fill(SANDBOX_APPLY_COPY.applyCode, { n }));
/** J29: the flagged option names the held code it writes too. */
const applyFlaggedHeldLabel = (k: number): Localized => (k === 1 ? SANDBOX_APPLY_COPY.applyFlaggedHeldOne : fill(SANDBOX_APPLY_COPY.applyFlaggedHeld, { k }));

/** `confirm/sandbox-apply` (§7.5 step 3); J29 holds code out of the main option while a source is unreadable. */
export function sandboxApplyReviewCard(counts: ApplyCounts, runs: ProjectRuns = NO_PROJECT_RUNS, reveal: RevealPath = revealInvisible): CardSpec {
  const held = codeHeld(runs);
  const main = held ? counts.media : counts.code + counts.media;
  const options: CardOption[] = [
    { value: APPLY_VALUES.cancel, label: COMMON_COPY.cancel },
    ...(main > 0 ? [{ value: APPLY_VALUES.normal, label: applyNormalLabel(main) }] : []),
    ...(held && counts.code > 0 ? [{ value: APPLY_VALUES.code, label: applyCodeLabel(counts.code), tone: "danger" as const }] : []),
    ...(counts.flagged > 0 ? [{ value: APPLY_VALUES.flagged, label: held && counts.code > 0 ? applyFlaggedHeldLabel(counts.flagged) : applyFlaggedLabel(counts.flagged), tone: "danger" as const }] : []),
  ];
  const body: Localized[] = [
    ...(counts.blocked > 0 ? [fill(SANDBOX_APPLY_COPY.blocked, { n: counts.blocked })] : []),
    ...(counts.flagged > 0 ? [fill(SANDBOX_APPLY_COPY.flagged, { n: counts.flagged })] : []),
    ...(counts.code > 0 ? [fill(SANDBOX_APPLY_COPY.code, { n: counts.code }), ...applyRunLines(runs, reveal)] : []),
    ...(counts.media > 0 ? [fill(SANDBOX_APPLY_COPY.media, { n: counts.media })] : []),
    ...(counts.deleted > 0 ? [fill(SANDBOX_APPLY_COPY.deleted, { n: counts.deleted })] : []),
  ];
  // Careful whenever anything that can run is listed; normal only for a media-only set (J0 §4.4).
  const tone: CardSpec["tone"] = counts.flagged > 0 || counts.blocked > 0 || counts.code > 0 ? "careful" : "normal";
  return { title: SANDBOX_APPLY_COPY.title, body, tone, options, defaultValue: APPLY_VALUES.cancel, cancelValue: APPLY_VALUES.cancel, keyGuardMs: 0 };
}

/** Why an entry is blocked or flagged, in both languages (the classifier's own labels). */
export function entryReasons(entry: ApplyReviewEntry): readonly Localized[] {
  const block = entry.block !== undefined ? [fill(BLOCK_LABELS[entry.block], { other: entry.collidesWith ?? "" })] : [];
  return [...block, ...entry.flags.map((flag) => FLAG_LABELS[flag])];
}
