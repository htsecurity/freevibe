/**
 * The S6 parity rows in the browser (web spec §4, §11 S6), one test per row that session-tools-s6.spec.ts
 * does not already prove: the Shift+Tab cycle that never reaches Full (P07), the auto-host notice every
 * time (P55), the dirty card and its option 3 (P51), a queued /compactar (P19), undo with a skipped file
 * (P22), the networked `!` and web-tool notices (P04, P71), the privacy notice once (P70), the palette's
 * "did you mean" and bare `/` (P05), reasoning (P09), /init (P15), /continuar (P18), context (P20), the
 * full output (P23), grants (P47) and "permisos borrados" (P111). Real hub, scripted model, temp HOME;
 * commands run on the host in the temp project and only reach the closed loopback port 9. No paid call.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { chatJson } from "../helpers/fixtures.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { toolCall, type ChatBody, type Reply, type ToolSpec } from "../helpers/web-hub.js";

/** Past every card's key guard (PERMISSION_KEY_GUARD_MS) and the typing pause, so a digit answers. */
const PAST_KEY_GUARD_MS = 1_700;
/** A short pause after arming, as a person's next key would come. */
const ARMED_PAUSE_MS = 400;
/** A real `npm test` spawn on the host; slower under the load of parallel slices. */
const NPM_RUN_MS = 20_000;
const PROJECT = "proyectos/s6";
/** The summary request /compactar sends (context.ts SUMMARY_INSTRUCTION, first line). */
const SUMMARY_MARK = "Summarize the conversation so far";
const AUTO_HOST = /Auto fuera del sandbox/u;
const OUTSIDE = /Sin sandbox: este comando se ejecuta en tu ordenador/u;
/** A project task (`npm test`) whose script runs offline and says so. */
const PACKAGE = { "package.json": JSON.stringify({ name: "s6", private: true, scripts: { test: "node check.js" } }), "check.js": "console.log('probado');\n" };

interface S6Rig {
  readonly api: ApiRig;
  readonly pid: string;
  readonly root: string;
}

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const prompt = (page: Page): Locator => page.locator("#proj-prompt");
const modeValue = (page: Page): Locator => page.locator("#ctl-mode-value");
const card = (page: Page): Locator => page.locator("#proj-cards .pcard");
const lines = (page: Page, text: RegExp): Locator => page.locator("#proj-log-col .msg.line").filter({ hasText: text });
const done = (page: Page): Locator => page.locator(".msg-ai").filter({ hasText: "Hecho." });

/** The text of a chat message (a string or the parts' JSON). */
const textOf = (content: unknown): string => (typeof content === "string" ? content : JSON.stringify(content ?? ""));

/** The user messages of one request that are prompts (not the /compactar summary instruction). */
function prompts(body: ChatBody): number {
  return body.messages.filter((message) => message.role === "user" && !textOf(message.content).includes(SUMMARY_MARK)).length;
}

/** Tool results since the last user message of a request. */
function toolsThisTurn(body: ChatBody): number {
  const lastUser = body.messages.map((message) => message.role).lastIndexOf("user");
  return body.messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
}

const isSummary = (body: ChatBody): boolean => textOf(body.messages.at(-1)?.content).includes(SUMMARY_MARK);

/** Each turn (one per user prompt) runs its own tool calls, then answers `final`; a summary request gets a summary. */
function perTurn(turns: readonly (readonly ToolSpec[])[], final: (turn: number) => Record<string, unknown> = () => chatJson("Hecho.")): Reply {
  return (body) => {
    if (isSummary(body)) return chatJson("Objetivo: probar la compactación.");
    const turn = prompts(body) - 1;
    const step = toolsThisTurn(body);
    const next = turns[turn]?.[step];
    return next === undefined ? final(turn) : toolCall(`call${turn}-${step}`, next);
  };
}

