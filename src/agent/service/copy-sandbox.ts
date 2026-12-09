/**
 * Sandbox refusal and failure messages (web spec §7.3): one localized sentence per `SandboxFailure` kind,
 * used by the TUI and the web. Pure; values are freevibe's own (enums, counts, ids), never model text.
 */
import type { EngineKind, FolderRefusal, LostReason, SandboxFailure } from "../sandbox/types.js";
import { fill, formatCount, type Localized } from "./card-spec.js";

type Lang = keyof Localized;

export const SANDBOX_COPY = {
  requiresProject: { en: "Sandbox requires a project folder.", es: "El sandbox requiere una carpeta de proyecto." },
  offline: {
    en: "The sandbox stays offline: internet needs freevibe's own VM with its firewall (Colima on Apple silicon), which is not available or did not apply.",
    es: "El sandbox sigue sin internet: la red necesita la VM propia de freevibe con su cortafuegos (Colima en Apple silicon), que no está disponible o no se pudo aplicar.",
  },
  networkUnchanged: { en: "Could not switch the sandbox network; it was left as it was.", es: "No se pudo cambiar la red del sandbox; se ha dejado como estaba." },
} as const;

const FAILURE_COPY = {
  "no-engine": { en: "To isolate the work you need Colima (recommended on Mac) or Docker.", es: "Para aislar el trabajo necesitas Colima (recomendado en Mac) o Docker." },
  "engine-stopped": { en: "{engine} is installed but stopped. Start it and try again.", es: "{engine} está instalado pero parado. Ábrelo y vuelve a intentarlo." },
  "remote-engine": { en: "Your Docker points to a remote server; the sandbox only uses a local one.", es: "Tu Docker apunta a un servidor remoto; el sandbox solo usa uno local." },
  "image-missing": { en: "The sandbox image needs preparing (the first time takes a few minutes).", es: "Hay que preparar la imagen del sandbox (la primera vez tarda unos minutos)." },
  "image-mismatch": { en: "The sandbox image does not match this version; it needs preparing again.", es: "La imagen del sandbox no es la de esta versión; hay que prepararla de nuevo." },
  "unsupported-arch": { en: "Your processor ({arch}) is not supported by the sandbox.", es: "Tu procesador ({arch}) no es compatible con el sandbox." },
  probe: { en: "The sandbox failed the isolation check ({item}). It will not be used.", es: "El sandbox no ha pasado la comprobación de aislamiento ({item}). No se usará." },
  "unattended-unavailable": { en: "Unattended mode is not available here ({why}).", es: "El modo desatendido no está disponible aquí ({why})." },
  lost: { en: "The sandbox was lost ({reason}). The task stopped; nothing ran on your computer.", es: "Se ha perdido el sandbox ({reason}). La tarea se ha parado; no se ejecutó nada en tu ordenador." },
  folder: { en: "This folder cannot be copied into the sandbox ({reason}).", es: "Esta carpeta no puede copiarse al sandbox ({reason})." },
  "copy-too-large": { en: "The project is too large to copy ({files} files, {bytes}).", es: "El proyecto es demasiado grande para copiarlo ({files} archivos, {bytes})." },
  "copy-changed": { en: "A file changed while it was being copied. Try again.", es: "Un archivo cambió mientras se copiaba. Vuelve a intentarlo." },
  "disk-space": { en: "Not enough disk space ({free} free).", es: "No hay espacio suficiente en el disco ({free} libres)." },
  busy: { en: "This project's sandbox is busy with another run ({runId}).", es: "El sandbox de este proyecto está ocupado por otra ejecución ({runId})." },
  "vm-busy": { en: "An unattended run is using freevibe's VM. Wait for it to finish.", es: "Una ejecución desatendida está usando la VM de freevibe. Espera a que termine." },
} as const satisfies Record<SandboxFailure["kind"], Localized>;

const ENGINE_NAMES: Readonly<Record<EngineKind, string>> = {
  "colima-freevibe": "Colima",
  "colima-other": "Colima",
  "docker-desktop": "Docker Desktop",
  orbstack: "OrbStack",
  "rancher-desktop": "Rancher Desktop",
  "docker-engine": "Docker",
};

const UNATTENDED_WHY: Readonly<Record<"tier" | "platform" | "gate-closed", Localized>> = {
  tier: { en: "it needs freevibe's own VM", es: "necesita la VM propia de freevibe" },
  platform: { en: "not supported on this system", es: "no está disponible en este sistema" },
  "gate-closed": { en: "turned off", es: "desactivado" },
};

const LOST_REASONS: Readonly<Record<LostReason, Localized>> = {
  "docker-error": { en: "the engine reported an error", es: "el motor dio un error" },
  "inspect-mismatch": { en: "a container did not match what was started", es: "un contenedor no coincidía con lo arrancado" },
  "engine-changed": { en: "the engine changed", es: "el motor cambió" },
  "vm-changed": { en: "the VM restarted", es: "la VM se reinició" },
  "vm-stopped": { en: "the VM stopped", es: "la VM se paró" },
  timeout: { en: "the engine stopped answering", es: "el motor dejó de responder" },
};

const FOLDER_REASONS: Readonly<Record<FolderRefusal, Localized>> = {
  home: { en: "it is your home folder", es: "es tu carpeta personal" },
  "filesystem-root": { en: "it is the root of the disk", es: "es la raíz del disco" },
  "system-folder": { en: "it is a system folder", es: "es una carpeta del sistema" },
  "inside-freevibe-home": { en: "it is inside freevibe's own folder", es: "está dentro de la carpeta de freevibe" },
  "inside-work-root": { en: "it is inside freevibe's sandbox copies", es: "está dentro de las copias aisladas de freevibe" },
  "ancestor-of-freevibe": { en: "it contains freevibe's own folder", es: "contiene la carpeta de freevibe" },
};

const BYTE_UNITS: readonly (readonly [number, string])[] = [[1e9, "GB"], [1e6, "MB"], [1e3, "kB"]];

/** "512 B", "1,5 MB" (es) / "1.5 MB" (en), "3,2 GB". */
export function formatBytes(value: number): Localized {
  const safe = Math.max(0, Math.round(value));
  const unit = BYTE_UNITS.find(([size]) => safe >= size);
  if (!unit) return { en: `${formatCount(safe, "en")} B`, es: `${formatCount(safe, "es")} B` };
  const [size, name] = unit;
  const one = (lang: Lang): string =>
    `${new Intl.NumberFormat(lang === "es" ? "es-ES" : "en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(safe / size)} ${name}`;
  return { en: one("en"), es: one("es") };
}

/** The values each failure kind fills into its sentence. */
function failureValues(failure: SandboxFailure): Readonly<Record<string, string | number | Localized>> {
  switch (failure.kind) {
    case "engine-stopped": return { engine: ENGINE_NAMES[failure.engine] };
    case "unsupported-arch": return { arch: failure.arch };
    case "probe": return { item: failure.item };
    case "unattended-unavailable": return { why: UNATTENDED_WHY[failure.why] };
    case "lost": return { reason: LOST_REASONS[failure.reason] };
    case "folder": return { reason: FOLDER_REASONS[failure.reason] };
    case "copy-too-large": return { files: failure.files, bytes: formatBytes(failure.bytes) };
    case "disk-space": return { free: formatBytes(failure.freeBytes) };
    case "busy": return { runId: failure.runId };
    default: return {};
  }
}

/** One sentence per `SandboxFailure` kind (§7.3), in both languages. */
export function sandboxFailureText(failure: SandboxFailure): Localized {
  return fill(FAILURE_COPY[failure.kind], failureValues(failure));
}
