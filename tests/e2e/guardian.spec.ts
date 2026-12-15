import { fakeReview, testPlans } from "./reviewer-events.js";
import { test, expect } from "@playwright/test";
import { chmod, mkdir, readFile, readdir, realpath, rm } from "node:fs/promises";
import { reviewerPath } from "../../src/guardian/reviewer.js";
import { join } from "node:path";
import { projectRig } from "./project-rig.js";

test("a real project shows changes, a redacted preview and a draft, without sending to a model", async ({ page }) => {
  const rig = await projectRig(page, []);
  const out = process.env.FV_GUARD_SHOTS;
  const calls: string[] = [];
  page.on("request", (req) => { if (req.url().endsWith("/guardian")) calls.push((req.postDataJSON() as {action:string}).action); });
  try {
    await rig.api.folder("proyectos/web", { "total.test.ts": "it('suma', () => {\n  expect(total()).toBe(10);\n});\n", "tax.json": "{}" });
    if (out) await mkdir(out,{recursive:true});
    await page.goto(rig.origin + "/#/");
    await page.locator("#pick-guard").click();
    await expect(page.locator("#guard-hint")).toBeVisible();
    await page.locator(".pick-recent").first().click();
    const modal = page.locator("#guard-dialog");
    await expect(modal).toBeVisible();
    expect(calls).toEqual([]);
    await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await rig.api.folder("proyectos/web", { "total.test.ts":"it.skip('suma', () => {\n});\n", "tax.json": "{", "config.ts": "const password = 'never-copy-this';" });
    await expect(page.locator("#guard-open")).toContainText("3 avisos", {timeout:14000});
    await expect(page).toHaveTitle(/^\(3\) /u);
    await page.locator("#guard-open").click();
    await expect(modal).toContainText("total.test.ts:1");
    await expect(modal).toContainText("tax.json");
    await expect(modal).not.toContainText("never-copy-this");
    for (const width of [1440,390,320]) {
      await page.setViewportSize({width,height:width>600?950:844});
      await expect.poll(() => modal.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      if (out) await page.screenshot({path:join(out,"guardian-"+width+".png")});
    }
    await modal.getByRole("button",{name:"Preparar para copiar"}).click();
    await expect(modal.locator("pre")).toContainText("it.skip");
    await expect(modal.locator("pre")).not.toContainText("never-copy-this");
    await modal.getByRole("button",{name:"Volver", exact:true}).click();
    await modal.getByRole("button",{name:"Preparar corrección"}).click();
    await expect(page.locator("#proj-prompt")).toHaveValue(/total\.test\.ts/u);
    await page.locator("#guard-open").click();
    await modal.getByRole("button",{name:"Dejar de vigilar"}).click();
    await expect(modal).toContainText("Vigila a tu agente");
    await expect(page).not.toHaveTitle(/^\(3\) /u);
    await expect.poll(()=>calls.includes("stop")).toBe(true);
    expect(calls).not.toContain("send");
  } finally { await rig.close(); }
});

test("chat-only projects have no Guardian actions", async ({ page }) => {
  const rig = await projectRig(page, [], {chatOnly:true});
  try {
    await expect(page.locator("#guard-open")).toBeHidden();
    const result = await rig.api.send("POST","/app/api/projects/"+rig.pid+"/guardian",{action:"start"});
    expect(result.status).toBe(403);
  } finally { await rig.close(); }
});
test("each installed reviewer receives just the confirmed preview, in a clean folder and only once", async ({ page }) => {
  test.skip(process.platform === "win32", "POSIX stand-in for the local CLI");
  const rig = await projectRig(page, [], { plane: { features: async () => ({ nativePicker: false, sandboxEngine: undefined, webShell: true }) } });
  try {
    const script = [
      "#!/bin/sh",
      "set -eu",
      'test -z "${FREEVIBE_HOME-}" && test -z "${OPENAI_API_KEY-}" && test -z "${ANTHROPIC_API_KEY-}"',
      'test -z "$(ls -A)"',
      testPlans,
      'name=$(basename "$0")',
      'cat > "$HOME/$name.txt"',
      'printf "%s\\n" "$@" > "$HOME/$name.args"',
      'pwd > "$HOME/$name.cwd"',
      fakeReview,
    ].join("\n");
    const bin = await rig.api.folder(".local/bin", { codex: script, claude: script });
    const project = await rig.api.folder("proyectos/web", { "suma.test.js": "it('suma', () => {});" });
    for (const who of ["codex", "claude"] as const) {
      await chmod(join(bin, who), 0o700);
      // Fail closed: the test must never talk to an actual CLI, even on developer machines.
      expect(await reviewerPath(who, project)).toBe(await realpath(join(bin, who)));
    }
    const modal = page.locator("#guard-dialog");
    await page.locator("#guard-open").click();
    await modal.getByRole("button", { name: "Vigilar esta carpeta" }).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await rig.api.folder("proyectos/web", { "suma.test.js": "it.skip('suma', () => {});" });
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal).toContainText("suma.test.js:1");
    const output = process.env.FV_GUARD_SHOTS;
    if (output) {
      await mkdir(output, { recursive: true });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({path:join(output,"reviewers.png")});
    }
    await modal.getByRole("button", {name:"Codex",exact:true}).click();
    await expect(modal.locator("pre")).toContainText("it.skip");
    await rig.api.folder("proyectos/web",{"later.json":"{}"});
    await modal.getByRole("button",{name:"Confirmar y enviar a Codex"}).click();
    await expect(modal).toContainText("No se envió nada");
    expect(await readdir(rig.api.home)).not.toContain("codex.txt");
    await rm(join(project,"later.json"));
    await modal.getByRole("button",{name:"Revisar ahora"}).click();
    await expect(modal).not.toContainText("No se envió nada");
    for (const who of ["codex", "claude"] as const) {
      const title = who === "codex" ? "Codex" : "Claude Code";
      await modal.getByRole("button", { name: title, exact: true }).click();
      await expect(modal.locator("pre")).toContainText("it.skip");
      await expect(modal.locator("#guard-send-plan")).toBeChecked();
      const packet = await modal.locator("pre").innerText();
      expect(await readdir(rig.api.home)).not.toContain(who + ".txt");
      const sent = page.waitForRequest((req) => req.url().endsWith("/guardian") && req.postDataJSON().action === "send");
      await modal.getByRole("button", { name: "Confirmar y enviar a " + title }).click();
      await expect(modal.locator("pre")).toHaveText("Revisión simulada de " + who + " <b>OK</b>");
      await expect(modal.locator("pre b")).toHaveCount(0);
      expect(await readFile(join(rig.api.home, who + ".txt"), "utf8")).toBe(packet);
      const args = await readFile(join(rig.api.home, who + ".args"), "utf8");
      expect(args).toContain(who === "codex" ? "--sandbox\nread-only" : "--tools\n\n--strict-mcp-config");
      expect(args).toContain(who==="codex"?"--json":"stream-json");
      const cwd = (await readFile(join(rig.api.home, who + ".cwd"), "utf8")).trim();
      expect(cwd).not.toContain(project);
      await expect(readdir(cwd)).rejects.toMatchObject({ code: "ENOENT" });
      if (who === "codex") {
        await rig.api.folder("proyectos/web", { "other.json": "{}" });
        await modal.getByRole("button",{ name: "Revisar ahora" }).click();
        await expect(modal).toContainText("Ha habido cambios desde esta revisión");
      }
      const replay = await rig.api.send("POST", "/app/api/projects/" + rig.pid + "/guardian", (await sent).postDataJSON());
      expect(replay.status).toBe(409);
    }
    await rig.api.folder("proyectos/web", { "suma.test.js": "it('suma', () => {});" });
    await rm(join(project,"other.json"));
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await expect(modal.locator("pre")).toHaveCount(0);
  } finally { await rig.close(); }
});
test("optional task limits flag unrelated edits, changed expected values and pinned tests; restoring them clears the alert", async ({page}) => {
  const rig = await projectRig(page, []);
  const modal = page.locator("#guard-dialog");
  try {
    const original = { "cesta/total.test.ts": "expect(total(2)).toBe(10);", "otra.json": "{}" };
    await rig.api.folder("proyectos/web", original);
    await page.locator("#guard-open").click();
    await modal.locator(".guard-limits summary").click();
    await modal.locator("#guard-scope").fill("../otro");
    await modal.getByRole("button", { name: "Vigilar esta carpeta" }).click();
    await expect(modal.getByRole("alert")).toContainText("ruta relativa");
    await expect(page.locator("#guard-scope")).toBeFocused();
    await modal.locator("#guard-scope").fill("cesta");
    await modal.locator("#guard-freeze").check();
    await modal.getByRole("button", { name: "Vigilar esta carpeta" }).click();
    await expect(modal).toContainText("Zona prevista · cesta");
    await rig.api.folder("proyectos/web", { "cesta/total.test.ts": "expect(total(2)).toBe(9);", "otra.json": "[]" });
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal.locator(".guard-issue")).toHaveCount(3);
    await expect(modal).toContainText("fuera de la zona");
    await expect(modal).toContainText("ahora espera otro resultado");
    await rig.api.folder("proyectos/web", original);
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal).toContainText("Los avisos anteriores ya no aparecen");
    await expect(modal.locator(".guard-issue")).toHaveCount(0);
  } finally { await rig.close(); }
});
test("inspect changed lines locally, refresh a stale view and keep a short activity trail", async ({ page }) => {
  const rig = await projectRig(page, []);
  const modal = page.locator("#guard-dialog");
  const calls: string[] = [];
  page.on("request", (req) => { if (req.url().endsWith("/guardian")) calls.push((req.postDataJSON() as { action: string }).action); });
  try {
    await rig.api.folder("proyectos/web", { "suma.test.js": "expect(suma(2, 3)).toBe(5);" });
    await page.locator("#guard-open").click();
    await modal.locator(".guard-limits summary").click();
    await modal.locator("#guard-goal").fill("Dos y tres deben sumar cinco.");
    await modal.getByRole("button", { name: "Vigilar esta carpeta" }).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await rig.api.folder("proyectos/web", { "suma.test.js": "expect(suma(2, 3)).toBe(4);\nconst password='should-never-appear';" });
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal).toContainText("ahora espera otro resultado");
    await expect(modal).not.toContainText("toBe(");
    await modal.getByRole("button", { name: "Ver cambios", exact: true }).click();
    const diff = modal.locator(".guard-diff");
    await expect(diff.locator('[data-diff="del"]')).toContainText("-1 expect(suma(2, 3)).toBe(5)");
    await expect(diff.locator('[data-diff="add"]').first()).toContainText("+1 expect(suma(2, 3)).toBe(4)");
    await expect(diff).not.toContainText("should-never-appear");
    await expect(diff).toBeFocused();
    expect(calls).toEqual(["start", "scan", "changes"]);
    await page.setViewportSize({ width: 320, height: 844 });
    await expect.poll(() => modal.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await rig.api.folder("proyectos/web", { "suma.test.js": "expect(suma(2, 3)).toBe(6);" });
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal).toContainText("ha cambiado desde que abriste esta vista");
    await modal.getByRole("button", { name: "Actualizar vista" }).click();
    await expect(diff).toContainText("toBe(6)");
    await expect(diff).not.toContainText("toBe(4)");
    await modal.getByRole("button", { name: "Ocultar cambios" }).click();
    await modal.getByRole("button", { name: "Preparar para copiar" }).click();
    await expect(modal.locator("pre")).toContainText("Dos y tres deben sumar cinco.");
    await modal.getByRole("button", { name: "Volver", exact: true }).click();
    await rig.api.folder("proyectos/web", { "suma.test.js": "expect(suma(2, 3)).toBe(5);" });
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await modal.locator(".guard-history summary").click();
    await expect(modal.locator(".guard-history li")).toHaveCount(3);
    await expect(modal.locator(".guard-history li").first()).toContainText("Vuelta al estado inicial");
    await expect(modal.locator(".guard-history")).not.toContainText("toBe(");
    await expect(modal.locator(".guard-history li").first()).toContainText("Ya no aparece");
    await rig.api.folder("proyectos/web", { "suma.test.js": "expect(suma(2, 3)).toBe(4);" });
    await modal.getByRole("button", { name: "Revisar ahora" }).click();
    await expect(modal).toContainText("Ha vuelto un aviso anterior");
    await expect(modal.locator(".guard-history li").first()).toContainText("Vuelve el aviso");
    await modal.getByRole("button", { name: "Dejar de vigilar" }).click();
    await expect(modal.locator(".guard-history")).toHaveCount(0);
    expect(calls).not.toContain("send");
  } finally { await rig.close(); }
});
test("the project monitor links a numerical regression to its test, suggests the other CLI and accepts a full repair", async ({page}) => {
  test.skip(process.platform === "win32", "POSIX stand-in for the local CLI");
  const rig = await projectRig(page, [], {plane:{features:async()=>({nativePicker:false,sandboxEngine:undefined,webShell:true})}});
  try {
    const original = {"envio.js":"function envio(total) {\n  return total >= 50 ? 0 : 4.99;\n}\n","envio.test.js":"expect(envio(50)).toBe(0);\n"};
    const changed = {"envio.js":original["envio.js"].replace(">=",">"),"envio.test.js":"expect(envio(50)).toBe(4.99);\n"};
    const folder = await rig.api.folder("proyectos/web",original);
    const dummy = "#!/bin/sh\nexit 1\n";
    const dir = await rig.api.folder(".local/bin",{codex:dummy,claude:dummy});
    for(const who of ["codex","claude"] as const){
      await chmod(join(dir,who),0o700);
      expect(await reviewerPath(who,folder)).toBe(await realpath(join(dir,who)));
    }
    const modal = page.locator("#guard-dialog");
    const calls: string[] = [];
    page.on("request",r=>{if(r.url().endsWith("/guardian"))calls.push((r.postDataJSON() as {action:string}).action);});
    await page.locator("#guard-open").click();
    for(const who of ["codex","claude"]){
      const other = who==="codex"?"Claude Code":"Codex";
      await modal.locator("#guard-writer").selectOption(who);
      await expect(modal.locator("#guard-writer-hint")).toContainText(other);
      await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
      await expect(modal).toContainText("Esperando el primer cambio");
      await rig.api.folder("proyectos/web",changed);
      await modal.getByRole("button",{name:"Revisar ahora"}).click();
      await expect(modal.locator(".lab-link")).toContainText("envio.test.js:1");
      await expect(modal.locator(".guard-proof")).toContainText("0 → 4,99");
      await modal.locator(".lab-probe summary").click();
      await expect(modal.locator(".lab-probes .lab-pivot td")).toHaveText(["0","4,99"]);
      const amount = modal.getByLabel("Probar otro valor");
      await amount.fill("50,00");
      await expect(modal.locator(".lab-verdict")).toHaveText("Antes 0 · Ahora 4,99");
      await amount.fill("49.985");
      await expect(modal.locator(".lab-verdict")).toHaveText("Sin cambio · 4,99");
      for(const width of [1440,390,320]){
        await page.setViewportSize({width,height:width>600?950:844});
        await expect.poll(()=>modal.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      }
      await modal.getByRole("button",{name:"Preparar revisión con "+other}).click();
      await expect(modal.locator("pre")).toContainText("envio.test.js");
      await expect(modal.getByRole("button",{name:"Confirmar y enviar a "+other})).toBeVisible();
      await modal.getByRole("button",{name:"Volver",exact:true}).click();
      await rig.api.folder("proyectos/web",original);
      await modal.getByRole("button",{name:"Revisar ahora"}).click();
      await expect(modal).toContainText("Esperando el primer cambio");
      await expect(modal.locator(".guard-proof")).toHaveCount(0);
      await modal.getByRole("button",{name:"Dejar de vigilar"}).click();
    }
    expect(calls.filter(s=>s==="preview")).toHaveLength(2);
    expect(calls).not.toContain("send");
  } finally { await rig.close(); }
});

test("Guardian opens from home, compares actual changes locally and never submits a pasted patch", async ({page}) => {
  const rig = await projectRig(page, []);
  const marker = "UNSENT_CANARY_7864";
  const leak: string[] = [];
  page.on("request",r=>{if ((r.postData()??"").includes(marker)||r.url().includes(marker)) leak.push(r.url())});
  try {
    await page.goto(rig.origin+"/#/");
    await page.locator('[data-page="home"] .try-guardian').click();
    const root = page.locator("#guardian");
    await expect(root.locator("h1")).toHaveText("Guardián");
    await expect(root.locator(".lab-watch")).toBeVisible();
    await expect.poll(()=>root.locator(".lab-stage").evaluate(el=>el.clientWidth)).toBeGreaterThan(480);
    await expect(root.locator(".lab-price")).toHaveText(["0,00 €","4,99 €"]);
    await root.locator(".lab-amount").first().click();
    await expect(root.locator(".lab-price")).toHaveText(["4,99 €","4,99 €"]);
    await root.getByRole("button",{name:"Probar la corrección"}).click();
    await expect(root.locator(".lab-price")).toHaveText(["0,00 €","0,00 €"]);
    await root.getByRole("button",{name:"Probar mis cambios"}).click();
    const field = root.locator("#lab-paste");
    const run = root.getByRole("button",{name:"Analizar en local"});
    await expect(field).toBeFocused();
    await root.getByRole("button",{name:"Cargar ejemplo"}).click();
    await run.click();
    await expect(root.locator(".lab-link")).toContainText("envio.test.js:6");
    await root.locator(".lab-probe summary").click();
    await expect(root.locator(".lab-probes .lab-pivot td")).toHaveText(["0","4,99"]);
    const probe = root.getByLabel("Probar otro valor");
    await probe.fill("0x32");
    await expect(probe).toHaveAttribute("aria-invalid","true");
    await expect(root.locator(".lab-verdict")).toContainText("decimal");
    await probe.fill("50");
    await expect(root.locator(".lab-verdict")).toHaveText("Antes 0 · Ahora 4,99");
    await probe.fill("50.000001");
    await expect(root.locator(".lab-verdict")).toHaveText("Sin cambio · 0");
    await field.fill("-return n >= -2;\n+return n >= 3;");
    await run.click();
    await root.locator(".lab-probe summary").click();
    await probe.fill("-1,75");
    await expect(root.locator(".lab-verdict")).toHaveText("Antes Verdadero · Ahora Falso");
    await probe.fill("3");
    await expect(root.locator(".lab-verdict")).toHaveText("Sin cambio · Verdadero");
    await probe.fill("");
    await expect(root.locator(".lab-verdict")).toBeEmpty();
    await field.fill("+test.skip('"+marker+"',()=>{})");
    await expect(root.locator(".lab-results")).toHaveCount(0);
    await run.click();
    await expect(root.locator(".lab-result")).toHaveCount(1);
    await root.locator(".lab-results > .lab-brief summary").click();
    await expect(root.locator(".lab-brief pre")).not.toContainText(marker);
    await field.fill("+a".repeat(120001));
    await expect(run).toBeDisabled();
    await root.getByRole("button",{name:"Borrar"}).click();
    await expect(field).toHaveValue("");
    await root.locator("input[type=file]").setInputFiles({name:"fake.diff",mimeType:"text/plain",buffer:Buffer.from("--- a/t\n+++ b/<img src=x>.test.js\n@@ -0,0 +1 @@\n+it.only('"+marker+"')")});
    await expect(run).toBeEnabled();
    await run.click();
    await expect(root.locator(".lab-result code")).toContainText("<img src=x>.test.js:1");
    await expect(root.locator(".lab-result img")).toHaveCount(0);
    await field.fill("Binary files a and b differ");
    await run.click();
    await expect(root.locator(".lab-empty")).toContainText("binarios");
    await field.fill("+return true;");
    await run.click();
    await expect(root.locator(".lab-results h3")).toHaveText("Sin avisos en estas líneas");
    // All three scratch fields should survive a language change, even when detached.
    await root.locator(".lab-vs").click();
    await root.locator(".versus-toggle").click();
    await root.locator("#versus-A").fill("+"+marker+"A");
    await root.locator("#versus-B").fill("+"+marker+"B");
    await root.locator(".versus-toggle").click();
    await root.locator(".lab-tab").first().click();
    await page.locator('button[data-lang="en"]:visible').first().click();
    await expect(root.locator(".duet")).toBeVisible();
    await root.locator(".lab-vs").click();
    await expect(root.locator("#versus-A")).toHaveCount(0);
    await root.locator(".versus-toggle").click();
    await expect(root.locator("#versus-A")).toHaveValue("+"+marker+"A");
    await expect(root.locator("#versus-B")).toHaveValue("+"+marker+"B");
    await root.locator(".lab-tab").nth(1).click();
    await expect(field).toHaveValue("+return true;");
    await root.getByRole("button",{name:"Clear",exact:true}).click();
    await page.locator('button[data-lang="es"]:visible').first().click();
    await expect(field).toHaveValue("");
    await page.goto(rig.origin+"/#/");
    await expect(root.locator("textarea")).toHaveCount(0);
    expect(leak).toEqual([]);
  } finally {await rig.close();}
});