async function openProject(page: Page, reply: Reply, files: Readonly<Record<string, string>> = {}): Promise<S6Rig> {
  const api = await apiRig({ reply, gateway: { dashboardHtml: undefined } });
  closers.push(api.close);
  const pid = await api.openTrusted(PROJECT, files);
  const root = await api.folder(PROJECT);
  await page.goto(`${api.plane.origin}/#k=${await mint(api.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${api.plane.origin}/#/p/${pid}`);
  await prompt(page).waitFor({ state: "visible" });
  return { api, pid, root };
}

async function send(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
}

async function pickMode(page: Page, mode: string): Promise<void> {
  await page.locator("#ctl-mode").click();
  await page.locator(`#ctl-mode-menu [data-mode="${mode}"]`).click();
}

/** Answers the open card with the option whose value is `value`, by its digit (the card's own key rule). */
async function choose(page: Page, value: string): Promise<void> {
  await expect(card(page)).toBeVisible();
  const values = await card(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value")));
  const index = values.indexOf(value);
  expect(index, `option ${value} in ${values.join(",")}`).toBeGreaterThanOrEqual(0);
  // Past the guard; an arrow arms a card that opened while the user was typing (§5.4), then the digit answers.
  await page.waitForTimeout(PAST_KEY_GUARD_MS);
  await card(page).focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(ARMED_PAUSE_MS);
  await page.keyboard.press(String(index + 1));
  await expect(card(page)).toHaveCount(0);
}

async function openTool(page: Page, tool: string): Promise<void> {
  await page.locator("#proj-tools").click();
  await page.locator(`#proj-tools-menu [data-tool="${tool}"]`).click();
  await expect(page.locator("#proj-panel")).toBeVisible();
}

/** Every request body the model was sent, as text. */
const asked = (rig: S6Rig): string[] => rig.api.agent.requests.map((request) => JSON.stringify(request.body));

test("Shift+Tab cycles ask → auto-edit → plan → ask, never Auto or Full; from Full the next is ask", { tag: "@P07" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await expect(modeValue(page)).toHaveText("Preguntar");
  const seen: string[] = [];
  for (let press = 0; press < 5; press += 1) {
    const before = (await modeValue(page).textContent()) ?? "";
    await prompt(page).focus();
    await prompt(page).press("Shift+Tab");
    await expect(modeValue(page)).not.toHaveText(before);
    const now = (await modeValue(page).textContent()) ?? "";
    await expect(page.locator("#proj-mode-live")).toHaveText(`Modo: ${now}`);
    seen.push(now);
  }
  expect(seen).toEqual(["Editar sin preguntar", "Solo planear", "Preguntar", "Editar sin preguntar", "Solo planear"]);
  await pickMode(page, "full");
  const accept = card(page).locator(".pcard-opt").filter({ hasNotText: /Cancelar/u }).first();
  const value = (await accept.getAttribute("data-value")) ?? "";
  await choose(page, value);
  await expect(modeValue(page)).toHaveText("Permisos completos");
  await prompt(page).focus();
  await prompt(page).press("Shift+Tab");
  await expect(modeValue(page)).toHaveText("Preguntar");
});

test("Auto on the host shows the auto-host notice every time it is turned on from the menu; Shift+Tab never reaches it", { tag: "@P55" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await pickMode(page, "auto");
  await expect(lines(page, AUTO_HOST)).toHaveCount(1);
  await expect(page.locator("#ctl-autohost")).toBeVisible();
  await pickMode(page, "auto-edit");
  await expect(page.locator("#ctl-autohost")).toBeHidden();
  await prompt(page).focus();
  await prompt(page).press("Shift+Tab");
  await expect(modeValue(page)).toHaveText("Solo planear");
  await expect(lines(page, AUTO_HOST)).toHaveCount(1);
  await pickMode(page, "auto");
  await expect(lines(page, AUTO_HOST)).toHaveCount(2);
});

test("after a scripted edit, npm test in Auto shows the dirty card; option 3 lets the next one run unasked", { tag: "@P51" }, async ({ page }) => {
  const write = (path: string): ToolSpec => ({ name: "write_file", args: { path, content: "module.exports = 1;\n" } });
  const npmTest: ToolSpec = { name: "run_command", args: { command: "npm test", why: "comprobar" } };
  const rig = await openProject(page, perTurn([[write("src/b.js"), npmTest], [write("src/c.js"), npmTest]]), PACKAGE);
  await pickMode(page, "auto");
  await send(page, "escribe b y prueba");
  await expect(card(page)).toContainText("¿Ejecutar el código que acaba de escribir la IA?");
  const risk = card(page).locator('.pcard-opt[data-value="allow-session"]');
  await expect(risk).toContainText("entiendo el riesgo");
  await choose(page, "allow-session");
  await expect(done(page)).toHaveCount(1, { timeout: NPM_RUN_MS });
  await send(page, "escribe c y prueba otra vez");
  // A card here would hold the turn: "Hecho." twice means the second npm test ran unasked.
  await expect(done(page)).toHaveCount(2, { timeout: NPM_RUN_MS });
  await expect(card(page)).toHaveCount(0);
  // The last request carries both npm test results: the second one really ran (its output is there twice).
  const last = asked(rig).at(-1) ?? "";
  expect(last.split("probado").length - 1).toBe(2);
  expect(await readFile(join(rig.root, "src/c.js"), "utf8")).toBe("module.exports = 1;\n");
});

test("a /compactar sent during a turn waits in the queue and runs after it", { tag: "@P19" }, async ({ page }) => {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const turns = perTurn([]);
  const rig = await openProject(page, async (body, request) => {
    if (!isSummary(body)) await gate;
    return turns(body, request);
  });
  await send(page, "una pregunta larga");
  await expect(page.locator(".msg-user").filter({ hasText: "una pregunta larga" })).toBeVisible();
  await send(page, "/compactar");
  await expect(page.locator("#proj-queue")).toBeVisible();
  open();
  await expect(done(page)).toBeVisible();
  const compacted = lines(page, /Contexto estimado: ~\d+ → ~\d+ tokens/u);
  await expect(compacted).toBeVisible();
  await expect(lines(page, /Espera a que termine/u)).toHaveCount(0);
  // The result line comes after the turn's answer, and the summary request reached the model.
  const order = await page.locator("#proj-log-col > *").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
  const answerAt = order.findIndex((text) => text.includes("Hecho."));
  const compactAt = order.findIndex((text) => text.includes("Contexto estimado"));
  expect(compactAt).toBeGreaterThan(answerAt);
  expect(asked(rig).some((body) => body.includes(SUMMARY_MARK))).toBe(true);
});

test("undo restores the turn's files and keeps one changed since, reporting it skipped", { tag: "@P22" }, async ({ page }) => {
  const turn = [
    { name: "read_file", args: { path: "notas.txt" } },
    { name: "write_file", args: { path: "notas.txt", content: "cambiado por la IA\n" } },
    { name: "read_file", args: { path: "lista.txt" } },
    { name: "write_file", args: { path: "lista.txt", content: "dos\n" } },
    { name: "write_file", args: { path: "nuevo.txt", content: "nuevo\n" } },
  ];
  const rig = await openProject(page, perTurn([turn]), { "notas.txt": "original\n", "lista.txt": "uno\n" });
  await pickMode(page, "auto-edit");
  await send(page, "cambia las notas");
  await expect(done(page)).toBeVisible();
  await writeFile(join(rig.root, "notas.txt"), "editado a mano\n");
  await openTool(page, "undo");
  const rows = page.locator("#proj-panel-body .tp-files li");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "notas.txt" })).toContainText("cambiado después");
  await page.locator("#proj-panel-body").getByRole("button", { name: "Deshacer…" }).click();
  // First card: undo the turn? Yes. Second card: overwrite the file that changed since? No.
  await choose(page, "yes");
  await expect(card(page).locator(".pcard-files li")).toHaveText(["notas.txt"]);
  await choose(page, "cancel");
  await expect(lines(page, /Restaurados: 2 · omitidos: 1/u)).toBeVisible();
  expect(await readFile(join(rig.root, "notas.txt"), "utf8")).toBe("editado a mano\n");
  expect(await readFile(join(rig.root, "lista.txt"), "utf8")).toBe("uno\n");
  await expect(readFile(join(rig.root, "nuevo.txt"), "utf8")).rejects.toThrow();
});

