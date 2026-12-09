/**
 * Secret greps over everything the harness recorded (web spec §11 seams, SC-1, SC-3, D13, F18): every
 * browser request and response (URLs, headers, bodies), the gateway and plane logs, the audit file and the
 * requests the scripted upstream got. A full S4 session runs first: sign-in through the CLI flow, Chat
 * rápido, Comparar, every page, Mostrar on Herramientas and logout.
 */
import { expect, test, type Page } from "@playwright/test";
import { launchWithCli, recordTraffic, startApp, type AppRig, type Traffic } from "./harness.js";

async function fullSession(page: Page, rig: AppRig): Promise<string> {
  const launch = await launchWithCli(rig, "open");
  const url = launch.url ?? "";
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  await page.goto(`${rig.origin}/#/chat`);
  await page.locator("#prompt").fill("hola secreto");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toHaveText("Respuesta de alpha-coder a: hola secreto");
  await page.goto(`${rig.origin}/#/comparar`);
  const direct = await page.locator("#cmp-1 option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter((value) => !value.startsWith("freevibe/")));
  await page.locator("#cmp-1").selectOption(direct[0] ?? "");
  await page.locator("#prompt").fill("compara");
  await page.locator("#send").click();
  await expect(page.locator("#panes .pane .rich").nth(1)).toContainText("compara");
  for (const hash of ["#/proveedores", "#/ajustes/general", "#/ajustes/modelos", "#/ajustes/sistema"]) await page.goto(`${rig.origin}/${hash}`);
  await page.goto(`${rig.origin}/#/ajustes/herramientas`);
  await page.getByRole("button", { name: "Mostrar" }).click();
  await expect(page.locator("#apikey")).toHaveText(rig.secrets.gatewayToken);
  // F11: rotate the key, then use the new one (Mostrar and Chat rápido), so the grep covers both keys.
  await page.goto(`${rig.origin}/#/ajustes/sistema`);
  await page.getByRole("button", { name: "Cambiar la clave del gateway" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sí" }).click();
  await expect(page.locator("#rotate-note")).toContainText("Clave cambiada");
  await page.goto(`${rig.origin}/#/ajustes/herramientas`);
  await page.getByRole("button", { name: "Mostrar" }).click();
  await expect(page.locator("#apikey")).toHaveText(rig.currentGatewayToken());
  await page.goto(`${rig.origin}/#/chat`);
  await page.locator("#prompt").fill("tras rotar");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toHaveText("Respuesta de alpha-coder a: tras rotar");
  await page.goto(`${rig.origin}/#/ajustes/sistema`);
  await page.getByRole("button", { name: "Cerrar sesión del panel" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
  return new URL(url).hash.slice(3);
}

/** Where the gateway token may legitimately travel: the token route's answer and the bearer header of the gateway's own `/v1` and `/api` routes. */
function tokenPlaces(traffic: Traffic, token: string): readonly string[] {
  return traffic.find(token).filter((place) => !/^response body of POST \/app\/api\/tools\/connection\/token$/.test(place) && !/^request header authorization of (GET|POST) \/(v1|api)\//.test(place));
}

test.describe("secret greps over the recorded traffic", () => {
  let rig: AppRig;
  test.beforeAll(async () => {
    rig = await startApp();
  });
  test.afterAll(async () => {
    await rig.close();
  });

  test("no secret leaves its place across a full S4 session", async ({ page }) => {
    const traffic = recordTraffic(page.context(), rig);
    const code = await fullSession(page, rig);
    await traffic.settle();
    // The record is not empty (a grep over nothing proves nothing).
    expect(traffic.entries().filter((entry) => entry.source === "browser").length).toBeGreaterThan(20);
    // The streamed answers were read (SSE bodies), and the upstream saw the prompt.
    expect(traffic.find("alpha-coder")).toContain("response body of POST /v1/chat/completions");
    expect(traffic.find("hola secreto")).toContain("upstream body");
    expect(traffic.find("auth.exchange").length).toBeGreaterThan(0);

    // The mint secret and the provider keys never reach the browser, a log or the audit file.
    expect(traffic.find(rig.secrets.mintSecret)).toEqual([]);
    for (const key of rig.secrets.providerKeys) expect(traffic.find(key).filter((place) => !place.startsWith("upstream "))).toEqual([]);
    // The launch code only travels in the exchange body: never in a URL, a Referer, a log or a response.
    expect(traffic.find(code)).toEqual(["request body of POST /app/auth/exchange"]);
    // The app token: in the exchange answer and the x-fv-app header only.
    const appTokens = traffic.appTokens();
    expect(appTokens.length).toBe(1);
    for (const token of appTokens) expect(traffic.find(token).filter((place) => place !== "response body of POST /app/auth/exchange" && !place.startsWith("request header x-fv-app of "))).toEqual([]);
    // The gateway token (D13), before and after the rotation (F11): never in the page, a URL, a log or the audit file.
    const rotated = rig.currentGatewayToken();
    expect(rotated).not.toBe(rig.secrets.gatewayToken);
    for (const token of [rig.secrets.gatewayToken, rotated]) {
      expect(tokenPlaces(traffic, token)).toEqual([]);
      expect(traffic.find(token).some((place) => place.startsWith("request header authorization of POST /v1/"))).toBe(true);
    }
    expect(traffic.find("token.rotate").length).toBeGreaterThan(0);
  });
});

test("positive control: with the D13 opt-in the grep finds the gateway token in the page", async ({ page }) => {
  const rig = await startApp({ config: { dashboardTokenInPage: true } });
  try {
    const traffic = recordTraffic(page.context(), rig);
    await page.goto(`${rig.origin}/#/entrar`);
    await expect(page.locator("#code-input")).toBeVisible();
    await traffic.settle();
    expect(tokenPlaces(traffic, rig.secrets.gatewayToken)).toContain("response body of GET /");
  } finally {
    await rig.close();
  }
});
