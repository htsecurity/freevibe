/**
 * The words for a local model's state, shared by Ajustes › IA local and the model picker's «En tu ordenador»
 * (spec 2026-12-11 Goal 4): why an installed model cannot be picked, as the terminal says it («no sabe usar
 * herramientas», «no cabe en la memoria: 39,5 GB y tu Mac tiene 24 GB», Ollama did not describe it), or the
 * note a custom server's model carries (its tool support cannot be read). The browser runs on this computer
 * (the plane listens on the loopback only), so «tu Mac» follows its own platform.
 */
import { lang, t } from "../i18n.js";
import type { LocalRow, LocalUnusableView } from "./settings-data.js";

/** GB as the terminal's (1024³ bytes), one decimal, the language's comma, no ",0" (24 GB, 39,5 GB). */
function gb(bytes: number): string {
  return (Math.round((bytes / 1024 ** 3) * 10) / 10).toLocaleString(lang() === "es" ? "es-ES" : "en", { maximumFractionDigits: 1 });
}

function onMac(): boolean {
  return typeof navigator !== "undefined" && /Mac/u.test(navigator.userAgent);
}

export function localUnusableWords(reason: LocalUnusableView, mac: boolean = onMac()): string {
  switch (reason.kind) {
    case "no-tools": return t("localNoTools");
    case "no-info": return t("pickLocalNoInfo");
    case "too-big": return t("localTooBig", { size: gb(reason.sizeBytes), memory: gb(reason.memoryBytes), machine: t(mac ? "localMachineMac" : "localMachine") });
  }
}

/** The row's reason or note, or undefined for a usable Ollama model. */
export function localRowNote(row: Pick<LocalRow, "unusable" | "toolsUnknown">, mac: boolean = onMac()): string | undefined {
  if (row.unusable !== undefined) return localUnusableWords(row.unusable, mac);
  return row.toolsUnknown === true ? t("pickLocalToolsUnknown") : undefined;
}