test("a networked ! on the host warns once", { tag: "@P04" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await send(page, "!curl -s --max-time 2 http://127.0.0.1:9/");
  await expect(page.locator(".shell-card")).toHaveCount(1);
  await expect(lines(page, OUTSIDE)).toHaveCount(1);
  await send(page, "!curl -s --max-time 2 http://127.0.0.1:9/otra");
  await expect(page.locator(".shell-card")).toHaveCount(2);
  await expect(lines(page, OUTSIDE)).toHaveCount(1);
});

test("the first web tool on the host warns that it reaches outside the computer", { tag: "@P71" }, async ({ page }) => {
  const fetch: ToolSpec = { name: "web_fetch", args: { url: "http://127.0.0.1:9/" } };
  await openProject(page, perTurn([[fetch]]));
  await pickMode(page, "auto");
  await send(page, "mira esta web");
  // A per-host web card may ask first (Escape is its safe answer); either way the turn ends.
  await expect(card(page).or(done(page)).first()).toBeVisible();
  if (await card(page).count() > 0) {
    await card(page).focus();
    await page.keyboard.press("Escape");
  }
  await expect(done(page)).toBeVisible();
  await expect(lines(page, OUTSIDE)).toHaveCount(1);
});

test("a provider whose privacy is not confirmed is named once per session", { tag: "@P70" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await send(page, "primera");
  await expect(done(page)).toHaveCount(1);
  await expect(lines(page, /privacidad sin confirmar/u)).toHaveCount(1);
  await send(page, "segunda");
  await expect(done(page)).toHaveCount(2);
  await expect(lines(page, /privacidad sin confirmar/u)).toHaveCount(1);
});

