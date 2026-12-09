/**
 * Folder cards (first run, home folder, protected folder, chat only) and the yes/cancel confirms the TUI
 * shows today (undo, sandbox apply and reset, provider test, plan apply, local setup, key removal, the
 * background gateway). Static templates; see copy.ts. Pure.
 */

/** Why a folder cannot hold the agent (views/first-run.ts re-exports it). */
export type RefusedFolder = "filesystem-root" | "system-folder" | "inside-freevibe-home" | "inside-work-root" | "protected-root";

export const FOLDER_COPY = {
  trustTitle: { en: "Open project workspace", es: "Abrir proyecto" },
  trustIntro: { en: "freevibe will read files here and ask before editing or running commands.", es: "freevibe leerá archivos aquí y te pedirá permiso antes de editar o ejecutar comandos." },
  keylessShared: { en: "{n} req/h shared", es: "{n} pet./h compartidas" },
  keylessHourly: { en: "{n} req/h", es: "{n} pet./h" },
  keylessFreeTier: { en: "free tier", es: "plan gratis" },
  keylessReady: { en: "Ready out of the box with {p} ({l}). Add any API anytime with /apis.", es: "Listo para empezar gratis con {p} ({l}). Conecta cualquier API en /apis." },
  keylessMayTrain: { en: "Free {p} may log prompts. Use /local or your own API key for private code.", es: "{p} gratis puede guardar prompts. Usa /local o tu propia API para código privado." },
  noProvider: { en: "Connect a free or paid API with /apis, or use Ollama with /local.", es: "Conecta cualquier API gratis o de pago con /apis, o usa Ollama con /local." },
  localDetected: { en: "Local model detected: {m} (type /local for 100% offline).", es: "Modelo local detectado: {m} (usa /local para trabajar 100% offline)." },
  trustYes: { en: "Yes, trust this folder and start", es: "Sí, confiar en esta carpeta y empezar" },
  trustHint: { en: "Enter to confirm · Esc to quit", es: "Enter para confirmar · Esc para salir" },
  chatOnlyNote: { en: "Files and commands are disabled here. Sending a message may share it with a cloud provider.", es: "Aquí no se permiten archivos ni comandos. Si envías un mensaje, puede llegar a un proveedor en la nube." },
  chatOnlyContinue: { en: "Continue with chat only", es: "Continuar en modo solo chat" },
  homeTitle: { en: "You are in your home folder", es: "Estás en tu carpeta personal" },
  homeBody: { en: "The agent could read and change anything here.", es: "El agente podría leer y cambiar cualquier cosa de aquí." },
  homeCreate: { en: "Create a project folder and work there", es: "Crear una carpeta de proyecto y trabajar allí" },
  homeCreateDetail: { en: "asks for a name and creates ~/proyectos/<name>", es: "pide un nombre y crea ~/proyectos/<nombre>" },
  homeStay: { en: "Stay here anyway", es: "Seguir aquí de todos modos" },
  refusedTitle: { en: "This folder is protected", es: "Esta carpeta está protegida" },
  refusedCreate: { en: "Create a project folder", es: "Crea una carpeta para el proyecto" },
  refusedChatOnly: { en: "The agent won't work here (chat only). Create a project folder and open freevibe there.", es: "El agente no trabaja aquí (solo chat). Crea una carpeta de proyecto y abre freevibe allí." },
  folderName: { en: "Project folder name:", es: "Nombre de la carpeta del proyecto:" },
} as const;

/** One sentence per refused folder kind. */
export const REFUSED_FOLDER_COPY: Readonly<Record<RefusedFolder, { readonly en: string; readonly es: string }>> = {
  "filesystem-root": { en: "This is the root of the disk.", es: "Esta es la raíz del disco." },
  "system-folder": { en: "This is a system folder.", es: "Esta es una carpeta del sistema." },
  "inside-freevibe-home": { en: "This is inside freevibe's own folder (~/.freevibe).", es: "Esto está dentro de la carpeta de freevibe (~/.freevibe)." },
  "inside-work-root": { en: "This is inside freevibe's sandbox copies (~/.freevibe-work).", es: "Esto está dentro de las copias aisladas de freevibe (~/.freevibe-work)." },
  "protected-root": { en: "This folder holds secrets (.git, .ssh, .aws…) and is always denied.", es: "Esta carpeta guarda secretos (.git, .ssh, .aws…) y siempre está denegada." },
};

/** Titles and bodies of the yes/cancel confirms (Cancel preselected). */
export const CONFIRM_COPY = {
  undoTitle: { en: "Undo the last turn’s file edits?", es: "¿Deshacer los cambios de archivo del último turno?" },
  undoBody: { en: "This only restores changes made by agent file tools.", es: "Esto solo restaura los cambios de las herramientas de archivo." },
  undoOverwriteTitle: { en: "Overwrite files that changed again after the turn?", es: "¿Sobrescribir los archivos que cambiaron después del turno?" },
  sandboxApplyTitle: { en: "Apply {n} changed file(s) from sandbox to your project?", es: "¿Aplicar {n} archivo(s) modificados del sandbox a tu proyecto?" },
  sandboxResetTitle: { en: "Reset the sandbox copy? {n} unapplied files will be lost.", es: "¿Reiniciar la copia del sandbox? Se perderán {n} archivos sin aplicar." },
  sandboxResetTitleOne: { en: "Reset the sandbox copy? 1 unapplied file will be lost.", es: "¿Reiniciar la copia del sandbox? Se perderá 1 archivo sin aplicar." },
  sandboxResetDeleted: { en: "Deleted in the copy ({n}): a deletion is never applied, it is lost either way.", es: "Borrados en la copia ({n}): un borrado no se aplica nunca, se pierde igualmente." },
  sandboxResetMore: { en: "  +{n} more", es: "  +{n} más" },
  // Both clients read it (S9a-R2-07): the web's menu action and the terminal's command.
  sandboxResetBody: {
    en: "Apply them first to keep them: “Review and apply” on the web, /sandbox apply in the terminal.",
    es: "Aplícalos antes para conservarlos: «Revisar y aplicar» en la web, /sandbox aplicar en la terminal.",
  },
  providersTestTitle: { en: "Run the test? It spends one request per provider.", es: "¿Hacer la prueba? Gasta una petición por proveedor." },
  planApplyTitle: { en: "Apply this plan (roles + effort)?", es: "¿Aplicar este plan (roles + esfuerzo)?" },
  planApplyBudgetTitle: { en: "Apply this plan (roles + effort + budget)?", es: "¿Aplicar este plan (roles + esfuerzo + presupuesto)?" },
  localSetupTitle: { en: "Set up a local model?", es: "¿Configurar un modelo local?" },
  planApplyPaidCoder: { en: "The coder becomes {m}, a paid model: it spends paid credit.", es: "El programador pasa a ser {m}, un modelo de pago: gasta saldo de pago." },
  keyRemoveTitle: { en: "Remove the stored key for {p}?", es: "¿Quitar la clave guardada de {p}?" },
  tokenRotateTitle: { en: "Change the gateway key?", es: "¿Cambiar la clave del gateway?" },
  tokenRotateBody: {
    en: 'Tools you already configured stop working until you press "Configure" again.',
    es: "Las herramientas que ya configuraste dejarán de funcionar hasta que pulses «Configurar» otra vez.",
  },
  gatewayStartTitle: { en: "This tool uses the background gateway. Start it now?", es: "Esta herramienta usa el gateway de fondo. ¿Arrancarlo ahora?" },
  pickerHint: { en: "↑↓ Enter · Esc cancel", es: "↑↓ Enter · Esc cancelar" },
} as const;
