/**
 * S9b in the browser (web spec §7.1–§7.5, P50 P56 P59 P61–P64 P66 P67 P87) with the fake persistent sandbox
 * through the hub's `openSandbox` seam and a fake VM port (no engine, no VM, no paid call):
 *  - the sandbox panel opens from the "Dónde trabaja" menu and from a typed /sandbox, with its status
 *    header, the "Cambios en la copia" list with review groups, the exec field and "Repetir";
 *  - the review card's per-file diff ("Ver cambios"), the VM stop card naming the other users;
 *  - the location chip opens the security panel with its Privacidad link;
 *  - a project opened with `sandbox: true` shows the sandbox at once;
 *  - a subtask's web address names the subtask on its card;
 *  - §7.1 Unavailable (no engine), §7.3's extras, and §7.5 step 1 (a new turn cancels the review card);
 *    §7.1 Lost has no browser test here (the fake sandbox cannot lose its VM mid-session);
 *  - the four composer controls stay on screen with the panel open (owner rule §12);
 *  - S9b round 1: Enter in the exec field (on and off) and a sandbox left elsewhere redraw the panel, a long
 *    Repetir stays inside it, the VM card survives a redraw, a refused command keeps its text, and the
 *    panel's own internet switch fails closed (@P60).
 */
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { sandboxIdForProject } from "../../src/agent/sandbox/manager.js";
import { updateAppState } from "../../src/app/app-state.js";
import { workspacePaths } from "../../src/agent/sandbox/workspace/layout.js";
import type { SandboxVmPort } from "../../src/web/sandbox-vm.js";
import { chatJson } from "../helpers/fixtures.js";
import { fakePersistentSandbox, type FakePersistentSandbox } from "../helpers/fake-persistent-sandbox.js";
import { jsonOf } from "../helpers/raw-http.js";
import { toolCall, type ChatBody } from "../helpers/web-hub.js";
import { projectRig, type ProjectRig, type ProjectRigOptions } from "./project-rig.js";

const SANDBOX_TIMEOUT_MS = 60_000;
const PAST_GUARD_MS = 400;
const PAST_TYPING_PAUSE_MS = 1_700;
test.setTimeout(SANDBOX_TIMEOUT_MS);

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Vm {
  stops: number;
  readonly port: SandboxVmPort;
}

function fakeVm(users: readonly { readonly pid: number }[] = []): Vm {
  const vm: Vm = {
    stops: 0,
    port: {
      status: async () => ({ status: "running" }),
      users: async () => users,
      stop: async () => {
        vm.stops += 1;
        return true;
      },
    },
  };
  return vm;
}

async function sandboxRig(page: Page, options: ProjectRigOptions & { readonly vm?: Vm } = {}): Promise<{ readonly rig: ProjectRig; readonly sandbox: FakePersistentSandbox }> {
  const sandbox = fakePersistentSandbox();
  closers.push(sandbox.cleanup);
  const vm = options.vm ?? fakeVm();
  const rig = await projectRig(page, [], { ...options, hub: { openSandbox: sandbox.open }, plane: { ...options.plane, sandboxVm: vm.port } });
  closers.push(rig.close);
  return { rig, sandbox };
}

const panel = (page: Page) => page.locator("#sbx-panel");
const card = (page: Page) => page.locator("#proj-cards .pcard");

async function enterOffline(page: Page): Promise<void> {
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-place="offline"]').click();
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · sin internet");
}

async function writeCopy(sandbox: FakePersistentSandbox, files: Readonly<Record<string, string>>): Promise<string> {
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(copy, name, ".."), { recursive: true });
    await writeFile(join(copy, name), text);
  }
  return copy;
}

async function openPanelFromMenu(page: Page): Promise<void> {
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="panel"]').click();
  await expect(panel(page)).toBeVisible();
}

async function controlsOnScreen(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  for (const id of ["ctl-mode", "ctl-effort", "ctl-model", "ctl-where"]) {
    const box = await page.locator(`#${id}`).boundingBox();
    const onScreen = box !== null && box.y >= 0 && box.y + box.height <= (viewport?.height ?? 0) && box.x >= 0 && box.x + box.width <= (viewport?.width ?? 0);
    expect({ id, onScreen }).toEqual({ id, onScreen: true });
    // Not under the panel: the control's centre is the element the page would click.
    if (box !== null) {
      const hit = await page.evaluate(({ x, y, id: name }) => document.elementFromPoint(x, y)?.closest(`#${name}`) !== null, { x: box.x + box.width / 2, y: box.y + box.height / 2, id });
      expect({ id, reachable: hit }).toEqual({ id, reachable: true });
    }
  }
}

