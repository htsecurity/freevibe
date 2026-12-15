/**
 * T-WEB-TYPEAHEAD (web spec §5.4, F3): a card that opens while the user types does not take the keys meant
 * for the message. Typed Enter queues the message, typed digits stay text, the first arrow arms only after
 * the typing guard, paste unarms, a mouse that never moved after arming cannot answer, a restored card and
 * a window that regains focus get the guard again, and opening the whole change arms the card. Plus the
 * owner rule (§12): the four controls show live values from /state. Real hub, scripted model, no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { projectRig, type ProjectRig } from "./project-rig.js";

const WRITE = { name: "write_file", args: { path: "hola.txt", content: "hola\n" } };
const WRITE_TWO = { name: "write_file", args: { path: "dos.txt", content: "dos\n" } };
const LONG = { name: "write_file", args: { path: "largo.txt", content: Array.from({ length: 2_100 }, (_, index) => `línea ${index}`).join("\n") } };
/** Past the 250 ms key guard of a permission card. */
const PAST_GUARD_MS = 400;
/** Past the 250 ms guard but inside the 1 s one. */
const INSIDE_LONG_GUARD_MS = 550;
/** Past the 1 s guard of a card that opened while typing, or was restored. */
const PAST_TYPING_GUARD_MS = 1_200;
/** Past the 1.5 s typing pause: the user has stopped typing when the card opens. */
const PAST_TYPING_PAUSE_MS = 1_700;

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const card = (page: Page) => page.locator("#proj-cards .pcard");
const prompt = (page: Page) => page.locator("#proj-prompt");

async function sendTask(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(page.locator(".msg-user .bubble").filter({ hasText: text })).toBeVisible();
}

/** Presses `key` on the card in the same task that sees it appear (inside any guard). */
async function keyWhenCardAppears(page: Page, key: string): Promise<void> {
  await page.evaluate((pressed) => {
    const region = document.getElementById("proj-cards");
    if (region === null) return;
    const observer = new MutationObserver(() => {
      const node = region.querySelector(".pcard");
      if (node === null) return;
      observer.disconnect();
      node.dispatchEvent(new KeyboardEvent("keydown", { key: pressed, bubbles: true, cancelable: true }));
    });
    observer.observe(region, { childList: true, subtree: true });
  }, key);
}

test("the four controls show live values from the session (owner rule §12)", async ({ page }) => {
  rig = await projectRig(page, []);
  await expect(page.locator("#ctl-mode-value")).toHaveText("Preguntar");
  await expect(page.locator("#ctl-where-value")).toHaveText("Tu ordenador · sin aislamiento");
  await expect(page.locator("#ctl-model-value")).not.toHaveText("");
  await expect(page.locator("#ctl-effort-value")).not.toHaveText("");
  // S6: Modo is a live menu; S7: Esfuerzo is one too, and Modelo opens the model picker (§13 join).
  await expect(page.locator("#ctl-mode")).toHaveAttribute("aria-haspopup", "menu");
  await expect(page.locator("#ctl-effort")).toHaveAttribute("aria-haspopup", "menu");
  await expect(page.locator("#ctl-model")).toHaveAttribute("aria-haspopup", "dialog");
  await sendTask(page, "hola");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
});

test("typed Enter and digits stay with the message; the first arrow waits out the typing guard", { tag: ["@P06", "@P08", "@P108"] }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await sendTask(page, "crea hola.txt");
  await expect(prompt(page)).toHaveAttribute("placeholder", /Esc para parar/u);
  await prompt(page).pressSequentially("y luego", { delay: 20 });
  rig.release();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  await expect(prompt(page)).toBeFocused();
  await expect(prompt(page)).toHaveAttribute("placeholder", /cola/u);
  await expect(prompt(page)).not.toHaveAttribute("placeholder", /Esc para parar/u);
  await expect(page.locator("#proj-composer")).not.toContainText("Esc para parar");
  await expect(card(page)).toContainText("Esc para rechazar");
  await page.waitForTimeout(INSIDE_LONG_GUARD_MS);
  await prompt(page).press("ArrowDown");
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  await prompt(page).press("2");
  await prompt(page).press("Enter");
  await expect(page.locator("#proj-queue-list .queue-item")).toHaveCount(1);
  await expect(page.locator("#proj-queue-list")).toContainText("y luego2");
  await page.waitForTimeout(PAST_TYPING_GUARD_MS);
  await prompt(page).press("ArrowDown");
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  expect(rig.answers).toHaveLength(0);
  await page.locator("#proj-queue-list .queue-del").click();
  await expect(page.locator("#proj-queue")).toBeHidden();
  await prompt(page).press("Escape");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers.map((request) => request.postDataJSON() as unknown)).toEqual([{ value: "deny" }]);
  await expect(page.locator(".tool-decision")).toHaveText("Rechazado");
});

