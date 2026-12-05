import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CATALOG_BASE_URL, MAX_CATALOG_FILE_BYTES, updateCatalog } from "../src/commands/update.js";
import { loadCatalogFrom } from "../src/catalog/load.js";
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
