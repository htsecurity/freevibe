/**
 * S6-R2-01: «Nueva conversación» (header or sidebar) or a resume, then Enter at once: the message waits for
 * the switch and lands in the conversation that opened, on screen and in its stored file, never in the one
 * just left. Real hub, scripted model, no paid call.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { jsonOf } from "../helpers/raw-http.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const prompt = (page: Page): Locator => page.locator("#proj-prompt");
const userMsgs = (page: Page): Locator => page.locator("#proj-log-col .msg-user");
const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;

/** Every conversation open waits this long for the model list, so the switch is still running when Enter lands. */
const SLOW_OPEN_MS = 400;
const slowly = { hub: { discover: async () => { await new Promise((resolve) => setTimeout(resolve, SLOW_OPEN_MS)); return []; } } };

interface StoredRow { readonly id: string; readonly firstPrompt: string }

async function say(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." }).last()).toBeVisible();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
}

/** The user messages each stored conversation holds, and which one is live. */
async function stored(r: ProjectRig): Promise<{ readonly live: string; readonly users: ReadonlyMap<string, readonly string[]> }> {
  const list = jsonOf(await r.api.send("GET", api(r.pid, "sessions"))).data as readonly StoredRow[];
  const state = jsonOf(await r.api.send("GET", api(r.pid, "state"))).data as { session: { id: string } };
  const pairs = await Promise.all(list.map(async (row): Promise<[string, readonly string[]]> => {
    const read = jsonOf(await r.api.send("GET", api(r.pid, `sessions/${row.id}`))).data as { items?: ReadonlyArray<{ kind: string; text?: string }> };
    return [row.id, (read.items ?? []).filter((entry) => entry.kind === "user").map((entry) => entry.text ?? "")];
  }));
  return { live: state.session.id, users: new Map(pairs) };
}

async function sendAtOnce(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(userMsgs(page).filter({ hasText: text })).toBeVisible();
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." }).last()).toBeVisible();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
}

test("header «Nueva conversación» then Enter at once: the message is on screen and stored in the new conversation", { tag: ["@P16", "@S6-R2-01"] }, async ({ page }) => {
  rig = await projectRig(page, [], slowly);
  // The tablet layout keeps the dedicated header action.
  await page.setViewportSize({width:820,height:980});
  await say(page, "conversación uno");
  await page.locator("#proj-new").click();
  await sendAtOnce(page, "conversación dos");
  await expect(userMsgs(page)).toHaveText(["conversación dos"]);
  const after = await stored(rig);
  expect(after.users.get(after.live)).toEqual(["conversación dos"]);
  const old = [...after.users.entries()].find(([id]) => id !== after.live);
  expect(old?.[1]).toEqual(["conversación uno"]);
});

test("sidebar «Nueva conversación» then Enter at once: the new conversation is listed with the message", { tag: ["@P16", "@S6-R2-01"] }, async ({ page }) => {
  rig = await projectRig(page, [], slowly);
  await say(page, "primera");
  await page.locator(`#projects .proj-item[data-pid="${rig.pid}"] .proj-new`).click();
  await sendAtOnce(page, "segunda");
  const rows = page.locator(`#projects .proj-item[data-pid="${rig.pid}"] .side-session`);
  await expect(rows.filter({ hasText: "segunda" })).toHaveAttribute("aria-current", "true");
  await expect(rows.filter({ hasText: "primera" })).not.toHaveAttribute("aria-current", "true");
  const after = await stored(rig);
  expect(after.users.get(after.live)).toEqual(["segunda"]);
});

test("a resume and an input sent together: the input runs in the resumed conversation", { tag: ["@P17", "@S6-R2-01"] }, async ({ page }) => {
  rig = await projectRig(page, [], slowly);
  await say(page, "conversación uno");
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="new"]').click();
  await expect(userMsgs(page)).toHaveCount(0);
  await say(page, "conversación dos");
  const before = await stored(rig);
  const older = [...before.users.entries()].find(([id]) => id !== before.live)?.[0] ?? "";
  // The input leaves 50 ms after the resume (another tab, a phone), while the conversation is still opening.
  const resuming = rig.api.send("POST", api(rig.pid, "resume"), { sessionId: older });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const sent = await rig.api.send("POST", api(rig.pid, "input"), { text: "otra más", clientMsgId: "race-1" });
  expect(sent.status).toBe(202);
  const resumed = await resuming;
  expect(jsonOf(resumed).data).toMatchObject({ status: "resumed" });
  await expect(userMsgs(page).filter({ hasText: "otra más" })).toBeVisible();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
  const after = await stored(rig);
  expect(after.live).toBe(older);
  expect(after.users.get(older)).toEqual(["conversación uno", "otra más"]);
  expect(after.users.get(before.live)).toEqual(["conversación dos"]);
});