test("the palette: a typo says «¿Quisiste decir…?» and a bare / opens the palette", { tag: "@P05" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await send(page, "/modlo");
  await expect(lines(page, /¿Quisiste decir \/modelo\?/u)).toBeVisible();
  await prompt(page).fill("/");
  await expect(page.locator("#proj-slash")).toBeVisible();
  await expect(page.locator("#proj-slash .slash-item").first()).toBeVisible();
});

test("a bare / lists the 12 basics, every one reachable with ↓, and says how to find the rest", { tag: "@P05" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  const list = page.locator("#proj-slash");
  const rows = list.locator(".slash-item");
  const hint = list.locator(".slash-hint");
  await prompt(page).fill("/");
  await expect(rows).toHaveCount(12);
  await expect(rows.first().locator(".slash-name")).toHaveText("/modelo");
  await expect(rows.last().locator(".slash-name")).toHaveText("/salir");
  await expect(hint).toHaveText("Escribe para buscar entre todos · /ayuda todo");
  await expect(hint).toBeInViewport();
  for (let step = 0; step < 11; step += 1) await prompt(page).press("ArrowDown");
  await expect(rows.last()).toHaveAttribute("aria-selected", "true");
  await expect(rows.last()).toBeInViewport();
  await expect(hint).toBeInViewport();
  await expect(prompt(page)).toHaveAttribute("aria-activedescendant", "proj-slash-11");
  await prompt(page).press("ArrowDown");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await prompt(page).fill("");
  await prompt(page).pressSequentially("/mo");
  await expect(rows.first().locator(".slash-name")).toHaveText("/modelo");
  await expect(hint).toHaveCount(0);
});

test("reasoning: the empty state is the terminal's; Alt+T opens the last thought", { tag: "@P09" }, async ({ page }) => {
  // A reasoning model's thought, as a leaked think block the client splits out of the answer.
  const reasoned = (): Record<string, unknown> => chatJson("<think>pienso en el plan paso a paso</think>Hecho.");
  await openProject(page, perTurn([], reasoned));
  await prompt(page).focus();
  await page.keyboard.press("Alt+t");
  await expect(page.locator("#proj-panel-body")).toContainText("Aún no hay pensamientos en esta sesión (solo modelos con razonamiento).");
  await page.locator("#proj-panel-close").click();
  await send(page, "piensa");
  await expect(done(page)).toBeVisible();
  await prompt(page).focus();
  await page.keyboard.press("Alt+t");
  await expect(page.locator("#proj-panel-body .tp-thought")).toContainText("pienso en el plan paso a paso");
});

