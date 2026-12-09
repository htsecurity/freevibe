/**
 * The S8 ops rows typed in an open project (web spec §4 P37, P39–P41, P43, P68, P76; J2 of the join): a
 * `/command` whose web form is a page now opens that page instead of "not in the browser yet", and the page
 * a project's `/herramientas` opens lists, group by group, the same tools the TUI's /herramientas lists from
 * the same catalog (`groupItems`, its group titles). Real hub on a scripted upstream; no network.
 */
import { expect, test, type Page } from "@playwright/test";
import { catalogSchema, type Catalog } from "../../src/catalog/schema.js";
import { groupItems, TOOL_GROUPS, toolCategoryLabel, type ToolGroup } from "../../src/commands/tools.js";
import type { Runtime } from "../../src/lib/runtime.js";
import type { KeyStore } from "../../src/web/admin.js";
import { adminCatalog } from "../helpers/admin-plane.js";
import { keysFor, testConfig } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const TOOLS = [
  { id: "aider", name: "Aider", category: "agent-cli", configurator: "aider" },
  { id: "zed", name: "Zed", category: "ide" },
  { id: "cline", name: "Cline", category: "extension" },
].map((tool) => ({
  ...tool,
  url: `https://example.com/${tool.id}`,
  free: { es: `${tool.name} gratis`, en: `${tool.name} free` },
  byok: true,
  openSource: true,
  platforms: ["macOS"],
  notes: { es: "Nota", en: "Note" },
  sources: ["https://example.com/tools"],
  verifiedAt: "2026-12-03",
  confidence: "high",
}));

const CATALOG: Catalog = catalogSchema.parse({ ...adminCatalog(), tools: TOOLS });
/** The TUI groups that list catalog tools (APIs, hosting and local models are not Herramientas cards). */
const TOOL_ROWS: readonly ToolGroup[] = TOOL_GROUPS.filter((group) => !["apis", "hosting", "models"].includes(group));

const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: CATALOG, config: testConfig(), keys: keysFor("ALPHA_API_KEY") });
const keyStore: KeyStore = {
  save: async () => undefined, remove: async () => ({ removed: [], fromEnv: [] }), saveCustom: async () => undefined, removeCustom: async () => undefined,
  storedNames: () => Promise.resolve(new Set(["ALPHA_API_KEY"])),
};

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function typed(page: Page, target: ProjectRig, command: string): Promise<void> {
  await page.goto(`${target.origin}/#/p/${target.pid}`);
  await page.locator("#proj-prompt").waitFor({ state: "visible" });
  await page.locator("#proj-prompt").fill(command);
  await page.locator("#proj-prompt").press("Enter");
}

test("a project's /herramientas opens Herramientas with the TUI's rows, group by group", { tag: ["@P39", "@P40", "@P41"] }, async ({ page }) => {
  rig = await projectRig(page, [], { plane: { admin: { runtime, keyStore, shells: () => Promise.resolve([]) } } });
  await typed(page, rig, "/herramientas");
  await expect(page).toHaveURL(/#\/ajustes\/herramientas$/u);
  const catalog = page.locator("#tools-catalog");
  for (const group of TOOL_ROWS) {
    const names = groupItems(CATALOG, group).map((item) => item.name);
    const category = TOOLS.find((tool) => names.includes(tool.name))?.category;
    if (category === undefined) continue;
    const section = catalog.locator("section", { has: page.getByRole("heading", { name: toolCategoryLabel(category as Parameters<typeof toolCategoryLabel>[0]).es, exact: true }) });
    await expect(section.locator("li")).toHaveCount(names.length);
    for (const name of names) await expect(section.locator("li", { hasText: name })).toBeVisible();
  }
  const shown = await catalog.locator("li").count();
  expect(shown).toBe(TOOL_ROWS.flatMap((group) => groupItems(CATALOG, group)).length);
});

test("the other S8 ops commands typed in a project open their pages, not «not yet»", { tag: ["@P37", "@P43", "@P68", "@P76"] }, async ({ page }) => {
  rig = await projectRig(page, [], { plane: { admin: { runtime, keyStore, shells: () => Promise.resolve([]), ollama: () => Promise.resolve({ running: false, error: "off" }) } } });
  const pages: ReadonlyArray<readonly [string, RegExp, string]> = [
    ["/uso", /#\/ajustes\/sistema$/u, "#usage-rows"],
    ["/doctor", /#\/ajustes\/sistema$/u, "#doctor-run"],
    ["/privacidad", /#\/ajustes\/privacidad$/u, '[data-settings="privacidad"]'],
    ["/setup", /#\/bienvenida$/u, "#welcome-choices"],
  ];
  for (const [command, url, shown] of pages) {
    await typed(page, rig, command);
    await expect(page, command).toHaveURL(url);
    await expect(page.locator(shown), command).toBeVisible();
  }
});

test("Privacidad › Usar solo IA local switches the open project to the private route (P68, TUI «usar solo Ollama»)", { tag: "@P68" }, async ({ page }) => {
  rig = await projectRig(page, [], { plane: { admin: { runtime, keyStore, shells: () => Promise.resolve([]) }, localModels: { fetchImpl: async () => { throw new Error("Ollama is off"); }, owner: async () => "none" as const } } });
  const current = rig;
  await page.goto(`${current.origin}/#/ajustes/privacidad`);
  const use = page.locator("#privacy-local-use");
  await expect(use).toHaveText("Usar solo IA local en web");
  await expect(page.locator('[data-settings="privacidad"]').getByRole("link", { name: "Configurar IA local" })).toHaveAttribute("href", "#/ajustes/ia-local");
  const post = page.waitForRequest((request) => request.url().endsWith(`/projects/${current.pid}/private`) && request.method() === "POST");
  await use.click();
  await post;
  // No local tools model here: Privado is on, and the project asks about setting one up (S7's offer).
  await expect(page.locator("#privacy-local-note")).toContainText("web usa ya solo IA local.");
  await expect.poll(async () => (jsonOf(await current.api.get(`/app/api/projects/${current.pid}/state`)).data as { snapshot?: { model?: string } }).snapshot?.model).toBe("freevibe/agent-private");
  await page.goto(`${current.origin}/#/p/${current.pid}`);
  await expect(page.locator("#proj-cards .pcard")).toContainText("¿Configurar un modelo local?");
});
