/**
 * S7's settings pages in the browser (web spec §8.3, §8.6, §8.7, §11 S7 E2E): Roles (P30) with the paid
 * coder consent and its cancel, strategy and reset; Plan de uso quick → apply → roles updated (P31);
 * "Actualizar catálogo" behind its confirm (P29, P100); IA local with a fake Ollama on a loopback port:
 * no `:cloud` or remote model listed, "Usar este" during a running turn waits for the turn, then the
 * gateway restarts and the project runs agent-local (P25, D21); context and "Pensar más" save through
 * `PUT /settings` (P25, P27); the advisor and subtasks switches and the loops card (P32, P33, P34). Real
 * hub, scripted model, temp HOME; no network, no paid call.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { readAppState } from "../../src/app/app-state.js";
import type { UpdateResult } from "../../src/commands/update.js";
import { loadConfig } from "../../src/lib/config.js";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { chatJson } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { MODEL } from "../helpers/web-hub.js";
import { projectRig, type ProjectRig, type ProjectRigOptions } from "./project-rig.js";

const OUT = process.env.FV_SCREENSHOTS;

function live(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId.toUpperCase(), modelId, displayName: modelId, inputPer1M: 1.5, outputPer1M: 6, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: Date.now(), general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

const PAID = "alpha/alpha-pro";
const LIVE: readonly LiveModelInfo[] = [
  live(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 45 }),
  live(PAID, { coding: 60 }),
  live("beta/beta-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, isChinese: true, coding: 50 }),
];
const withLive = { discover: async (): Promise<readonly LiveModelInfo[]> => LIVE };

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function rigWith(page: Page, plane?: ProjectRigOptions["plane"]): Promise<ProjectRig> {
  const rig = await projectRig(page, [], { hub: withLive, plane });
  closers.push(rig.close);
  return rig;
}

async function openSettings(page: Page, rig: ProjectRig, which: "modelos" | "ia-local"): Promise<void> {
  await page.goto(`${rig.origin}/#/ajustes/${which}`);
  await expect(page.locator(`[data-settings="${which}"]`)).toBeVisible();
  if (which === "modelos") await showAdvanced(page);
}

async function showAdvanced(page: Page): Promise<void> {
  const panel = page.locator("#model-advanced");
  if (!await panel.evaluate((el) => (el as HTMLDetailsElement).open)) await panel.locator("summary").click();
  await expect(page.locator("#ms-agent-group")).toBeVisible();
}

interface RolesData { readonly roles: readonly { readonly role: string; readonly manual: boolean; readonly model?: string }[]; readonly strategy: string }

async function rolesOf(rig: ProjectRig): Promise<RolesData> {
  return jsonOf(await rig.api.get(`/app/api/roles?pid=${rig.pid}`)).data as RolesData;
}

async function shot(page: Page, what: string): Promise<void> {
  if (OUT !== undefined) await page.screenshot({ path: join(OUT, `web-S7-${what}.png`), fullPage: true });
}

test("Roles: a free model saves at once; a paid coder asks and Cancelar keeps it automatic; strategy and reset", { tag: "@P30" }, async ({ page }) => {
  const rig = await rigWith(page);
  await openSettings(page, rig, "modelos");
  await expect(page.locator("#ms-target")).toContainText("web");
  const rows = page.locator("#roles .role-row");
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText("Arquitecto");

  await page.locator('select[data-role="architect"]').selectOption("beta/beta-coder");
  await expect(page.locator('.role-row[data-role="architect"] .role-model')).toContainText("manual");
  expect((await readAppState()).roleModels.architect).toBe("beta/beta-coder");

  await page.locator('select[data-role="coder"]').selectOption(PAID);
  const card = page.locator("#roles-card .card-confirm");
  await expect(card).toContainText("alpha-pro");
  await expect(card.locator('button[data-value="cancel"]')).toBeFocused();
  expect((await readAppState()).roleModels.coder).toBeUndefined();
  await card.locator('button[data-value="cancel"]').click();
  await expect(card).toHaveCount(0);
  expect((await readAppState()).roleModels.coder).toBeUndefined();
  await expect(page.locator('select[data-role="coder"]')).toHaveValue("auto");

  await page.locator('#strategy [data-strategy="free-first"]').click();
  await expect(page.locator('#strategy [data-strategy="free-first"]')).toHaveAttribute("aria-pressed", "true");
  expect((await readAppState()).tierPreference).toBe("free-first");

  await page.locator("#roles-reset").click();
  await expect(page.locator("#roles-note")).toHaveText("Todos los roles vuelven a automático.");
  expect((await readAppState()).roleModels).toEqual({});
  expect((await rolesOf(rig)).roles.every((row) => !row.manual)).toBe(true);
});

test("Plan de uso: quick plan → Aplicar → Sí updates the roles (nothing before Sí)", { tag: "@P31" }, async ({ page }) => {
  const rig = await rigWith(page);
  await openSettings(page, rig, "modelos");
  const before = await rolesOf(rig);
  expect(before.roles.every((row) => !row.manual)).toBe(true);
  await page.locator("#plan-quick").click();
  const plan = page.locator("#plan-card .plan-card");
  await expect(plan).toBeVisible();
  await expect(plan).toContainText("Plan con los datos de los modelos");
  await expect(page.locator("#plan-apply")).toBeFocused();
  await shot(page, "plan-es-light-1440");
  await page.locator("#plan-apply").click();
  const confirm = page.locator("#plan-confirm .card-confirm");
  await expect(confirm).toContainText("¿Aplicar este plan");
  expect((await readAppState()).roleModels).toEqual({});
  await confirm.locator('button[data-value="yes"]').click();
  await expect(page.locator("#plan-note")).toHaveText("Plan aplicado: roles y esfuerzo actualizados.");
  // The apply runs as the project's plan activity after the answer (S7-R2-01): poll until it has saved.
  await expect.poll(async () => (await rolesOf(rig)).roles.some((row) => row.manual)).toBe(true);
  expect(Object.keys((await readAppState()).roleModels).length).toBeGreaterThan(0);
  await expect(page.locator(".role-row .role-model").filter({ hasText: "manual" }).first()).toBeVisible();
});

test("Plan a medida without text asks for it and sends nothing", { tag: "@P31" }, async ({ page }) => {
  const rig = await rigWith(page);
  await openSettings(page, rig, "modelos");
  let posted = 0;
  page.on("request", (request) => { if (request.url().endsWith("/plan")) posted += 1; });
  await page.locator("#plan-custom").click();
  await expect(page.locator("#plan-note")).toHaveText("Escribe qué vas a hacer para el plan a medida.");
  expect(posted).toBe(0);
});

test("Actualizar catálogo asks first; Sí downloads once and shows the versions", { tag: ["@P29", "@P100"] }, async ({ page }) => {
  let calls = 0;
  const result: UpdateResult = { previous: "2026-12-01", next: "2026-12-08", active: "2026-12-08" };
  const rig = await rigWith(page, { updateCatalog: async () => { calls += 1; return result; } });
  await openSettings(page, rig, "modelos");
  await page.locator("#catalog-update").click();
  const card = page.locator("#catalog-card .card-confirm");
  await expect(card).toContainText("¿Actualizar el catálogo de modelos gratis?");
  await card.locator('button[data-value="cancel"]').click();
  await expect(card).toHaveCount(0);
  expect(calls).toBe(0);
  await page.locator("#catalog-update").click();
  await page.locator('#catalog-card button[data-value="yes"]').click();
  await expect(page.locator("#catalog-note")).toHaveText("Catálogo actualizado: 2026-12-01 → 2026-12-08.");
  expect(calls).toBe(1);
});

/** Handle the isolated test catalog (port 9) and the bundled default (11434). */
function ollamaFetch(port: number): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    fetch(String(input).replace(/127\.0\.0\.1:(?:11434|9)(?=\/)/u, `127.0.0.1:${port}`), init);
}