test("the sandbox panel opens from the menu and from a typed /sandbox, with its status header @P56 @P59", async ({ page }) => {
  await sandboxRig(page);
  await openPanelFromMenu(page);
  await expect(page.locator("#sbx-panel-title")).toHaveText("Sandbox");
  const status = page.locator("#sbx-status");
  await expect(status).toContainText("Inactivo · la IA trabaja en tu ordenador");
  await expect(status).toContainText("En marcha");
  await expect(status).toContainText("colima");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();

  await enterOffline(page);
  await page.locator("#proj-prompt").fill("/sandbox");
  await page.locator("#proj-prompt").press("Enter");
  await expect(panel(page)).toBeVisible();
  await expect(status).toContainText("Activo");
  await expect(status).toContainText("Sin internet");
  await expect(status).toContainText(/grado/u);
  await expect(page.locator("#sbx-net")).not.toBeChecked();
});

test("the panel lists the copy's changes with their review groups @P63", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  await enterOffline(page);
  await writeCopy(sandbox, { "src/nuevo.ts": "export const n = 1;\n", "package.json": JSON.stringify({ name: "web", scripts: { postinstall: "node x.js" } }) });
  await openPanelFromMenu(page);
  const changes = page.locator("#sbx-changes");
  await expect(changes.locator(".sbx-change")).toHaveCount(2);
  await expect(changes.locator('.sbx-change[data-group="code"]')).toContainText("src/nuevo.ts");
  await expect(changes.locator('.sbx-change[data-group="code"] .sbx-chip')).toHaveText("código");
  await expect(changes.locator('.sbx-change[data-group="flagged"] .sbx-chip')).toHaveText("señalado");
  await expect(page.locator("#sbx-apply")).toBeEnabled();
});

test("a command runs in the sandbox from the panel and Repetir runs it again @P61 @P62", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  sandbox.setOutcome(() => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "hola desde el sandbox\n", droppedBytes: 0, ms: 2 } }));
  await enterOffline(page);
  await openPanelFromMenu(page);
  await expect(page.locator("#sbx-rerun")).toBeDisabled();
  await page.locator("#sbx-exec-input").fill("echo hola");
  await page.locator("#sbx-exec-run").click();
  const shell = page.locator("#proj-log .shell-card");
  await expect(shell).toHaveCount(1);
  await expect(shell).toContainText("se ejecuta en el sandbox");
  await expect(shell).toContainText("hola desde el sandbox");
  await expect(page.locator("#sbx-rerun")).toHaveText("Repetir: echo hola");
  await page.locator("#sbx-rerun").click();
  await expect(shell).toHaveCount(2);
  expect(sandbox.runs().map((run) => run.command).filter((command) => command.includes("echo hola"))).toHaveLength(2);
});

test("with the sandbox off, Ejecutar enters it first and runs the command inside @P61", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  await openPanelFromMenu(page);
  await page.locator("#sbx-exec-input").fill("ls");
  await page.locator("#sbx-exec-run").click();
  // Entering uses the saved network, like the TUI's exec (app.sandboxNetwork, online by default).
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · con internet");
  await expect(page.locator("#proj-log .shell-card")).toContainText("se ejecuta en el sandbox");
  expect(sandbox.calls()).toHaveLength(1);
  expect(sandbox.runs().some((run) => run.command.includes("ls"))).toBe(true);
});

test("the review card shows one file's diff on demand @P64", async ({ page }) => {
  const { rig, sandbox } = await sandboxRig(page);
  await writeFile(join(await rig.api.folder("proyectos/web"), "a.ts"), "export const a = 1;\n");
  await enterOffline(page);
  await writeCopy(sandbox, { "a.ts": "export const a = 2;\n" });
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="apply"]').click();
  await expect(card(page)).toBeVisible();
  const row = card(page).locator(".apply-row").filter({ hasText: "a.ts" });
  const toggle = row.locator(".apply-diff-toggle");
  await expect(toggle).toHaveText("Ver cambios");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(row.locator('.diff-row[data-kind="remove"]')).toContainText("export const a = 1;");
  await expect(row.locator('.diff-row[data-kind="add"]')).toContainText("export const a = 2;");
  await toggle.click();
  await expect(row.locator(".apply-diff")).toBeHidden();
});