test("when nobody types, the card takes focus and answers a digit after its guard, not inside it", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE, WRITE_TWO]);
  await sendTask(page, "crea dos archivos");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  await keyWhenCardAppears(page, "1");
  rig.release();
  await expect(card(page)).toBeFocused();
  // The ignored key counts as typing; wait out the pause so the next card opens for a user who stopped.
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  expect(rig.answers).toHaveLength(0);
  await page.keyboard.press("1");
  await expect(page.locator(".tool-decision").first()).toHaveText("Aprobado por ti");
  // The key that answered the first card neither answers nor disarms the next one.
  await keyWhenCardAppears(page, "1");
  rig.release();
  await expect(card(page)).toBeFocused();
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  await page.waitForTimeout(PAST_GUARD_MS);
  expect(rig.answers).toHaveLength(1);
  await page.keyboard.press("1");
  await expect(page.locator(".tool-decision")).toHaveCount(2);
  expect(rig.answers).toHaveLength(2);
});

test("paste unarms, and a mouse that has not moved since arming cannot answer", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await sendTask(page, "crea hola.txt");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  await page.keyboard.press("ArrowDown");
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  await card(page).evaluate((node) => node.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true })));
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  await page.keyboard.press("ArrowDown");
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  const option = card(page).locator(".pcard-opt").first();
  const box = await option.boundingBox();
  if (box === null) throw new Error("no option box");
  // A press with no move since the card armed: the pointer was already resting there.
  await option.dispatchEvent("pointerdown", { pointerType: "mouse" });
  await option.dispatchEvent("click", { detail: 1 });
  expect(rig.answers).toHaveLength(0);
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.move(box.x + 10, box.y + box.height / 2, { steps: 3 });
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers).toHaveLength(1);
});

test("a window that regains focus and a restored card get the guard again", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await sendTask(page, "crea hola.txt");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  await card(page).evaluate((node) => {
    window.dispatchEvent(new Event("focus"));
    node.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true }));
  });
  expect(rig.answers).toHaveLength(0);
  await page.reload();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(INSIDE_LONG_GUARD_MS);
  await page.keyboard.press("1");
  await page.waitForTimeout(PAST_GUARD_MS);
  expect(rig.answers).toHaveLength(0);
  await page.waitForTimeout(PAST_TYPING_GUARD_MS);
  await card(page).focus();
  await page.keyboard.press("1");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers).toHaveLength(1);
});

test("a cut diff hides the session option until the whole change is open, and opening it arms the card", { tag: "@P46" }, async ({ page }) => {
  rig = await projectRig(page, [LONG]);
  await sendTask(page, "crea largo.txt");
  rig.release();
  await expect(card(page).locator(".pcard-partial")).toBeVisible();
  const before = await card(page).locator(".pcard-opt").count();
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  await card(page).locator("[data-full-diff]").click();
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  await expect(card(page).locator(".pcard-opt")).toHaveCount(before + 1);
  expect(rig.answers).toHaveLength(0);
});

test("text typed into a card that leaves it open still guards the next one", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE, WRITE_TWO]);
  await sendTask(page, "crea dos archivos");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  await page.keyboard.type("abc");
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  expect(rig.answers).toHaveLength(0);
  // A deliberate arrow and Enter answer it; the typed text still counts as typing for the next card.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator(".tool-decision").first()).toHaveText("Aprobado por ti");
  rig.release();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  await page.waitForTimeout(PAST_GUARD_MS);
  await page.keyboard.press("1");
  expect(rig.answers).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers.map((request) => (request.postDataJSON() as { value: string }).value)).toEqual(["allow", "deny"]);
});

test("Ctrl+N and Ctrl+P move the highlight like ↓ and ↑, and Enter answers the highlighted option", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await sendTask(page, "crea hola.txt");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  const current = card(page).locator(".pcard-opt[aria-current='true']");
  const first = await current.getAttribute("data-value");
  await page.keyboard.press("Control+n");
  await expect(current).not.toHaveAttribute("data-value", first ?? "");
  const second = await current.getAttribute("data-value");
  await page.keyboard.press("Control+p");
  await expect(current).toHaveAttribute("data-value", first ?? "");
  await page.keyboard.press("ArrowDown");
  await expect(current).toHaveAttribute("data-value", second ?? "");
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers.map((request) => (request.postDataJSON() as { value: string }).value)).toEqual([second]);
});

/** Tabs until the focused element is the card option `value`; fails after `limit` presses. */
async function tabToOption(page: Page, value: string, limit = 8): Promise<void> {
  for (let presses = 0; presses < limit; presses += 1) {
    const focused = await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.value : undefined));
    if (focused === value) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`option ${value} never took focus`);
}

