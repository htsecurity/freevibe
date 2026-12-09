/**
 * The pending security kinds drawn in the browser (web spec §3.4, §11 S9 security), real hub on embedded
 * gateways, scripted model, temp HOME, no paid call; every command card is answered No, so nothing runs:
 *  - T-PEND-7: Full on the host asks with `consent/full-mode`, and the page shows exactly the lines of the
 *    shared `fullModeCard()` the TUI draws (tests/controller-card-prompt.test.ts), Esc = Cancelar;
 *  - T-PEND-6: in Full, one command per hidden-code class and per unsafe safe-task flag value
 *    (tests/helpers/full-mode-classes.ts) each opens a command card in the page; hidden code offers no
 *    session option; a command known to be local runs there with no card (the control);
 *  - T-PEND-2: Auto on the host, the AI writes a file, then `npm test` shows the dirty card in the page.
 * The Modo menu is S6's, so the mode is set on the live service in-process (tests/e2e/live-service.ts).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fullModeCard } from "../../src/agent/service/cards.js";
import { AFTER_CHANGES_COPY } from "../../src/agent/service/copy.js";
import { FULL_MODE_CASES, FULL_MODE_CONTROL } from "../helpers/full-mode-classes.js";
import { E2E_CLIENT, liveService } from "./live-service.js";
import { chatJson } from "../helpers/fixtures.js";
import { toolCall, type Reply, type ToolSpec } from "../helpers/web-hub.js";
import { projectRig } from "./project-rig.js";

/** Past the 1.5 s typing pause, so a card opens armed for a user who stopped typing. */
const PAST_TYPING_PAUSE_MS = 1_700;
/** Past the 250 ms key guard of a permission card. */
const PAST_GUARD_MS = 400;
/** Eighteen command cards in one turn on a machine running other slices' suites. */
const TABLE_TIMEOUT_MS = 120_000;

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const card = (page: Page) => page.locator("#proj-cards .pcard");

/** "No" on a command card is Esc (the card lists only the other options, as the TUI does). */
async function refuse(page: Page): Promise<void> {
  await page.waitForTimeout(PAST_GUARD_MS);
  await card(page).focus();
  await page.keyboard.press("Escape");
}

/** The model makes `call` when the turn's user message is the last one, and otherwise ends the turn. */
function onceThisTurn(call: ToolSpec): Reply {
  return (body) => (body.messages.at(-1)?.role === "user" ? toolCall("row", call) : chatJson("Hecho."));
}

async function answer(page: Page, value: string): Promise<void> {
  await page.waitForTimeout(PAST_GUARD_MS);
  await card(page).locator(`.pcard-opt[data-value="${value}"]`).click();
}