test("Apagar la VM asks with the other processes using it, then stops it once @P66", async ({ page }) => {
  const vm = fakeVm([{ pid: 4242 }]);
  await sandboxRig(page, { vm });
  await openPanelFromMenu(page);
  await page.locator(".sbx-advanced > summary").click();
  await page.locator("#sbx-vm-stop").click();
  const confirm = page.locator("#sbx-vm-card");
  await expect(confirm).toContainText("PID 4242");
  expect(vm.stops).toBe(0);
  await page.waitForTimeout(PAST_GUARD_MS);
  await confirm.locator('button[data-value="cancel"]').click();
  await expect(confirm).not.toContainText("PID 4242");
  expect(vm.stops).toBe(0);
  await page.locator("#sbx-vm-stop").click();
  await expect(confirm).toContainText("PID 4242");
  await page.waitForTimeout(PAST_GUARD_MS);
  await confirm.locator('button[data-value="yes"]').click();
  await expect.poll(() => vm.stops).toBe(1);
});

test("the location chip opens the security panel with its Privacidad link @P67", async ({ page }) => {
  await sandboxRig(page);
  await page.locator("#proj-loc").click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator("#sbx-panel-title")).toHaveText("Seguridad y aislamiento");
  await expect(page.locator("#sec-host-warn")).toContainText("sin aislamiento");
  await expect(page.locator("#sec-facts")).toContainText("se ejecutan en tu ordenador");
  await page.keyboard.press("Escape");

  await enterOffline(page);
  await page.locator("#proj-loc").click();
  await expect(page.locator("#sec-host-warn")).toHaveCount(0);
  await expect(page.locator("#sec-facts")).toContainText("offline · sin salida a internet");
  await page.locator("#sec-privacy").click();
  await expect(page).toHaveURL(/#\/ajustes\/privacidad$/u);
});

test("a project opened with sandbox:true shows the sandbox at once @P87", async ({ page }) => {
  const { rig, sandbox } = await sandboxRig(page);
  const folder = await rig.api.folder("proyectos/directo", { "a.ts": "export const a = 1;\n" });
  await rig.api.trust(folder);
  const opened = jsonOf(await rig.api.send("POST", "/app/api/projects/open", { path: folder, sandbox: true })).data as { status: string; pid: string };
  expect(opened.status).toBe("open");
  await page.goto(`${rig.origin}/#/p/${opened.pid}`);
  // Like `freevibe --sandbox` without --sandbox-net: the saved network (online by default).
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · con internet");
  await expect(page.locator("#proj-loc")).toHaveText("Sandbox · con internet");
  // …and its mode: a project opened straight into the sandbox takes Editar sin preguntar (S9B-R2-02).
  await expect(page.locator("#ctl-mode-value")).toHaveText("Editar sin preguntar");
  expect(sandbox.calls().at(-1)?.projectRoot).toBe(folder);
});

const SUBTASK_TASK = "SUBTAREA: lee https://example.com/guia";

function firstUser(body: ChatBody): string {
  const user = body.messages.find(({ role }) => role === "user");
  return typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "");
}

test("a subtask's web address names the subtask on its card @P50", async ({ page }) => {
  // run_subtask is offered only with the model team on.
  const { rig } = await sandboxRig(page, { beforeOpen: () => updateAppState((state) => ({ ...state, modelTeam: true })) });
  let gate: (() => void) | undefined;
  const opened = new Promise<void>((resolve) => { gate = resolve; });
  rig.api.setReply(async (body) => {
    const tools = body.messages.filter(({ role }) => role === "tool").length;
    if (firstUser(body).includes(SUBTASK_TASK)) return tools === 0 ? toolCall("child0", { name: "web_fetch", args: { url: "https://example.com/guia" } }) : chatJson("Leída.");
    if (tools > 0) return chatJson("Hecho.");
    await opened;
    return toolCall("call0", { name: "run_subtask", args: { role: "explore", task: SUBTASK_TASK } });
  });
  await page.locator("#proj-prompt").fill("pide una subtarea");
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  gate?.();
  const web = page.locator('#proj-cards .pcard').filter({ hasText: "example.com" });
  await expect(web).toBeVisible();
  await expect(web.locator(".pcard-asker")).toHaveText("Lo pide: subtarea 1");
});