test("Enter on a Tab-focused option answers that option, not the highlighted one (§5.4 rule 5)", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await sendTask(page, "crea hola.txt");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  const highlighted = await card(page).locator(".pcard-opt[aria-current='true']").getAttribute("data-value");
  const last = card(page).locator(".pcard-opt").last();
  const lastValue = (await last.getAttribute("data-value")) ?? "";
  expect(lastValue).not.toBe(highlighted);
  await tabToOption(page, lastValue);
  await page.keyboard.press("Enter");
  // «No, y explicarle» asks for its note first; nothing was answered with the highlighted option.
  const note = card(page).locator(".pcard-note");
  await expect(note).toBeFocused();
  expect(rig.answers).toHaveLength(0);
  await note.fill("usa otro nombre");
  await note.press("Enter");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers.map((request) => request.postDataJSON() as unknown)).toEqual([{ value: lastValue, note: "usa otro nombre" }]);
});

test("Enter on a focused option of an unarmed card answers nothing; Enter on «ver el cambio entero» opens it", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [LONG]);
  await sendTask(page, "crea largo.txt");
  // The user is still typing when the card opens (a text in the box, not only the typing pause, which a
  // slow run under load can outlast): it opens unarmed.
  await prompt(page).pressSequentially("y");
  rig.release();
  await expect(card(page).locator(".pcard-partial")).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-armed", "false");
  await page.waitForTimeout(PAST_TYPING_GUARD_MS);
  await card(page).locator(".pcard-opt").first().focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(PAST_GUARD_MS);
  expect(rig.answers).toHaveLength(0);
  const before = await card(page).locator(".pcard-opt").count();
  await card(page).locator("[data-full-diff]").focus();
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  await expect(card(page).locator(".pcard-opt")).toHaveCount(before + 1);
  expect(rig.answers).toHaveLength(0);
});

/** The focused element's option value, or its tag when it is not an option inside the card. */
async function focusedInCard(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const inCard = active !== null && document.querySelector("#proj-cards .pcard")?.contains(active) === true;
    if (!inCard) return `outside:${active?.tagName ?? "none"}`;
    return active instanceof HTMLElement ? (active.dataset.value ?? active.className) : "unknown";
  });
}

test("after Tab to an option, ↑↓ keep focus on the highlighted option; Enter and digits still answer (S5-R2-02)", { tag: "@P108" }, async ({ page }) => {
  rig = await projectRig(page, [WRITE, WRITE_TWO]);
  await sendTask(page, "crea hola.txt y dos.txt");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  const values = await card(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => (node instanceof HTMLElement ? node.dataset.value ?? "" : "")));
  await tabToOption(page, values[0] ?? "");
  await page.keyboard.press("ArrowDown");
  const current = card(page).locator(".pcard-opt[aria-current='true']");
  await expect(current).toHaveAttribute("data-value", values[1] ?? "");
  expect(await focusedInCard(page)).toBe(values[1]);
  await page.keyboard.press("ArrowUp");
  await expect(current).toHaveAttribute("data-value", values[0] ?? "");
  expect(await focusedInCard(page)).toBe(values[0]);
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers.map((request) => (request.postDataJSON() as { value: string }).value)).toEqual([values[0]]);

  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  await tabToOption(page, values[0] ?? "");
  await page.keyboard.press("ArrowDown");
  expect(await focusedInCard(page)).toBe(values[1]);
  await page.keyboard.press("1");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers.map((request) => (request.postDataJSON() as { value: string }).value)).toEqual([values[0], values[0]]);
});

for(const how of ["mouse","touch","tab"] as const){
  test.describe("Deliberate "+how,()=>{
    test.use({hasTouch:how==="touch"});
    test("a fresh pointer or a focused option works while typing without accepting stale Enter", {tag:"@P108"}, async({page})=>{
      rig=await projectRig(page,[WRITE]);
      await sendTask(page,"crea hola.txt");
      await prompt(page).fill("un segundo mensaje");
      rig.release();
      const offered=card(page);
      await expect(offered).toHaveAttribute("data-armed","false");
      const yes=offered.locator('[data-value="allow"]');
      await page.waitForTimeout(how==="tab"?PAST_TYPING_GUARD_MS:INSIDE_LONG_GUARD_MS);
      await offered.dispatchEvent("keydown",{key:"Enter",repeat:true});
      await yes.dispatchEvent("click",{detail:1});
      await yes.dispatchEvent("click",{detail:0});
      expect(rig.answers).toHaveLength(0);
      if(how==="mouse")await yes.click();
      else if(how==="touch")await yes.tap();
      else {
        await yes.focus();
        await page.keyboard.press("Enter");
        await expect(offered).toBeVisible();
        expect(rig.answers).toHaveLength(0);
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(yes).toBeFocused();
        await page.keyboard.press("Enter");
      }
      await expect(offered).toBeHidden();
      await expect(prompt(page)).toHaveValue("un segundo mensaje");
      expect(rig.answers.map(a=>a.postDataJSON() as unknown)).toEqual([{value:"allow"}]);
    });
  });
}