/** A fake Ollama on a loopback port: one usable model, one without tools, a `:cloud` one and a remote-served one. */
async function fakeOllama(): Promise<{ readonly server: Server; readonly port: number }> {
  const GB = 1024 ** 3;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/tags") {
        res.end(JSON.stringify({ models: [{ name: "qwen3:8b", size: GB }, { name: "tiny:1b", size: GB }, { name: "gpt-oss:120b-cloud", size: 1 }, { name: "far:latest", size: GB }] }));
        return;
      }
      const name = (JSON.parse(body || "{}") as { model?: string }).model;
      const capabilities = name === "tiny:1b" ? ["completion"] : ["completion", "tools"];
      res.end(JSON.stringify({ capabilities, model_info: {}, ...(name === "far:latest" ? { remote_host: "https://ollama.com" } : {}) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

test("IA local: only models that run here; Usar este during a turn waits for it, then the project runs that model", { tag: "@P25" }, async ({ page }) => {
  const ollama = await fakeOllama();
  closers.push(() => new Promise<void>((resolve) => ollama.server.close(() => resolve())));
  const fetchImpl = ollamaFetch(ollama.port);
  const rig = await rigWith(page, { localModels: { fetchImpl, owner: async () => "me" } });
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let asked = 0;
  rig.api.setReply(async () => { asked += 1; await held; return chatJson("Hecho."); });
  const events = rig.api.stream("/app/api/events");
  closers.push(async () => events.close());

  await page.locator("#proj-prompt").fill("hola");
  await page.locator("#proj-prompt").press("Enter");
  await expect.poll(() => asked).toBeGreaterThan(0);

  await openSettings(page, rig, "ia-local");
  const rows = page.locator("#local-models .local-row");
  await expect(rows).toHaveCount(2);
  await expect(page.locator("#local-models")).not.toContainText("cloud");
  await expect(page.locator("#local-models")).not.toContainText("far:latest");
  await expect(page.locator('.local-row[data-model="tiny:1b"] button')).toBeDisabled();
  await expect(page.locator('.local-row[data-model="tiny:1b"]')).toContainText("no sabe usar herramientas");
  await shot(page, "local-es-light-1440");

  await page.locator('.local-row[data-model="qwen3:8b"] button').click();
  await expect(page.locator("#local-note")).toHaveText("Listo: qwen3:8b es tu IA local. Los proyectos ocupados la usarán al terminar su turno.");
  await expect(page.locator('.local-row[data-model="qwen3:8b"]')).toContainText("En uso");
  expect((await loadConfig()).localModel).toBe("qwen3:8b");
  const state = async (): Promise<string | undefined> => (jsonOf(await rig.api.get(`/app/api/projects/${rig.pid}/state`)).data as { snapshot?: { model?: string } }).snapshot?.model;
  expect(await state()).toBe(MODEL);
  expect(events.frames.some((frame) => frame.e.type === "restart" && frame.e.when === "done")).toBe(false);

  release();
  await events.next((frame) => frame.e.type === "restart" && frame.e.pid === rig.pid && frame.e.when === "done");
  // The model team is off: the concrete model, pinned to the project (= /local in the terminal).
  await expect.poll(state).toBe("local/qwen3:8b");
  await expect.poll(async () => Object.values((await readAppState()).projectModels)).toContain("local/qwen3:8b");
});

test("IA local: context and Pensar más save through PUT /settings; a bad context is refused in place", { tag: ["@P25", "@P27"] }, async ({ page }) => {
  const rig = await rigWith(page, { localModels: { fetchImpl: async () => { throw new Error("ECONNREFUSED"); }, owner: async () => "me" } });
  const patches: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/app/api/settings") && request.method() === "PUT") patches.push(request.postDataJSON());
  });
  await openSettings(page, rig, "ia-local");
  await expect(page.locator("#local-state")).toHaveText("Ollama no está en marcha en este ordenador.");
  await expect(page.locator("#local-missing a")).toHaveAttribute("href", "https://ollama.com/download");
  await page.locator("#local-ctx").fill("100");
  await page.locator("#local-ctx-form button[type='submit']").click();
  await expect(page.locator("#local-settings-note")).toHaveText("Escribe un número entre 4.096 y 1.048.576.");
  expect(patches).toEqual([]);
  await page.locator("#local-ctx").fill("32.768");
  await page.locator("#local-ctx-form button[type='submit']").click();
  await expect(page.locator("#local-settings-note")).toContainText("Guardado.");
  await expect.poll(async () => (await readAppState()).localNumCtx).toBe(32_768);
  await page.locator("#local-think").check();
  await expect.poll(async () => (await readAppState()).thinking).toBe(true);
  await expect(page.locator("#local-settings-note")).not.toHaveAttribute("data-tone", "error");
  expect(patches).toEqual([{ localNumCtx: 32_768 }, { thinking: true }]);
});

test("Asesor, subtareas y bucles: the switches save through PUT /settings and name their models; the loops card lists the detectors", { tag: ["@P32", "@P33", "@P34"] }, async ({ page }) => {
  const rig = await rigWith(page);
  await openSettings(page, rig, "modelos");
  const advisor = page.locator("#ms-agent-advisor");
  const subtasks = page.locator("#ms-agent-subtasks");
  await expect(advisor).toBeChecked();
  await expect(subtasks).toBeChecked();
  await expect(page.locator("#ms-agent-subtasks-note")).toContainText("subtareas con su propio modelo");
  await expect(page.locator("#ms-agent-loops")).toHaveText("Detector de bucles: activo (repetición exacta · oscilación A↔B · bucle de error · sin progreso · texto repetido).");
  await subtasks.uncheck();
  await expect(page.locator("#ms-agent-note")).toContainText("Guardado.");
  await expect.poll(async () => (await readAppState()).autoSubtasks).toBe(false);
  await advisor.uncheck();
  await expect.poll(async () => (await readAppState()).autoAdvisor).toBe(false);
  // The page reads them back after a reload.
  await page.reload();
  await expect(page.locator("#ms-agent-subtasks")).not.toBeChecked();
  await expect(page.locator("#ms-agent-advisor")).not.toBeChecked();
  const loops = jsonOf(await rig.api.get(`/app/api/projects/${rig.pid}/loops`)).data as { autoAdvisor: boolean };
  expect(loops.autoAdvisor).toBe(false);
});

/** ui-qa's layout probe: sideways scroll, off-screen elements, overlapping controls, small tap targets on phones. */
const LAYOUT_PROBE = `(() => {
  const vw = innerWidth, out = [];
  if (document.documentElement.scrollWidth > vw) out.push("page scrolls sideways: " + document.documentElement.scrollWidth + " > " + vw);
  const els = [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width && r.height && s.visibility !== "hidden" && s.position !== "fixed"; });
  for (const e of els) { const r = e.getBoundingClientRect(); if (r.right > vw + 1 || r.left < -1) out.push(("overflows viewport: " + e.tagName + "." + e.className + "#" + e.id).slice(0, 120)); }
  // Closed details retain cached boxes, and a scrolled card can have coordinates in
  // the navigation bar above its scrollport. Only their painted regions can overlap.
  const paintedBox = (e) => {
    const r = e.getBoundingClientRect();
    let { left, top, right, bottom } = r;
    for (let p = e.parentElement; p; p = p.parentElement) {
      const css = getComputedStyle(p), box = p.getBoundingClientRect();
      if (css.overflowY !== "visible") { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
      if (css.overflowX !== "visible") { left = Math.max(left, box.left); right = Math.min(right, box.right); }
    }
    return { left, top, right, bottom, height: r.height };
  };
  const hits = [...document.querySelectorAll("a,button,input,select,textarea,summary,[role=button]")]
    .filter((e) => e.checkVisibility({ visibilityProperty: true }))
    .map((e) => [e, paintedBox(e)])
    .filter(([, r]) => r.left < r.right && r.top < r.bottom);
  for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) {
    const [a, ra] = hits[i], [b, rb] = hits[j];
    if (a.contains(b) || b.contains(a)) continue;
    if (ra.left < rb.right && rb.left < ra.right && ra.top < rb.bottom && rb.top < ra.bottom) out.push("overlap: " + [a, b].map(el => el.tagName + "#" + el.id + " " + el.textContent.trim().slice(0, 20)).join(" x "));
  }
  if (vw < 500) for (const [e, r] of hits) if (r.height < 44) out.push("small tap target: " + e.tagName + "#" + e.id + " '" + e.textContent.trim().slice(0, 20) + "' " + Math.round(r.height) + "px");
  return [...new Set(out)].slice(0, 40);
})()`;

for (const look of [{ lang: "es", scheme: "light" }, { lang: "en", scheme: "dark" }] as const) {
  for (const width of [1440, 390] as const) {
    test(`S7 settings review shots ${look.lang} ${look.scheme} ${width}`, async ({ page }) => {
      test.skip(OUT === undefined, "set FV_SCREENSHOTS to a folder to take review shots");
      const ollama = await fakeOllama();
      closers.push(() => new Promise<void>((resolve) => ollama.server.close(() => resolve())));
      const fetchImpl = ollamaFetch(ollama.port);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: look.scheme });
      const rig = await rigWith(page, { localModels: { fetchImpl, owner: async () => "me" } });
      await page.evaluate((value) => window.localStorage.setItem("freevibe.lang", value), look.lang);
      const tag = `${look.lang}-${look.scheme}-${width}`;
      const issues: Record<string, unknown> = {};
      const errors: string[] = [];
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await openSettings(page, rig, "modelos");
      await page.reload();
      await expect(page.locator("#roles .role-row")).toHaveCount(5);
      issues.modelos = await page.evaluate(LAYOUT_PROBE);
      await shot(page, `modelos-${tag}`);
      await showAdvanced(page);
      await page.locator("#ms-agent-group").scrollIntoViewIfNeeded();
      await expect(page.locator("#ms-agent-loops")).not.toHaveText("");
      await shot(page, `agent-${tag}`);
      await page.locator('select[data-role="coder"]').selectOption(PAID);
      await expect(page.locator("#roles-card .card-confirm")).toBeVisible();
      await page.locator("#plan-quick").click();
      await expect(page.locator("#plan-card .plan-card")).toBeVisible();
      await page.locator("#catalog-update").click();
      await expect(page.locator("#catalog-card .card-confirm")).toBeVisible();
      issues.cards = await page.evaluate(LAYOUT_PROBE);
      await shot(page, `modelos-cards-${tag}`);
      await openSettings(page, rig, "ia-local");
      await expect(page.locator("#local-models .local-row")).toHaveCount(2);
      issues.local = await page.evaluate(LAYOUT_PROBE);
      await shot(page, `local-${tag}`);
      expect({ ...issues, consoleErrors: errors }, tag).toEqual({ modelos: [], cards: [], local: [], consoleErrors: [] });
    });
  }
}
