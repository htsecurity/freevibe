/**
 * Polish round layout checks. S5-R4-03: on short screens this tab's own trust card shows its title and the
 * folder it asks about at first sight, not hidden behind the pinned answers. S6-R3-01: a project waiting for
 * an answer keeps a readable name in the sidebar next to its badge. Real hub, temp HOME; no paid call.
 */
import { expect, test, type Locator } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { gatedModel } from "./project-rig.js";

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function plainRig(): Promise<ApiRig> {
  const made = await apiRig({ gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  return made;
}

/** The element at the centre of `node` is `node` or inside it: nothing covers it and it is in view. */
async function hitTrue(node: Locator): Promise<boolean> {
  return node.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });
}

for (const size of [{ width: 844, height: 390 }, { width: 390, height: 568 }]) {
  test(`an own trust card at ${size.width}×${size.height} shows its title and folder at first sight (S5-R4-03)`, { tag: "@P11" }, async ({ page }) => {
    await page.setViewportSize(size);
    const made = await plainRig();
    const folder = await made.folder("proyectos/v4");
    await page.goto(`${made.plane.origin}/#k=${await mint(made.plane, { folder })}`);
    const gate = page.locator("#hub-cards .pcard");
    await expect(gate).toHaveAttribute("data-armed", "true");
    expect(await hitTrue(gate.locator(".pcard-title"))).toBe(true);
    expect(await hitTrue(gate.getByText("~/proyectos/v4").first())).toBe(true);
  });
}

/** Wide enough to read a project name: about eight characters. */
const NAME_MIN_PX = 90;

for (const view of [{ width: 1440, height: 900, lang: "es-ES" }, { width: 390, height: 844, lang: "en-US" }]) {
  test(`a waiting project's sidebar row keeps its name readable at ${view.width} ${view.lang} (S6-R3-01)`, { tag: "@P16" }, async ({ browser }) => {
    const context = await browser.newContext({ locale: view.lang, viewport: { width: view.width, height: view.height } });
    closers.push(() => context.close());
    const page = await context.newPage();
    const model = gatedModel([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]);
    const made = await apiRig({ reply: model.reply, gateway: { dashboardHtml: undefined } });
    closers.push(made.close);
    const pid = await made.openTrusted("proyectos/facturacion-cliente-2026");
    await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
    await page.locator('[data-page="home"]').waitFor({ state: "visible" });
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola.txt", clientMsgId: "m1" })).status).toBe(202);
    model.release();
    if (view.width < 640) await page.locator("#menu").click();
    const link = page.locator(`#projects .proj-link[data-pid="${pid}"]`);
    await expect(link).toHaveAttribute("data-state", "waiting");
    const badge = link.locator(".proj-badge");
    await expect(badge).toBeVisible();
    const nameWidth = await link.locator(".proj-link-name").evaluate((node) => node.getBoundingClientRect().width);
    expect(nameWidth).toBeGreaterThanOrEqual(NAME_MIN_PX);
    const badgeWidth = await badge.evaluate((node) => node.getBoundingClientRect().width);
    expect(badgeWidth).toBeGreaterThan(0);
    // UI-05: the status reads whole ("waiting for your answer", not "waiti…").
    const fit = await badge.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }));
    expect(fit.scroll).toBeLessThanOrEqual(fit.client);
  });
}