test("without an engine the switch says so and the no-engine card offers the docs and Comprobar otra vez", async ({ page }) => {
  const sandbox = fakePersistentSandbox();
  closers.push(sandbox.cleanup);
  const rig = await projectRig(page, [], { hub: { openSandbox: sandbox.open }, plane: { features: () => Promise.resolve({ nativePicker: false, sandboxEngine: "none", webShell: true }) } });
  closers.push(rig.close);
  await expect(page.locator("#ctl-where")).toHaveAttribute("data-avail", "none");
  await page.locator("#ctl-where").click();
  await expect(page.locator('#where-menu [data-place="offline"]')).toBeVisible();
  await page.locator('#where-menu [data-place="offline"]').click();
  const failure = page.locator("#sbx-card");
  await expect(failure).toBeVisible();
  await expect(failure.locator('[data-sbx="docs"]')).toHaveAttribute("href", /github\.com\/htsecurity\/freevibe/u);
  expect(sandbox.calls()).toHaveLength(0);
  await failure.locator('[data-sbx="check"]').click();
  await expect(failure).toContainText("Sigue sin haber Colima ni Docker.");
});

test("a failed probe's card offers its details (§7.3)", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  sandbox.setBehaviour({ kind: "fail", failure: { kind: "probe", item: "P7" } });
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-place="offline"]').click();
  const details = page.locator('#sbx-card [data-sbx="details"]');
  await expect(details).toBeVisible();
  await details.locator("summary").click();
  await expect(details).toContainText("P7");
});

test("a new turn cancels an open review card (§7.5 step 1)", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  await enterOffline(page);
  await writeCopy(sandbox, { "b.ts": "export const b = 1;\n" });
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="apply"]').click();
  await expect(card(page)).toBeVisible();
  await page.locator("#proj-prompt").fill("sigue");
  await page.locator("#proj-prompt").press("Enter");
  await expect(card(page)).toBeHidden();
  await expect(page.locator("#proj-log")).toContainText("Revisión cancelada");
});

for (const size of [{ width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }]) test(`at ${size.width}x${size.height} the four controls stay on screen with the sandbox panel open (owner rule §12)`, async ({ page }) => {
  await page.setViewportSize(size);
  await sandboxRig(page);
  await enterOffline(page);
  await openPanelFromMenu(page);
  await controlsOnScreen(page);
  await expect(page.locator("#ctl-model-value")).not.toHaveText("");
});

const LONG_COMMAND = "npm run build && npx vitest run tests/unit --reporter=verbose --coverage && node scripts/check.mjs --all";

async function panelBody(page: Page): Promise<{ readonly scroll: number; readonly client: number }> {
  return page.locator("#sbx-panel-body").evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }));
}

test("Enter in the exec field runs the command and the panel shows Repetir at once @P61 @P62", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  await enterOffline(page);
  await openPanelFromMenu(page);
  const field = page.locator("#sbx-exec-input");
  await field.fill("echo hola");
  await field.press("Enter");
  await expect(page.locator("#proj-log .shell-card")).toHaveCount(1);
  await expect(page.locator("#sbx-rerun")).toHaveText("Repetir: echo hola");
  await expect(page.locator("#sbx-rerun")).toBeEnabled();
  await expect(field).toHaveValue("");
  expect(sandbox.runs().some((run) => run.command.includes("echo hola"))).toBe(true);
});

test("Enter in the exec field with the sandbox off enters it, and the panel says Activo @P61", async ({ page }) => {
  await sandboxRig(page);
  await openPanelFromMenu(page);
  await page.locator("#sbx-exec-input").fill("ls");
  await page.locator("#sbx-exec-input").press("Enter");
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · con internet");
  await expect(page.locator("#sbx-status")).toContainText("Activo");
  await expect(page.locator("#sbx-status")).not.toContainText("Inactivo");
  await expect(page.locator("#sbx-apply")).toBeEnabled();
});

test("a sandbox left from elsewhere while the exec field has focus redraws the panel and keeps the typed text @P59", async ({ page }) => {
  const { rig } = await sandboxRig(page);
  await enterOffline(page);
  await openPanelFromMenu(page);
  await expect(page.locator("#sbx-status")).toContainText("Activo");
  const field = page.locator("#sbx-exec-input");
  await field.fill("echo a medias");
  expect((await rig.api.send("POST", `/app/api/projects/${rig.pid}/sandbox/exit`, {})).status).toBe(200);
  await expect(page.locator("#ctl-where-value")).toHaveText("Tu ordenador · sin aislamiento");
  await expect(page.locator("#sbx-status")).toContainText("Inactivo");
  await expect(page.locator("#sbx-net")).toBeDisabled();
  await expect(field).toHaveValue("echo a medias");
  await expect(field).toBeFocused();
});

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) test(`at ${size.width}x${size.height} a long last command keeps Ejecutar inside the panel @P62`, async ({ page }) => {
  await page.setViewportSize(size);
  await sandboxRig(page);
  await enterOffline(page);
  await openPanelFromMenu(page);
  await page.locator("#sbx-exec-input").fill(LONG_COMMAND);
  await page.locator("#sbx-exec-run").click();
  await expect(page.locator("#sbx-rerun")).toHaveText(`Repetir: ${LONG_COMMAND}`);
  await expect(page.locator("#sbx-rerun")).toHaveAttribute("title", LONG_COMMAND);
  const body = await panelBody(page);
  expect(body.scroll).toBeLessThanOrEqual(body.client);
  const panelBox = await panel(page).boundingBox();
  for (const id of ["sbx-exec-run", "sbx-rerun", "sbx-exec-input"]) {
    const box = await page.locator(`#${id}`).boundingBox();
    const inside = box !== null && panelBox !== null && box.x >= panelBox.x && box.x + box.width <= panelBox.x + panelBox.width + 1;
    expect({ id, inside }).toEqual({ id, inside: true });
  }
});