test("Crear AGENTS.md from the Sesión menu runs the /init turn", { tag: "@P15" }, async ({ page }) => {
  const rig = await openProject(page, perTurn([]));
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="init"]').click();
  await expect(done(page)).toBeVisible();
  expect(asked(rig).some((body) => body.includes("AGENTS.md"))).toBe(true);
});

test("/continuar says when there is nothing earlier, and resumes the newest other conversation", { tag: "@P18" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await send(page, "/continuar");
  await expect(lines(page, /No hay una sesión anterior en este proyecto\./u)).toBeVisible();
  await send(page, "la de antes");
  await expect(done(page)).toBeVisible();
  await send(page, "/nuevo");
  await expect(page.locator(".msg-user")).toHaveCount(0);
  await send(page, "/continuar");
  await expect(page.locator(".msg-user").filter({ hasText: "la de antes" })).toBeVisible();
});

test("Contexto shows the history estimate and window, and Compactar works there", { tag: "@P20" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await send(page, "algo de contexto");
  await expect(done(page)).toBeVisible();
  await openTool(page, "context");
  const body = page.locator("#proj-panel-body");
  await expect(body).toContainText(/Historial: ~\d+ tokens/u);
  const compact = body.getByRole("button", { name: "Compactar" });
  await expect(compact).toBeEnabled();
  await compact.click();
  await expect(body).toContainText(/→/u);
});

test("Salida completa shows the last ! output", { tag: "@P23" }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await openTool(page, "output");
  await expect(page.locator("#proj-panel-body")).toContainText("Aún no hay salida de comandos.");
  await page.locator("#proj-panel-close").click();
  await send(page, "!echo salida-s6");
  await expect(page.locator(".shell-card .tool-output")).toContainText("salida-s6");
  await send(page, "/salida");
  await expect(page.locator(".info-card .tool-output")).toContainText("salida-s6");
  await openTool(page, "output");
  await expect(page.locator("#proj-panel-body .tool-output")).toContainText("salida-s6");
});

test("Permisos concedidos lists a session grant and Revocar removes it; Ask clears grants and says so", { tag: ["@P47", "@P111"] }, async ({ page }) => {
  const touch: ToolSpec = { name: "run_command", args: { command: "touch hecho.txt", why: "marcar" } };
  await openProject(page, perTurn([[touch], [touch]]));
  await send(page, "marca");
  await choose(page, "allow-session");
  await expect(done(page)).toHaveCount(1);
  await openTool(page, "grants");
  const grant = page.locator("#proj-panel-body .tp-grant");
  await expect(grant).toHaveCount(1);
  await grant.getByRole("button").click();
  await expect(page.locator("#proj-panel-body")).toContainText("No has dado permisos para esta sesión.");
  await page.locator("#proj-panel-close").click();
  await send(page, "marca otra vez");
  await choose(page, "allow-session");
  await expect(done(page)).toHaveCount(2);
  await pickMode(page, "auto-edit");
  await pickMode(page, "ask");
  await expect(lines(page, /Permisos de comandos de la sesión borrados/u)).toBeVisible();
});

test("a ! with a glob runs but its output stays out of the AI's next message", { tag: "@P03" }, async ({ page }) => {
  const rig = await openProject(page, perTurn([]), { "uno.txt": "dato-local-s6\n" });
  await send(page, "!cat *.txt");
  const shell = page.locator(".shell-card");
  await expect(shell.locator(".tool-output")).toContainText("dato-local-s6");
  await expect(shell.locator(".shell-sent")).toHaveText("No se envía a la IA porque puede contener secretos");
  await send(page, "sigue");
  await expect(done(page)).toBeVisible();
  expect(asked(rig).some((body) => body.includes("dato-local-s6"))).toBe(false);
});

