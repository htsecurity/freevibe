/**
 * Onboarding with no keys reaches a working project (web spec §5.7 steps 3–6, P37; J2 of the join): the
 * keyless provider's "Empezar ya" leads to Tu carpeta (the project picker), Explorar opens a folder through
 * the trust card (Confirmar carpeta), and the project home shows its suggestions and answers a task through
 * the keyless provider, with no key sent. Real hub and embedded gateway on a scripted upstream; HOME and
 * FREEVIBE_HOME are a fresh temp folder; no network, no paid call.
 */
import { expect, test } from "@playwright/test";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import type { Catalog } from "../../src/catalog/schema.js";
import type { Runtime } from "../../src/lib/runtime.js";
import type { KeyStore } from "../../src/web/admin.js";
import { mint } from "../helpers/app-plane.js";
import { chatJson, testCatalog, testConfig } from "../helpers/fixtures.js";
import { liveModel } from "../helpers/s7-api.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";

const KEYLESS = "Kilo de prueba";
const ANSWER = "Hola desde el proveedor sin clave.";

let made: ApiRig | undefined;
test.afterEach(async () => {
  await made?.close();
  made = undefined;
});

/** ALPHA and BETA without keys, plus a keyless provider like the bundled Kilo (works with no key). */
function keylessCatalog(upstream: string): Catalog {
  const base = testCatalog({ alpha: upstream, beta: upstream });
  const alpha = base.providers.find((provider) => provider.id === "alpha");
  if (alpha === undefined) throw new Error("fixture without alpha");
  const keyless = { ...alpha, id: "kilo", name: KEYLESS, keyEnv: "KILO_API_KEY", keyOptional: true, rank: 8 };
  return { ...base, providers: [...base.providers, keyless] };
}

const noKeys: KeyStore = {
  save: async () => undefined, remove: async () => ({ removed: [], fromEnv: [] }), saveCustom: async () => undefined, removeCustom: async () => undefined,
  storedNames: () => Promise.resolve(new Set<string>()),
};

test("onboarding with no keys: Empezar ya with the keyless provider, Tu carpeta, Confirmar carpeta, and a working project home", { tag: "@P37" }, async ({ page }) => {
  // The gateway factory runs when the project opens, after the rig (and its upstream) exist.
  const holder: { upstream?: string } = {};
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: keylessCatalog(holder.upstream ?? "http://127.0.0.1:9/v1"), config: testConfig(), keys: {} });
  made = await apiRig({
    reply: () => chatJson(ANSWER),
    gateway: { dashboardHtml: undefined },
    // The keyless provider's model is live and free: the one-model default starts on it (it is on no fixed price list).
    hub: {
      gatewayFactory: () => startEmbeddedGateway({ load: runtime, usagePath: false }),
      discover: async () => [liveModel("kilo/alpha-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, keyState: "keyless" })],
    },
    plane: { admin: { runtime, keyStore: noKeys, shells: () => Promise.resolve([]), ollama: () => Promise.resolve({ running: false, error: "off" }) } },
  });
  holder.upstream = made.agent.url;
  await made.folder("proyectos/tienda", { "README.md": "# tienda\n" });

  // Steps 1–3: a first visit with no keys lands on Bienvenida; the keyless card starts.
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await expect(page).toHaveURL(/#\/bienvenida$/);
  const lang = page.locator("#welcome-lang");
  if (await lang.isVisible()) await lang.getByRole("button", { name: "Español" }).click();
  await page.locator("#welcome-choices").getByRole("button", { name: `Empezar ya con ${KEYLESS}, sin clave` }).click();

  // Step 4, Tu carpeta: the project picker.
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator("#picker")).toBeVisible();
  await page.locator("#pick-browse").click();
  await page.locator(".browse-entry", { hasText: "proyectos" }).click();
  await page.locator(".browse-entry", { hasText: "tienda" }).click();
  await expect(page.locator("#browse-where")).toContainText("tienda");
  await page.locator("#browse-open").click();

  // Step 5, Confirmar carpeta: the trust card.
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeVisible();
  await expect(gate).toBeFocused();
  await page.keyboard.press("1");

  // Step 6: the project home with its suggestions, answering through the keyless provider.
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  await expect(page.locator("#proj-h1")).toHaveText("tienda");
  await expect(page.locator("#proj-sugs .chip").first()).toBeVisible();
  await page.locator("#proj-prompt").fill("¿Qué hay en este proyecto?");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: ANSWER })).toBeVisible();
  const sent = made.agent.requests.filter((request) => request.path.endsWith("/chat/completions"));
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((request) => request.headers["authorization"] === undefined || !String(request.headers["authorization"]).includes("sk-"))).toBe(true);
  expect(String(sent.at(-1)?.body["model"])).toBe("alpha-coder");
});