test("Full on the host asks with the shared consent card, then every hidden-code class and unsafe flag asks with its reason @P54", async ({ page }) => {
  test.setTimeout(TABLE_TIMEOUT_MS);
  const rig = await projectRig(page, []);
  closers.push(rig.close);

  // T-PEND-7: the consent card is fullModeCard(), line for line, Esc = Cancelar.
  const consent = fullModeCard();
  const asked = await liveService(rig).setMode("full", E2E_CLIENT);
  expect(asked.status).toBe("awaiting-consent");
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(consent.title.es);
  for (const line of consent.body) await expect(card(page)).toContainText(line.es);
  const values = await card(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value")));
  expect(values).toEqual(consent.options.map((option) => option.value));
  expect(consent.cancelValue).toBe("cancel");
  const accept = consent.options.find((option) => option.value !== consent.cancelValue);
  if (accept === undefined) throw new Error("no accept option");
  await answer(page, accept.value);
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator("#ctl-mode-value")).toHaveText(/completo/iu);

  // T-PEND-6: every command asks in Full. "No" stops its turn, so each row is a turn of its own, sent the
  // way the composer sends it (no typing in the page, so each card opens armed).
  for (const [index, { command, hidden, reason }] of FULL_MODE_CASES.entries()) {
    // The stopped turn has ended on the server too (a line sent while it ends would wait in the queue).
    await expect.poll(() => rig.api.plane.plane.hub.live(rig.pid)?.idle()).toBe(true);
    rig.api.setReply(onceThisTurn({ name: "run_command", args: { command } }));
    const sent = await rig.api.send("POST", `/app/api/projects/${rig.pid}/input`, { text: `fila ${index + 1}`, clientMsgId: `row${index}` });
    expect(sent.status).toBe(202);
    await expect(card(page).locator("code").first()).toHaveText(command.replace(/\n/gu, "⟨U+000A⟩"));
    // T-PEND-6 per class (S9a-R1-06): the card names its class's reason.
    await expect(card(page)).toContainText(reason);
    if (hidden) await expect(card(page).locator('.pcard-opt[data-value="allow-session"]')).toHaveCount(0);
    await refuse(page);
    await expect(page.locator(".msg.tool .tool-decision")).toHaveCount(index + 1);
    await expect(page.locator(".turn-summary")).toHaveCount(index + 1);
    await expect(card(page)).toBeHidden();
  }
  await expect(page.locator(".msg.tool .tool-decision")).toHaveText(FULL_MODE_CASES.map(() => "Rechazado"));

  // The control: a command known to be local runs in Full with no card, so the rows above asked for their
  // class, not because this rig asks for everything.
  await writeFile(join(rig.api.home, "proyectos/web/notas.txt"), "uno\ndos\n");
  await expect.poll(() => rig.api.plane.plane.hub.live(rig.pid)?.idle()).toBe(true);
  rig.api.setReply(onceThisTurn({ name: "run_command", args: { command: FULL_MODE_CONTROL } }));
  expect((await rig.api.send("POST", `/app/api/projects/${rig.pid}/input`, { text: "control", clientMsgId: "control" })).status).toBe(202);
  await expect(page.locator(".turn-summary")).toHaveCount(FULL_MODE_CASES.length + 1);
  await expect(page.locator(".msg.tool").last()).toContainText(FULL_MODE_CONTROL);
  await expect(page.locator(".msg.tool").last()).toContainText("salida 0");
  expect(rig.answers).toHaveLength(FULL_MODE_CASES.length + 1);
});

test("Auto on the host: after the AI writes, npm test shows the dirty card", async ({ page }) => {
  const rig = await projectRig(page, [
    { name: "write_file", args: { path: "nuevo.ts", content: "export const nuevo = 1;\n" } },
    { name: "run_command", args: { command: "npm test" } },
  ]);
  closers.push(rig.close);
  expect(await liveService(rig).setMode("auto", E2E_CLIENT)).toEqual({ status: "applied" });
  await page.locator("#proj-prompt").fill("escribe y pasa los tests");
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  rig.release();
  await expect(card(page)).toContainText(AFTER_CHANGES_COPY.title.es);
  await expect(card(page)).toContainText("npm test");
  await answer(page, "deny");
  await expect(page.locator(".turn-summary")).toBeVisible();
  await expect(card(page)).toBeHidden();
});

test("a command with a bidi character shows it spelled out on its card, as the card's own text promises (S9a-R2-04, SC-9)", async ({ page }) => {
  const command = "cat notas.txt #‮ txt.sh && rm -rf ~";
  const rig = await projectRig(page, [{ name: "run_command", args: { command } }]);
  closers.push(rig.close);
  await page.locator("#proj-prompt").fill("ejecuta");
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator("code").first()).toHaveText("cat notas.txt #⟨U+202E⟩ txt.sh && rm -rf ~");
  await expect(card(page)).toContainText("⟨U+…⟩");
  await refuse(page);
  await expect(page.locator(".turn-summary")).toBeVisible();
});

test("a file card with bidi characters in its diff shows them spelled out, as the card's own text promises (S9B-R2-03, SC-9)", async ({ page }) => {
  const content = "export const isAdmin = \"user\u202E \u2066// check later\u2069 \u2066\";\n";
  const rig = await projectRig(page, [{ name: "write_file", args: { path: "nuevo.ts", content } }]);
  closers.push(rig.close);
  await page.locator("#proj-prompt").fill("escribe");
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toContainText("CARACTERES INVISIBLES");
  await expect(card(page)).toContainText("⟨U+…⟩");
  await expect(card(page).locator(".diff-text").first()).toHaveText('export const isAdmin = "user⟨U+202E⟩ ⟨U+2066⟩// check later⟨U+2069⟩ ⟨U+2066⟩";');
  await answer(page, "deny-tell");
});
