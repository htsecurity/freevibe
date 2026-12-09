/**
 * IA local "Descargar" in the browser (web spec §8.3, S7-R2-03): the catalog models not installed yet, the
 * `confirm/local-setup` card with the size and the free disk, the progress bar fed by `local-progress`
 * frames, and the downloaded model showing under "Modelos instalados". A fake Ollama (an injected fetch in the
 * plane) answers everything: nothing reaches the real port 11434 and nothing is downloaded.
 */
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { FetchLike } from "../../src/gateway/upstream.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const OUT = process.env.FV_SCREENSHOTS;
const GB = 1_000_000_000;
const MODEL = "qwen3.5:4b";

interface FakeOllama {
  readonly fetchImpl: FetchLike;
  readonly pulls: string[];
  push(line: Record<string, unknown>): void;
  /** Ends the pull; with `installed`, the model is listed from then on. */
  end(installed?: string): void;
}

function fakeOllama(): FakeOllama {
  const encoder = new TextEncoder();
  const pulls: string[] = [];
  let installed: readonly string[] = ["tiny:1b"];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const fetchImpl: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/api/tags") return Response.json({ models: installed.map((name) => ({ name, size: GB })) });
    if (path === "/api/show") return Response.json({ capabilities: ["completion", "tools"], model_info: {} });
    if (path === "/api/pull") {
      pulls.push(String(init.body));
      return new Response(new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  return {
    fetchImpl, pulls,
    push: (line) => controller?.enqueue(encoder.encode(`${JSON.stringify(line)}\n`)),
    end(model) {
      if (model !== undefined) installed = [...installed, model];
      controller?.close();
    },
  };
}

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function shot(page: Page, what: string): Promise<void> {
  if (OUT !== undefined) await page.screenshot({ path: join(OUT, `web-S7-${what}.png`), fullPage: true });
}

async function openLocal(page: Page, ollama: FakeOllama, freeBytes = 50 * GB): Promise<ProjectRig> {
  const made = await projectRig(page, [], { plane: { localModels: { fetchImpl: ollama.fetchImpl, owner: async () => "me" }, localDisk: async () => freeBytes } });
  await page.goto(`${made.origin}/#/ajustes/ia-local`);
  await expect(page.locator("#local-get")).toBeVisible();
  return made;
}

test("Descargar: the card shows the size and free disk, Sí pulls, the bar moves and the model lands in Modelos instalados (S7-R2-03)", { tag: "@P25" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ollama = fakeOllama();
  rig = await openLocal(page, ollama);
  const row = page.locator(`#local-get-list .local-row[data-model="${MODEL}"]`);
  await expect(row).toContainText("Qwen3.5 4B");
  await expect(row).toContainText(`${MODEL} · 4 GB`);
  await expect(page.locator("#local-get-list")).not.toContainText("cloud");

  await row.locator("button").click();
  const card = page.locator("#local-get-card");
  await expect(card).toContainText("¿Descargar Qwen3.5 4B (qwen3.5:4b)?");
  await expect(card).toContainText("Descarga de unos 4 GB; quedan 50 GB libres en el disco.");
  expect(ollama.pulls).toHaveLength(0);
  await shot(page, "local-download-card-es-light-1440");
  await card.locator('[data-value="yes"]').click();
  await expect(card).toBeEmpty();

  await expect.poll(() => ollama.pulls.length).toBe(1);
  expect(JSON.parse(ollama.pulls[0] ?? "{}")).toEqual({ model: MODEL, stream: true });
  await expect(page.locator("#local-pull-text")).toHaveText("Preparando la descarga de qwen3.5:4b…");
  // Every other button waits while the pull runs.
  await expect(page.locator("#local-get-list button").first()).toBeDisabled();

  ollama.push({ status: "pulling manifest" });
  ollama.push({ status: "pulling aaa", digest: "sha256:aaa", total: 400, completed: 168 });
  await expect(page.locator("#local-pull-text")).toHaveText("Descargando qwen3.5:4b: 42 %");
  await expect(page.locator("#local-pull-bar")).toHaveJSProperty("value", 42);
  await shot(page, "local-download-progress-es-light-1440");

  ollama.push({ status: "pulling aaa", digest: "sha256:aaa", total: 400, completed: 400 });
  ollama.push({ status: "verifying sha256 digest" });
  ollama.push({ status: "success" });
  ollama.end(MODEL);
  await expect(page.locator("#local-pull-text")).toHaveText("Listo: qwen3.5:4b está descargado. Pulsa «Usar este» arriba para usarlo.");
  await expect(page.locator(`#local-models .local-row[data-model="${MODEL}"]`)).toBeVisible();
  await expect(page.locator(`#local-get-list .local-row[data-model="${MODEL}"]`)).toHaveCount(0);
});

test("Descargar: Cancelar pulls nothing, and a download bigger than the free disk is refused in place (S7-R2-03)", { tag: "@P25" }, async ({ page }) => {
  const ollama = fakeOllama();
  rig = await openLocal(page, ollama, 3 * GB);
  const row = page.locator(`#local-get-list .local-row[data-model="${MODEL}"]`);
  await row.locator("button").click();
  await expect(page.locator("#local-get-note")).toHaveText("No hay espacio: la descarga ocupa unos 4 GB y quedan 3 GB libres en el disco.");
  await expect(page.locator("#local-get-card")).toBeEmpty();
  await expect(row.locator("button")).toBeEnabled();
  expect(ollama.pulls).toHaveLength(0);
});

test("Descargar in English dark on a phone: the card answers Cancel and nothing is pulled (S7-R2-03)", { tag: "@P25" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  const ollama = fakeOllama();
  rig = await openLocal(page, ollama);
  await rig.api.send("PUT", "/app/api/settings", { lang: "en" });
  await page.reload();
  await expect(page.locator("#local-get-title")).toHaveText("Download a model");
  const row = page.locator(`#local-get-list .local-row[data-model="${MODEL}"]`);
  await row.locator("button").click();
  const card = page.locator("#local-get-card");
  await expect(card).toContainText("Download Qwen3.5 4B (qwen3.5:4b)?");
  await expect(card).toContainText("A download of about 4 GB; the disk has 50 GB free.");
  const box = await card.boundingBox();
  expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= 390).toBe(true);
  await shot(page, "local-download-card-en-dark-390");
  await card.locator('[data-value="cancel"]').click();
  await expect(card).toBeEmpty();
  expect(ollama.pulls).toHaveLength(0);
});
