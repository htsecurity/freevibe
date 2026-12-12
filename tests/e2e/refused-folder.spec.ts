/**
 * A refused folder in the browser (web spec §6.2, §6.3, §11 S5 E2E, P109): "Elegir carpeta…" returns a
 * folder freevibe will not work in, the refused card offers "Continuar en modo solo chat", and the
 * chat-only workspace opens with no file controls and the "Solo chat" header; a message still gets its
 * answer. The native dialog is a stub; real hub, scripted model, temp HOME; no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { FREE } from "../helpers/s7-api.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { scripted } from "../helpers/web-hub.js";

let made: ApiRig | undefined;
test.afterEach(async () => {
  await made?.close();
  made = undefined;
});

const hubCard = (page: Page) => page.locator("#hub-cards .pcard");

/** Presses the number of the hub card's option whose value is `value`. */
async function answerHubCard(page: Page, value: string): Promise<void> {
  await expect(hubCard(page)).toBeFocused();
  const values = await hubCard(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value")));
  const index = values.indexOf(value);
  if (index < 0) throw new Error(`no option ${value} in ${values.join(", ")}`);
  await page.keyboard.press(String(index + 1));
}

test("a refused folder continues as a chat-only workspace without file controls", { tag: ["@P109", "@P11"] }, async ({ page }) => {
  let refused = "";
  made = await apiRig({
    reply: scripted([], "Hola desde el modo solo chat."),
    gateway: { dashboardHtml: undefined },
    // A live free model: the chat-only workspace starts on it (the one-model default).
    hub: { discover: async () => [FREE] },
    plane: {
      picker: { pick: async () => ({ path: refused }) },
      features: () => Promise.resolve({ nativePicker: true, sandboxEngine: "none", webShell: true }),
    },
  });
  // Inside the freevibe home: inspectFolder refuses it, as the TUI does.
  refused = await made.folder(".freevibe/rechazada");
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });

  await page.locator("#pick-choose").click();
  await expect(hubCard(page)).toContainText("solo chat");
  await answerHubCard(page, "stay");
  // The next card replaces this one: wait for its trust option before pressing a number.
  await expect(hubCard(page).locator('.pcard-opt[data-value="trust"]')).toBeVisible();
  await answerHubCard(page, "trust");

  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  await expect(page.locator("#proj-path")).toHaveText("Solo chat · sin acceso a tus archivos");
  await expect(page.locator("#proj-composer")).toHaveAttribute("data-chat-only", "true");
  await expect(page.locator("#proj-attach")).toBeHidden();
  await expect(page.locator("#ctl-where")).toBeHidden();
  await expect(page.locator("#proj-banner")).toBeVisible();

  await page.locator("#proj-prompt").fill("@");
  await page.waitForTimeout(300);
  await expect(page.locator("#proj-files")).toBeHidden();
  await page.locator("#proj-prompt").fill("hola");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator(".msg-ai").last()).toContainText("Hola desde el modo solo chat.");
  const pid = new URL(page.url()).hash.split("/")[2] ?? "";
  const files = await made.send("POST", `/app/api/projects/${pid}/files`, { text: "@", cursor: 1 });
  expect(files.status).toBe(409);
  expect(new URL(page.url()).hash).not.toContain("freevibe");
});
