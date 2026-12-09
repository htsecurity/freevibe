/**
 * The chat-only workspace offers no project or file actions (S5-R4-04, web spec §6.3): no "Explícame este
 * proyecto" / "Busca errores" / "Crea AGENTS.md" chips and a placeholder without @archivo. The native dialog
 * is a stub; real hub, scripted model, temp HOME; no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { scripted } from "../helpers/web-hub.js";

let made: ApiRig | undefined;
test.afterEach(async () => {
  await made?.close();
  made = undefined;
});

const hubCard = (page: Page) => page.locator("#hub-cards .pcard");

async function answerHubCard(page: Page, value: string): Promise<void> {
  await expect(hubCard(page).locator(`.pcard-opt[data-value="${value}"]`)).toBeVisible();
  await expect(hubCard(page)).toBeFocused();
  const values = await hubCard(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value")));
  await page.keyboard.press(String(values.indexOf(value) + 1));
}

test("the chat-only workspace shows no file-task chips and no @archivo placeholder (S5-R4-04)", { tag: ["@P109"] }, async ({ page }) => {
  let refused = "";
  made = await apiRig({
    reply: scripted([], "Hola."),
    gateway: { dashboardHtml: undefined },
    plane: {
      picker: { pick: async () => ({ path: refused }) },
      features: () => Promise.resolve({ nativePicker: true, sandboxEngine: "none", webShell: true }),
    },
  });
  refused = await made.folder(".freevibe/rechazada");
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.locator("#pick-choose").click();
  await answerHubCard(page, "stay");
  await answerHubCard(page, "trust");
  await expect(page.locator("#proj-composer")).toHaveAttribute("data-chat-only", "true");
  await expect(page.locator("#proj-empty")).toBeVisible();
  await expect(page.locator("#proj-sugs")).toBeHidden();
  const placeholder = await page.locator("#proj-prompt").getAttribute("placeholder");
  expect(placeholder).not.toContain("@");
  expect(placeholder).not.toContain("/");
});