test("the Apagar la VM card stays open when a turn ends under it @P66", async ({ page }) => {
  const vm = fakeVm([{ pid: 4242 }]);
  const { rig } = await sandboxRig(page, { vm });
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  rig.api.setReply(async () => { await held; return chatJson("vale"); });
  await enterOffline(page);
  await page.locator("#proj-prompt").fill("trabaja");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "stop");
  await openPanelFromMenu(page);
  await page.locator(".sbx-advanced > summary").click();
  await page.locator("#sbx-vm-stop").click();
  const confirm = page.locator("#sbx-vm-card");
  await expect(confirm).toContainText("PID 4242");
  release?.();
  await expect(page.locator("#proj-log")).toContainText("vale");
  await expect(page.locator("#proj-send")).not.toHaveAttribute("data-state", "stop");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  await expect(confirm).toContainText("PID 4242");
  await confirm.locator('button[data-value="cancel"]').click();
  await expect(confirm).not.toContainText("PID 4242");
  expect(vm.stops).toBe(0);
});

test("a refused command keeps what was typed in the exec field @P61", async ({ page }) => {
  const { rig } = await sandboxRig(page);
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  rig.api.setReply(async () => { await held; return chatJson("vale"); });
  await enterOffline(page);
  await page.locator("#proj-prompt").fill("trabaja");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "stop");
  await openPanelFromMenu(page);
  const field = page.locator("#sbx-exec-input");
  await field.fill("npm test");
  await field.press("Enter");
  await expect(page.locator("#proj-banner")).toContainText("Hay algo en marcha");
  await expect(field).toHaveValue("npm test");
  release?.();
});

test("the panel's own internet switch snaps back on a refusal and saves nothing @P60", async ({ page }) => {
  const { rig, sandbox } = await sandboxRig(page);
  await enterOffline(page);
  await openPanelFromMenu(page);
  sandbox.refuseNetwork(true);
  const savedNetwork = async (): Promise<string | undefined> =>
    (JSON.parse(await readFile(join(rig.api.home, ".freevibe", "app.json"), "utf8").catch(() => "{}")) as { sandboxNetwork?: string }).sandboxNetwork;
  const before = await savedNetwork();
  const toggle = page.locator("#sbx-net");
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(page.locator("#proj-banner")).toContainText("No se ha podido cambiar");
  await expect(toggle).not.toBeChecked();
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · sin internet");
  expect(await savedNetwork()).toBe(before);
});


test("a command typed while the resume card waits is refused, the card stays, and its answer enters with the chosen network (S9B-R2-01) @P61", async ({ page }) => {
  const { rig, sandbox } = await sandboxRig(page);
  const root = await realpath(join(rig.api.home, "proyectos/web"));
  const paths = workspacePaths(sandboxIdForProject(root));
  await mkdir(paths.workspace, { recursive: true });
  await writeFile(join(paths.workspace, "nota.txt"), "previa\n");
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-place="offline"]').click();
  await expect(card(page)).toContainText("Seguir con la copia anterior");
  await openPanelFromMenu(page);
  const field = page.locator("#sbx-exec-input");
  await field.fill("echo dentro");
  await field.press("Enter");
  await expect(page.locator("#proj-banner")).toContainText("Responde primero a la pregunta de la copia");
  await expect(field).toHaveValue("echo dentro");
  await expect(card(page)).toContainText("Seguir con la copia anterior");
  expect(sandbox.runs()).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await card(page).locator('.pcard-opt[data-value="keep"]').click();
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · sin internet");
  await expect(page.locator("#proj-log")).toContainText("Ahora la IA trabaja en el sandbox · sin internet");
  await expect(page.locator("#proj-log")).not.toContainText("No se ha entrado en el sandbox");
});
