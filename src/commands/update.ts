import { randomBytes } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CATALOG_FILES, loadCatalog, loadCatalogFrom } from "../catalog/load.js";
import type { FetchLike } from "../gateway/upstream.js";
import { ensureDir, exists } from "../lib/fsx.js";
import { tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { c, out } from "../lib/term.js";
import type { Command } from "./types.js";

/** Fixed source of catalog updates. Never taken from user input, flags or environment. */
export const CATALOG_BASE_URL = "https://raw.githubusercontent.com/htsecurity/freevibe/main/catalog/";
export const MAX_CATALOG_FILE_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;

export class UpdateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdateError";
  }
}

export interface UpdateOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface UpdateResult {
  previous: string | undefined;
  next: string;
  /** verifiedAt of the catalog freevibe will actually use (the bundled one wins if newer). */
  active: string | undefined;
}

/** Reads a response body, giving up as soon as it passes `maxBytes` (whatever Content-Length says). */
async function readCapped(response: Response, maxBytes: number, file: string): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      const megabytes = Math.round(maxBytes / 1024 / 1024);
      throw new UpdateError(tr({ en: `${file} is larger than ${megabytes} MB`, es: `${file} ocupa más de ${megabytes} MB` }));
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

async function downloadFile(file: string, dir: string, options: UpdateOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  let response: Response;
  try {
    response = await fetchImpl(`${CATALOG_BASE_URL}${file}`, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error: unknown) {
    const seconds = Math.round(timeoutMs / 1000);
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const reason = timedOut ? tr({ en: `no answer within ${seconds}s`, es: `sin respuesta en ${seconds} s` }) : error instanceof Error ? error.message : String(error);
    throw new UpdateError(tr({ en: `could not download ${file}: ${reason}`, es: `no se ha podido descargar ${file}: ${reason}` }));
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpdateError(tr({ en: `could not download ${file}: HTTP ${response.status}`, es: `no se ha podido descargar ${file}: HTTP ${response.status}` }));
  }
  const text = await readCapped(response, MAX_CATALOG_FILE_BYTES, file);
  await writeFile(join(dir, file), text, { encoding: "utf8", mode: 0o644 });
}

/** Swaps `staging` into `target`, keeping the old folder until the new one is in place. */
async function replaceDir(staging: string, target: string): Promise<void> {
  const backup = `${target}.old-${randomBytes(6).toString("hex")}`;
  const hadOld = await exists(target);
  if (hadOld) await rename(target, backup);
  try {
    await rename(staging, target);
  } catch (error: unknown) {
    if (hadOld) await rename(backup, target);
    throw error;
  }
  if (hadOld) await rm(backup, { recursive: true, force: true });
}

async function activeVerifiedAt(): Promise<string | undefined> {
  return loadCatalog()
    .then((catalog) => catalog.verifiedAt)
    .catch(() => undefined);
}

/**
 * Downloads the catalog JSON files into a private staging folder, validates them, and only
 * then replaces ~/.freevibe/catalog. Nothing downloaded is ever executed.
 */
export async function updateCatalog(options: UpdateOptions = {}): Promise<UpdateResult> {
  const paths = freevibePaths();
  await ensureDir(paths.home, 0o700);
  const previous = await activeVerifiedAt();
  const staging = await mkdtemp(join(paths.home, ".catalog-download-"));
  try {
    for (const file of CATALOG_FILES) await downloadFile(file, staging, options);
    const downloaded = await loadCatalogFrom(staging).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message.slice(0, 300) : String(error);
      throw new UpdateError(tr({ en: `the downloaded catalog is not valid: ${reason}`, es: `el catálogo descargado no es válido: ${reason}` }));
    });
    await replaceDir(staging, paths.catalogOverride);
    return { previous, next: downloaded.verifiedAt, active: await activeVerifiedAt() };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export const updateCommand: Command = {
  name: "update",
  summary: { en: "Download the latest free-tier catalog", es: "Descarga el catálogo de planes gratis más reciente" },
  usage: "freevibe update",
  run: async () => {
    out.info(tr({ en: "Downloading the latest catalog…", es: "Descargando el catálogo más reciente…" }));
    try {
      const result = await updateCatalog();
      const before = result.previous ?? tr({ en: "none", es: "ninguno" });
      out.ok(tr({ en: `Catalog updated: ${before} → ${c.bold(result.next)}`, es: `Catálogo actualizado: ${before} → ${c.bold(result.next)}` }));
      if (result.active && result.active !== result.next) {
        out.hint(tr({ en: `The catalog that came with freevibe is newer (${result.active}), so it stays in use.`, es: `El catálogo que trae freevibe es más reciente (${result.active}), así que se sigue usando ese.` }));
      }
      return 0;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      out.fail(tr({ en: `Update failed: ${reason}`, es: `No se ha podido actualizar: ${reason}` }));
      out.hint(tr({ en: "Your current catalog was not changed.", es: "Tu catálogo actual no ha cambiado." }));
      return 1;
    }
  },
};
