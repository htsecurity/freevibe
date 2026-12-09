import type { Localized } from "../../catalog/schema.js";

/**
 * Words of the session tools (web spec S6) both clients show: the undo report, compaction, `/continuar`
 * with nothing to continue, an empty output or thought list, and the refusals while another activity
 * runs. The TUI prints the same sentences (commands/index.ts).
 */
export const TOOLS_COPY = {
  undone: { en: "Restored: {r} · skipped: {s}", es: "Restaurados: {r} · omitidos: {s}" },
  noUndo: { en: "There are no file edits to undo.", es: "No hay cambios de archivos que deshacer." },
  compacted: { en: "Context estimate: ~{before} → ~{after} tokens.", es: "Contexto estimado: ~{before} → ~{after} tokens." },
  compactFailed: { en: "Could not compact the conversation.", es: "No se pudo compactar la conversación." },
  noEarlier: { en: "No earlier session in this project.", es: "No hay una sesión anterior en este proyecto." },
  noOutput: { en: "No command output yet.", es: "Aún no hay salida de comandos." },
  noThoughts: { en: "No thinking in this session yet (reasoning models only).", es: "Aún no hay pensamientos en esta sesión (solo modelos con razonamiento)." },
  busy: { en: "Wait until the current task ends, or stop it first.", es: "Espera a que termine la tarea en marcha, o detenla antes." },
  /** The terminal's sessionInOtherProcess (src/app/views/in-use.ts), RF-6 (S6-R2-03). */
  otherProcess: {
    en: "That session is open in another freevibe window (the terminal or the web panel). Close it there, or pick another one.",
    es: "Esa sesión está abierta en otra ventana de freevibe (la terminal o el panel web). Ciérrala allí o elige otra.",
  },
  undoFailed: { en: "The undo failed ({r}).", es: "No se pudo deshacer ({r})." },
  /** A «Sí» to the undo card that came while another activity ran, or after a newer turn (polish F1). */
  undoBusy: { en: "Not undone: another action is running.", es: "No se ha deshecho: hay otra acción en marcha." },
  undoStale: { en: "Not undone: that turn is no longer the newest one.", es: "No se ha deshecho: ese turno ya no es el último." },
} as const satisfies Readonly<Record<string, Localized>>;
