/**
 * The status line under the composer shows a provider's first usage meter once it nears its limit (web
 * spec §5.2 status line, P76; the TUI footer's rule in src/app/views/footer.ts: a meter earns a place at
 * ≥ 70 % of its limit, at most two). ALPHA carries a 2 requests/day quota: after one answer (50 %) the
 * line names no meter; after the second (100 %) it names alpha with 2 of 2 peticiones/día (a star marks our own
 * count). Real hub and embedded gateway on a scripted upstream; HOME and FREEVIBE_HOME are a fresh temp
 * folder; no network, no paid call.
 */
import { expect, test } from "@playwright/test";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { quotaSchema, type Catalog } from "../../src/catalog/schema.js";
import type { Runtime } from "../../src/lib/runtime.js";
import { mint } from "../helpers/app-plane.js";
import { chatJson, keysFor, testCatalog, testConfig } from "../helpers/fixtures.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";

const DAILY_LIMIT = 2;

let made: ApiRig | undefined;
test.afterEach(async () => {
  await made?.close();
  made = undefined;
});

/** The fixture catalog with a small daily request quota on ALPHA. */
function quotaCatalog(upstream: string): Catalog {
  const base = testCatalog({ alpha: upstream, beta: "http://127.0.0.1:9/v1" });
  const daily = quotaSchema.parse({
    id: "daily", unit: "requests", limit: DAILY_LIMIT, window: "day", reset: { kind: "calendar", timeZone: "UTC" }, scope: "key", counter: "shared",
    basis: "official-docs", sources: ["https://example.com/limits"], verifiedAt: "2026-12-04", confidence: "high",
  });
  return { ...base, providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, quotas: [daily] } : provider)) };
}

test("the status line shows the first usage meter once a quota is 70 % used, in both languages", { tag: "@P76" }, async ({ page }) => {
  // The gateway factory runs when the project opens, after the rig (and its upstream) exist.
  const holder: { upstream?: string } = {};
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: quotaCatalog(holder.upstream ?? "http://127.0.0.1:9/v1"), config: testConfig(), keys: keysFor("ALPHA_API_KEY") });
  made = await apiRig({
    reply: () => chatJson("Hecho."),
    gateway: { dashboardHtml: undefined },
    hub: { gatewayFactory: () => startEmbeddedGateway({ load: runtime, usagePath: false }) },
  });
  holder.upstream = made.agent.url;
  const pid = await made.openTrusted("proyectos/web");
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  const status = page.locator("#proj-status");
  const prompt = page.locator("#proj-prompt");

  await prompt.fill("primera tarea");
  await prompt.press("Enter");
  await expect(status).toContainText("1 petición");
  await expect(status).not.toContainText("peticiones/día");

  await prompt.fill("segunda tarea");
  await prompt.press("Enter");
  await expect(status).toContainText(`alpha 2*/${DAILY_LIMIT} peticiones/día`);

  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(status).toContainText(`alpha 2*/${DAILY_LIMIT} requests/day`);

  // A fresh load reads the meters from /state (statusWire through the redactor), not from a live frame.
  await page.reload();
  await expect(page.locator("#proj-status")).toContainText(`alpha 2*/${DAILY_LIMIT} requests/day`);
});
