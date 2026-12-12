/**
 * S7-R4-01 in the browser: with no free coder at all (only a paid-tier provider keyed, no live data), the
 * Roles coder row names what the session runs, «Automático», with the TUI's «automático (gratis sin tope)»
 * note, never «sin modelo» or the held-back paid coder. Closed ports, temp HOME; no paid call.
 */
import { expect, test } from "@playwright/test";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { keysFor, testCatalog, testConfig } from "../helpers/fixtures.js";
import { updateAppState } from "../../src/app/app-state.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const CLOSED = "http://127.0.0.1:9/v1";

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

function paidOnlyCatalog(): ReturnType<typeof testCatalog> {
  const base = testCatalog({ alpha: CLOSED, beta: CLOSED });
  return { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, tier: "paid" as const, billing: "possible" as const } : p)) };
}

test("no free coder: the Roles coder row reads «Automático · automático (gratis sin tope)» (S7-R4-01)", { tag: "@P30" }, async ({ page }) => {
  rig = await projectRig(page, [], {
    // The team's automatic coder row (with the team off every role is the one session model).
    beforeOpen: () => updateAppState((state) => ({ ...state, modelTeam: true })),
    hub: { discover: async () => [], gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: paidOnlyCatalog(), keys: keysFor("ALPHA_API_KEY") }), usagePath: false }) },
  });
  await page.goto(`${rig.origin}/#/ajustes/modelos`);
  const coder = page.locator('.role-row[data-role="coder"] .role-model');
  await expect(coder).toHaveText("Automático · automático (gratis sin tope)");
});
