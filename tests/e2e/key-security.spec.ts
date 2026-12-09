/**
 * T-KEY-PM and the browser half of T-SEC-KEY (web spec §9.2, D19, SC-12): the Conectar dialog's key field
 * is a masked text input outside any <form>, with autofill and password-manager hints off, so no browser
 * offers to save it; it is emptied on submit and on close, and the key never lands in the page, the log or
 * the audit file. Whether a browser's own save-password bubble stays away is [U]: Playwright cannot see
 * browser chrome, so this checks the markup that keeps it away.
 */
import { expect, test, type Page } from "@playwright/test";
import type { FetchLike } from "../../src/gateway/upstream.js";
import type { Runtime } from "../../src/lib/runtime.js";
import type { KeyStore } from "../../src/web/admin.js";
import { adminCatalog } from "../helpers/admin-plane.js";
import { keysFor, testConfig } from "../helpers/fixtures.js";
import { signInPage, startApp, type AppRig } from "./harness.js";

const GOOD = "fvtest-e2e-GOOD-key-0123456789abcdef";
const BAD = "fvtest-e2e-BAD-key-0123456789abcdef";

let rig: AppRig | undefined;
let saved: string[] = [];

/** The provider answers 200 for GOOD and 401 (echoing the key) for anything else. */
const fetchImpl: FetchLike = async (_url, init) => {
  const auth = new Headers(init.headers).get("authorization") ?? "";
  if (auth.endsWith(GOOD)) return new Response(JSON.stringify({ data: { limit: null, usage: 0, is_free_tier: true } }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response(`{"error":{"message":"invalid key ${auth}"}}`, { status: 401 });
};

test.beforeEach(async () => {
  saved = [];
  const keyStore: KeyStore = {
    save: async (provider) => void (saved = [...saved, provider.id]),
    remove: async () => ({ removed: [], fromEnv: [] }),
    saveCustom: async () => undefined,
    removeCustom: async () => undefined,
    storedNames: () => Promise.resolve(new Set(["ALPHA_API_KEY"])),
  };
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: adminCatalog(), config: testConfig(), keys: keysFor("ALPHA_API_KEY") });
  rig = await startApp({ admin: { runtime, keyStore, fetchImpl, shells: () => Promise.resolve([]) } });
});
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function openDialog(page: Page, target: AppRig): Promise<void> {
  await signInPage(page, target, "#/proveedores");
  await connectBeta(page);
  await expect(page.locator("#key-dialog")).toBeVisible();
}

/** BETA has no key in this rig, so its row offers Conectar. */
const connectBeta = (page: Page): Promise<void> =>
  page.locator("#providers li", { has: page.getByRole("heading", { name: "BETA" }) }).getByRole("button", { name: /^(Conectar|Connect)$/ }).click();

test("T-KEY-PM: the key field is a masked text input outside any form, with manager hints off", async ({ page, browserName }) => {
  const target = rig as AppRig;
  await openDialog(page, target);
  const field = page.locator("#kd-key");
  await expect(field).toHaveAttribute("type", "text");
  await expect(field).toHaveAttribute("autocomplete", "off");
  await expect(field).toHaveAttribute("data-1p-ignore", "");
  await expect(field).toHaveAttribute("data-lpignore", "true");
  // S7's cost forms (cap, goal) live elsewhere on the page; the key field itself is in no form (§13 join).
  expect(await field.evaluate((node) => node.closest("form") === null)).toBe(true);
  expect(await page.locator('input[type="password"]').count()).toBe(0);
  if (browserName !== "firefox") expect(await field.evaluate((node) => getComputedStyle(node).getPropertyValue("-webkit-text-security"))).toBe("disc");
});

test("T-SEC-KEY: a rejected key is cleared, counted, and never shown; a good one is saved", async ({ page }) => {
  const target = rig as AppRig;
  await openDialog(page, target);
  await page.locator("#kd-key").fill(BAD);
  await page.locator("#kd-save").click();
  await expect(page.locator("#kd-error")).toBeVisible();
  await expect(page.locator("#kd-status")).toContainText(/2/);
  await expect(page.locator("#kd-key")).toHaveValue("");
  expect(await page.content()).not.toContain(BAD);
  await page.locator("#kd-key").fill(GOOD);
  await page.locator("#kd-save").click();
  await expect(page.locator("#key-dialog")).toBeHidden();
  await expect(page.locator("#prov-note")).toBeVisible();
  expect(saved).toEqual(["beta"]);
  const html = await page.content();
  for (const text of [html, target.logs.join("\n"), target.auditLines().join("\n")]) {
    expect(text).not.toContain(GOOD);
    expect(text).not.toContain(BAD);
  }
});

test("closing the dialog empties the field", async ({ page }) => {
  const target = rig as AppRig;
  await openDialog(page, target);
  await page.locator("#kd-key").fill(GOOD);
  await page.keyboard.press("Escape");
  await expect(page.locator("#key-dialog")).toBeHidden();
  await connectBeta(page);
  await expect(page.locator("#kd-key")).toHaveValue("");
  expect(saved).toEqual([]);
});

// "Conectar OpenRouter y activar" (the consentId from S7's picker consumed by this key route) is
// tests/e2e/connect-activate.spec.ts, with the serve wiring in tests/web-api-connect-join.test.ts.
// Onboarding with the keyless provider reaching a working project is tests/e2e/onboarding-keyless.spec.ts.
// The S8 ops rows typed in an open project (/herramientas against the TUI's rows, /uso, /doctor, /privacidad,
// /setup) are tests/e2e/ops-commands.spec.ts.
