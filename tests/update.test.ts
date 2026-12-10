import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CATALOG_BASE_URL, MAX_CATALOG_FILE_BYTES, updateCatalog, updateCommand, writeAppUpdate } from "../src/commands/update.js";
import { loadCatalogFrom } from "../src/catalog/load.js";
import { INSTALL_COMMAND, INSTALLER_COMMAND } from "../src/lib/command-install.js";
import { catalogFiles, fakeFetch, jsonResponse, richCatalog, useTempHome, writeCatalogDir } from "./helpers/catalog-files.js";

let home: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ home, cleanup } = await useTempHome());
});
afterEach(async () => {
  await cleanup();
});

function serve(files: Record<string, string>): ReturnType<typeof fakeFetch> {
  return fakeFetch((url) => {
    const name = url.slice(CATALOG_BASE_URL.length);
    const body = url.startsWith(CATALOG_BASE_URL) ? files[name] : undefined;
    return body === undefined ? new Response("Not Found", { status: 404 }) : new Response(body, { status: 200 });
  });
}

const override = (): string => join(home, "catalog");

async function leftovers(): Promise<string[]> {
  return (await readdir(home)).filter((name) => name.startsWith(".catalog-download-") || name.includes(".old-"));
}

describe("freevibe update", () => {
  it("accepts a valid catalog and replaces the override folder", async () => {
    await writeCatalogDir(override(), richCatalog({ verifiedAt: "2026-01-01" }));
    const fetchImpl = serve(catalogFiles(richCatalog({ verifiedAt: "2099-01-01" })));
    const result = await updateCatalog({ fetchImpl });
    expect(result.next).toBe("2099-01-01");
    expect((await loadCatalogFrom(override())).verifiedAt).toBe("2099-01-01");
    expect(fetchImpl.calls.map((call) => call.url).every((url) => url.startsWith(CATALOG_BASE_URL))).toBe(true);
    expect(fetchImpl.calls).toHaveLength(6);
    expect(await leftovers()).toEqual([]);
  });

  it("rejects an invalid catalog and leaves the current one untouched", async () => {
    await writeCatalogDir(override(), richCatalog({ verifiedAt: "2026-01-01" }));
    const before = await readFile(join(override(), "providers.json"), "utf8");
    const files = { ...catalogFiles(richCatalog({ verifiedAt: "2099-01-01" })), "routes.json": JSON.stringify([{ alias: "freevibe/x", description: { en: "x", es: "x" }, candidates: [{ provider: "nope", model: "m" }] }]) };
    await expect(updateCatalog({ fetchImpl: serve(files) })).rejects.toThrow(/not valid/);
    expect(await readFile(join(override(), "providers.json"), "utf8")).toBe(before);
    expect((await loadCatalogFrom(override())).verifiedAt).toBe("2026-01-01");
    expect(await leftovers()).toEqual([]);
  });

  it("rejects files that are not JSON", async () => {
    const files = { ...catalogFiles(richCatalog()), "tools.json": "<html>rate limited</html>" };
    await expect(updateCatalog({ fetchImpl: serve(files) })).rejects.toThrow(/not valid/);
    expect(await leftovers()).toEqual([]);
  });

  it("fails cleanly on a download error", async () => {
    await mkdir(override(), { recursive: true });
    await expect(updateCatalog({ fetchImpl: serve({}) })).rejects.toThrow(/meta\.json: HTTP 404/);
    expect(await readdir(override())).toEqual([]);
    expect(await leftovers()).toEqual([]);
  });

  it("fails cleanly when the network is down", async () => {
    const fetchImpl = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    await expect(updateCatalog({ fetchImpl })).rejects.toThrow(/could not download meta\.json: fetch failed/);
  });

  it("refuses files over the size cap even without Content-Length", async () => {
    const huge = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(512 * 1024).fill(32);
        for (let sent = 0; sent <= MAX_CATALOG_FILE_BYTES; sent += chunk.byteLength) controller.enqueue(chunk);
        controller.close();
      },
    });
    const fetchImpl = fakeFetch((url) => (url.endsWith("meta.json") ? new Response(huge, { status: 200 }) : jsonResponse([])));
    await expect(updateCatalog({ fetchImpl })).rejects.toThrow(/larger than 2 MB/);
    expect(await leftovers()).toEqual([]);
  });
});

