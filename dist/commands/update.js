import { randomBytes } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CATALOG_FILES, loadCatalog, loadCatalogFrom } from "../catalog/load.js";
import { ensureDir, exists } from "../lib/fsx.js";
import { tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { c, out } from "../lib/term.js";
import { INSTALLER_COMMAND, updateCommandFor } from "../lib/command-install.js";
import { latestVersion, updateNotice } from "../lib/version-check.js";
import { VERSION } from "../version.js";
/** Fixed source of catalog updates. Never taken from user input, flags or environment. */
export const CATALOG_BASE_URL = "https://raw.githubusercontent.com/htsecurity/freevibe/main/catalog/";
export const MAX_CATALOG_FILE_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;
export class UpdateError extends Error {
    constructor(message) {
        super(message);
        this.name = "UpdateError";
    }
}
/** Reads a response body, giving up as soon as it passes `maxBytes` (whatever Content-Length says). */
async function readCapped(response, maxBytes, file) {
    if (!response.body)
        return "";
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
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
async function downloadFile(file, dir, options) {
    const fetchImpl = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
    let response;
    try {
        response = await fetchImpl(`${CATALOG_BASE_URL}${file}`, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    }
    catch (error) {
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
async function replaceDir(staging, target) {
    const backup = `${target}.old-${randomBytes(6).toString("hex")}`;
    const hadOld = await exists(target);
    if (hadOld)
        await rename(target, backup);
    try {
        await rename(staging, target);
    }
    catch (error) {
        if (hadOld)
            await rename(backup, target);
        throw error;
    }
    if (hadOld)
        await rm(backup, { recursive: true, force: true });
}
async function activeVerifiedAt() {
    return loadCatalog()
        .then((catalog) => catalog.verifiedAt)
        .catch(() => undefined);
}
/**
 * Downloads the catalog JSON files into a private staging folder, validates them, and only
 * then replaces ~/.freevibe/catalog. Nothing downloaded is ever executed.
 */
export async function updateCatalog(options = {}) {
    const paths = freevibePaths();
    await ensureDir(paths.home, 0o700);
    const previous = await activeVerifiedAt();
    const staging = await mkdtemp(join(paths.home, ".catalog-download-"));
    try {
        for (const file of CATALOG_FILES)
            await downloadFile(file, staging, options);
        const downloaded = await loadCatalogFrom(staging).catch((error) => {
            const reason = error instanceof Error ? error.message.slice(0, 300) : String(error);
            throw new UpdateError(tr({ en: `the downloaded catalog is not valid: ${reason}`, es: `el catálogo descargado no es válido: ${reason}` }));
        });
        await replaceDir(staging, paths.catalogOverride);
        return { previous, next: downloaded.verifiedAt, active: await activeVerifiedAt() };
    }
    finally {
        await rm(staging, { recursive: true, force: true });
    }
}
/** How to get the next version of the app: the installer again for an installer install, npm otherwise. */
export function appUpdateLead(command) {
    if (command === INSTALLER_COMMAND) {
        return {
            en: "When a new version of the app comes out, run the installer again to get it:",
            es: "Cuando salga una versión nueva de la aplicación, vuelve a ejecutar el instalador para tenerla:",
        };
    }
    return { en: "When a new version of the app comes out, get it with:", es: "Cuando salga una versión nueva de la aplicación, instálala con:" };
}
/**
 * `freevibe update` refreshes the catalog, not the app, and people expect the word to cover both: it
 * ends by saying whether a newer freevibe is out and the command that installs it, or, with no newer
 * one known, the command that will update this install (none for npx or a checkout). It only tells.
 */
export function writeAppUpdate(facts, write, translate = tr) {
    const notice = updateNotice(facts);
    if (notice !== undefined) {
        write.hint(translate(notice.lead));
        write.line(`    ${notice.command}`);
        return;
    }
    write.hint(translate({
        en: `This updated the list of free models. The app itself is freevibe ${facts.current}.`,
        es: `Esto ha actualizado la lista de modelos gratis. La aplicación es freevibe ${facts.current}.`,
    }));
    if (facts.command === undefined)
        return;
    write.hint(translate(appUpdateLead(facts.command)));
    write.line(`    ${facts.command}`);
}
async function appUpdateFacts() {
    const command = updateCommandFor();
    return { latest: command === undefined ? undefined : await latestVersion(), current: VERSION, command };
}
/** What `freevibe update` reports: from which catalog date to which, or that nothing changed. */
export function updateResultText(previous, next, emphasis = (text) => text) {
    if (previous === next)
        return { en: `Catalog already up to date (${next}).`, es: `El catálogo ya está al día (${next}).` };
    return {
        en: `Catalog updated: ${previous ?? "none"} → ${emphasis(next)}`,
        es: `Catálogo actualizado: ${previous ?? "ninguno"} → ${emphasis(next)}`,
    };
}
export const updateCommand = {
    name: "update",
    summary: { en: "Download the latest free-tier catalog (the list of free models, not the app)", es: "Descarga el catálogo de planes gratis más reciente (la lista de modelos gratis, no la aplicación)" },
    usage: "freevibe update",
    run: async () => {
        out.info(tr({ en: "Downloading the latest catalog…", es: "Descargando el catálogo más reciente…" }));
        try {
            const result = await updateCatalog();
            out.ok(tr(updateResultText(result.previous, result.next, c.bold)));
            if (result.active && result.active !== result.next) {
                out.hint(tr({ en: `The catalog that came with freevibe is newer (${result.active}), so it stays in use.`, es: `El catálogo que trae freevibe es más reciente (${result.active}), así que se sigue usando ese.` }));
            }
            writeAppUpdate(await appUpdateFacts(), out);
            return 0;
        }
        catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            out.fail(tr({ en: `Update failed: ${reason}`, es: `No se ha podido actualizar: ${reason}` }));
            out.hint(tr({ en: "Your current catalog was not changed.", es: "Tu catálogo actual no ha cambiado." }));
            return 1;
        }
    },
};