test("a thought is a block «Pensamiento · s · Alt+T» that opens its own reasoning", { tag: ["@P09", "@S6-R1-10"] }, async ({ page }) => {
  // Each answer takes a moment, so the thought's clock (from the request to its last chunk) shows seconds.
  const reasoned = async (turn: number): Promise<Record<string, unknown>> => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return chatJson(`<think>${turn === 0 ? "primero pienso en A" : "luego pienso en B"}</think>Hecho.`);
  };
  await openProject(page, (body) => reasoned(prompts(body) - 1));
  await send(page, "uno");
  await expect(done(page)).toHaveCount(1);
  await send(page, "dos");
  await expect(done(page)).toHaveCount(2);
  const blocks = page.locator("#proj-log-col .thought-btn");
  await expect(blocks).toHaveCount(2);
  await expect(blocks.first()).toHaveText(/^✻Pensamiento · \d+,\d\u00a0s · Alt\+T$/u);
  await blocks.first().click();
  await expect(page.locator("#proj-panel-title")).toHaveText("Razonamiento 1 de 2");
  await expect(page.locator("#proj-panel-body .tp-thought")).toContainText("primero pienso en A");
  await page.locator("#proj-panel-close").click();
  await blocks.last().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#proj-panel-body .tp-thought")).toContainText("luego pienso en B");
});

test("a long ! card says it shows the last lines and «Salida completa» unfolds the whole output", { tag: ["@P23", "@S6-R1-11"] }, async ({ page }) => {
  await openProject(page, perTurn([]));
  await send(page, "!seq 1 60");
  const cardNode = page.locator(".shell-card").last();
  const out = cardNode.locator(".tool-output");
  await expect(out).toContainText("60");
  await expect(out).toHaveAttribute("aria-label", "Últimas 40 líneas");
  await expect(out).not.toContainText(/^1$/mu);
  const full = cardNode.getByRole("button", { name: "Salida completa (60 líneas)" });
  await expect(full).toHaveAttribute("aria-expanded", "false");
  await full.click();
  await expect(out).toHaveAttribute("aria-label", "Salida completa");
  await expect(out).toContainText(/^1$/mu);
  await expect(cardNode.getByRole("button", { name: "Ver solo el final" })).toHaveAttribute("aria-expanded", "true");
  // A short one is labelled plainly and has nothing to unfold.
  await send(page, "!echo corta");
  await expect(page.locator(".shell-card").last().locator(".tool-output")).toHaveAttribute("aria-label", "Salida");
  await expect(page.locator(".shell-card").last().getByRole("button")).toHaveCount(0);
});

test("a run_command card with more than its tail offers «Salida completa», which opens the whole output", { tag: ["@P23", "@S6-R1-11"] }, async ({ page }) => {
  const count: ToolSpec = { name: "run_command", args: { command: "seq 1 30", why: "contar" } };
  await openProject(page, perTurn([[count]]));
  await send(page, "cuenta");
  await choose(page, "allow");
  await expect(done(page)).toHaveCount(1);
  const tool = page.locator(".msg.tool").filter({ hasText: "seq 1 30" });
  await expect(tool.locator(".tool-output")).toHaveAttribute("aria-label", "Últimas 8 líneas");
  await tool.getByRole("button", { name: "Salida completa" }).click();
  await expect(page.locator("#proj-panel")).toBeVisible();
  await expect(page.locator("#proj-panel-body .tool-output")).toContainText(/^1$/mu);
  await expect(page.locator("#proj-panel-body .tool-output")).toContainText("30");
  // The viewer holds the newest command's output only: after a newer `!`, the older card stops offering it.
  await page.locator("#proj-panel-close").click();
  await send(page, "!echo otra");
  await expect(page.locator(".shell-card").last()).toContainText("otra");
  await expect(tool.getByRole("button", { name: "Salida completa" })).toBeHidden();
});