describe("freevibe update: the app itself", () => {
  const collect = (facts: Parameters<typeof writeAppUpdate>[0], lang: "en" | "es"): string[] => {
    const rows: string[] = [];
    writeAppUpdate(facts, { hint: (text) => rows.push(`hint:${text}`), line: (text) => rows.push(`line:${text}`) }, (text) => text[lang]);
    return rows;
  };

  it("ends with the new version and the command that installs it, alone on its row", () => {
    expect(collect({ latest: "0.4.0", current: "0.3.4", command: "npm install -g freevibe" }, "en")).toEqual(["hint:freevibe 0.4.0 is out (you have 0.3.4). Update:", "line:    npm install -g freevibe"]);
    expect(collect({ latest: "0.4.0", current: "0.3.4", command: "npm install -g freevibe" }, "es")[0]).toBe("hint:Ya está disponible freevibe 0.4.0 (tienes la 0.3.4). Actualiza:");
  });

  it("otherwise says that the catalog, not the app, was updated", () => {
    expect(collect({ latest: "0.3.4", current: "0.3.4", command: undefined }, "en")).toEqual(["hint:This updated the list of free models. The app itself is freevibe 0.3.4."]);
    expect(collect({ latest: undefined, current: "0.3.4", command: undefined }, "es")).toEqual(["hint:Esto ha actualizado la lista de modelos gratis. La aplicación es freevibe 0.3.4."]);
  });

  it("on an installer install with no newer version known, ends with the installer line to run again", () => {
    for (const latest of ["0.3.4", undefined]) {
      expect(collect({ latest, current: "0.3.4", command: INSTALLER_COMMAND }, "en")).toEqual([
        "hint:This updated the list of free models. The app itself is freevibe 0.3.4.",
        "hint:When a new version of the app comes out, run the installer again to get it:",
        `line:    ${INSTALLER_COMMAND}`,
      ]);
    }
    expect(collect({ latest: "0.3.4", current: "0.3.4", command: INSTALLER_COMMAND }, "es").slice(1)).toEqual([
      "hint:Cuando salga una versión nueva de la aplicación, vuelve a ejecutar el instalador para tenerla:",
      `line:    ${INSTALLER_COMMAND}`,
    ]);
  });

  it("on an npm install with no newer version known, ends with npm install -g freevibe", () => {
    expect(collect({ latest: "0.3.4", current: "0.3.4", command: INSTALL_COMMAND }, "en").slice(1)).toEqual(["hint:When a new version of the app comes out, get it with:", "line:    npm install -g freevibe"]);
    expect(collect({ latest: undefined, current: "0.3.4", command: INSTALL_COMMAND }, "es").slice(1)).toEqual(["hint:Cuando salga una versión nueva de la aplicación, instálala con:", "line:    npm install -g freevibe"]);
  });

  it("a newer version on an installer install names the installer line once", () => {
    expect(collect({ latest: "0.4.0", current: "0.3.4", command: INSTALLER_COMMAND }, "en")).toEqual(["hint:freevibe 0.4.0 is out (you have 0.3.4). Update:", `line:    ${INSTALLER_COMMAND}`]);
  });

  it("the help says the catalog is not the app", () => {
    expect(updateCommand.summary).toEqual({ en: "Download the latest free-tier catalog (the list of free models, not the app)", es: "Descarga el catálogo de planes gratis más reciente (la lista de modelos gratis, no la aplicación)" });
  });
});
