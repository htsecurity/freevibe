import { replyLines, testPlans } from "./reviewer-events.js";
import {test,expect,type Page} from "@playwright/test";
import {chmod,mkdir,readFile,realpath,readdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {projectRig,type ProjectRig} from "./project-rig.js";
import {reviewerPath} from "../../src/guardian/reviewer.js";

const path="precio.js";
const source="export const envio = total => total >= 50 ? 0 : 4.99;\n";
const modelTask="Simplificar los gastos de envío.";
async function install(rig:ProjectRig):Promise<string> {
  const script=[
    "#!/bin/sh","set -eu",'test -z "$(ls -A)"','name=$(basename "$0")',testPlans,
    'cat > "$HOME/$name.txt"','echo "$name" >> "$HOME/start"',
    'while [ ! -f "$HOME/$name.release" ]; do sleep 0.1; done',
    'cat "$HOME/$name.reply"',
  ].join("\n");
  const bin=await rig.api.folder(".local/bin",{codex:script,claude:script});
  const project=await rig.api.folder("proyectos/web",{[path]:source,"otro.js":"const token='uncopied';","private.json":"{}"});
  for(const name of ["codex","claude"] as const) {
    await chmod(join(bin,name),0o700);
    expect(await reviewerPath(name,project)).toBe(await realpath(join(bin,name)));
  }
  await writeFile(join(rig.api.home,"codex.reply"),replyLines("codex",JSON.stringify({summary:"Cambiar el límite",edits:[{find:">= 50",replace:"> 50"}]})));
  await writeFile(join(rig.api.home,"claude.reply"),replyLines("claude",JSON.stringify({summary:"Extraer la tarifa",edits:[{find:"export const",replace:"const tarifa = 4.99;\nexport const"},{find:" : 4.99;",replace:" : tarifa;"}]})));
  return join(project,path);
}

async function begin(page:Page):Promise<void> {
  const modal=page.locator("#proposals");
  await page.locator('[data-route="equipo"]').click();
  await page.locator(".team-item").getByRole("button",{name:"Comparar soluciones"}).click();
  await expect(modal.locator("#proposal-file")).toHaveValue(path);
  await expect(modal.locator("#proposal-file option")).toHaveCount(2);
  await modal.locator("#proposal-task").fill(modelTask);
  await modal.locator("#proposal-prepare").click();
  await expect(modal.locator("#proposal-plan")).toBeChecked();
  await expect(modal.locator("pre")).toContainText(modelTask);
  await expect(modal.locator("pre")).not.toContainText("uncopied");
  await expect(modal.locator("pre")).toContainText("total >= 50");
}

async function snap(page:Page,title:string):Promise<void> {
  if(process.env.FV_DUO_SHOTS && test.info().project.name==="chromium") {
    await mkdir(process.env.FV_DUO_SHOTS,{recursive:true});
    await page.screenshot({path:join(process.env.FV_DUO_SHOTS,title+".png"),animations:"disabled"});
  }
}

test("two simultaneous answers can be compared blind and handed to the correct unsent draft",async({page})=>{
  test.skip(process.platform==="win32","POSIX stand-in");
  const rig=await projectRig(page,[],{plane:{features:async()=>({webShell:true,nativePicker:false,sandboxEngine:undefined})}});
  const calls:string[]=[];
  let submitted=false;
  page.on("request",r=>{
    if(r.url().endsWith("/proposals")) calls.push(String(r.postDataJSON().action));
    if(r.url().endsWith("/input")) submitted=true;
  });
  const modal=page.locator("#proposals");
  const home=rig.api.home;
  try {
    const file=await install(rig);
    await begin(page);
    expect(calls).toEqual(["files","prepare"]);
    expect(await readdir(home)).not.toContain("start");
    const approved=await modal.locator("pre").innerText();
    await modal.locator("#proposal-blind").check();
    await modal.locator("#proposal-approve").click();
    await expect(modal.locator(".solution[data-state=working]")).toHaveCount(2);
    await expect(modal.locator(".solution h3")).toHaveText(["Opción A","Opción B"]);
    await expect.poll(async()=> (await readFile(join(home,"start"),"utf8").catch(()=>"")).trim().split("\n").sort()).toEqual(["claude","codex"]);
    for(const name of ["codex","claude"]) expect(await readFile(join(home,name+".txt"),"utf8")).toBe(approved);
    await writeFile(join(home,"claude.release"),"ok");
    await expect(modal.locator(".solution[data-state=ready]")).toHaveCount(1);
    await modal.getByRole("button",{name:"Seguir en segundo plano"}).click();
    await expect(page.locator(".team-stats")).toContainText("Preparando 2 propuestas");
    await writeFile(join(home,"codex.release"),"ok");
    await expect(page.locator(".team-stats")).toContainText("Propuestas listas");
    await page.locator(".team-item").getByRole("button",{name:"Ver comparación"}).click();
    await expect(modal.locator(".solution[data-state=ready]")).toHaveCount(2);
    await expect(modal.locator(".guard-issue")).toContainText("50");
    await expect(modal.locator(".solution h3")).toHaveText(["Opción A","Opción B"]);
    await modal.getByRole("button",{name:"Mostrar nombres"}).click();
    await expect(modal.locator(".solution").filter({hasText:"Extraer la tarifa"}).locator("h3")).toHaveText("Claude Code");
    await snap(page,"comparison-answers");
    await modal.getByRole("button",{name:"Ocultar nombres"}).click();
    await expect(modal.locator(".solution h3")).toHaveText(["Opción A","Opción B"]);
    const selected=modal.locator(".solution").filter({hasText:"Extraer la tarifa"});
    const download=page.waitForEvent("download");
    await selected.getByRole("button",{name:"Descargar .diff"}).click();
    const item=await download;
    expect(item.suggestedFilename()).toBe("freevibe-claude.diff");
    expect(await readFile(await item.path(),"utf8")).toContain("+const tarifa");
    await selected.getByRole("button",{name:"Pasar al borrador"}).click();
    await expect(page.locator("#proj-prompt")).toHaveValue(/\+const tarifa = 4\.99;/u);
    expect(submitted).toBe(false);
    expect(await readFile(file,"utf8")).toBe(source);
    expect(calls.filter(s=>s==="run")).toHaveLength(1);
  } finally {await rig.close();}
});

test("the second plan signs out after preview and neither tool gets the file",async({page})=>{
  test.skip(process.platform==="win32","POSIX stand-in");
  const rig=await projectRig(page,[],{plane:{features:async()=>({webShell:true,nativePicker:false,sandboxEngine:undefined})}});
  try {
    await install(rig);
    await begin(page);
    const plan=page.locator("#proposal-plan");
    await plan.uncheck();
    await expect(page.locator("#proposal-plan-detail")).toContainText("cargos por API");
    await plan.check();
    await writeFile(join(rig.api.home,"claude.off"),"");
    await page.locator("#proposal-approve").click();
    await expect(page.locator("#proposals [role=alert]")).toContainText("No se ha enviado ninguna revisión.");
    const files=await readdir(rig.api.home);
    for(const file of ["start","codex.txt","claude.txt"]) expect(files).not.toContain(file);
  } finally {await rig.close();}
});

test("changes between preview and consent prevent both launches",async({page})=>{
  test.skip(process.platform==="win32","POSIX stand-in");
  const rig=await projectRig(page,[],{plane:{features:async()=>({webShell:true,nativePicker:false,sandboxEngine:undefined})}});
  try {
    const file=await install(rig);
    await begin(page);
    await writeFile(file,source+"// otra versión\n");
    await page.locator("#proposal-approve").click();
    await expect(page.locator("#proposals [role=alert]")).toContainText("Ha cambiado el archivo");
    expect(await readdir(rig.api.home)).not.toContain("start");
  } finally {await rig.close();}
});

test("the built-in sample is local and the team, review and comparison controls fit small screens",async({page})=>{
  const rig=await projectRig(page,[]);
  const calls:string[]=[];
  page.on("request",r=>{if(r.url().endsWith("/proposals")) calls.push(r.url());});
  try {
    await page.emulateMedia({colorScheme:"dark"});
    await page.locator('[data-route="equipo"]').click();
    await page.locator(".team-split button").click();
    const modal=page.locator("#proposals");
    await expect(modal.locator(".solution h3")).toHaveText(["Opción A","Opción B"]);
    await expect(modal.locator(".solution").first()).toContainText("4,99");
    for(const width of [1440,390,320]) {
      await page.setViewportSize({width,height:width>600?950:844});
      await expect.poll(()=>modal.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
      await expect.poll(()=>page.locator("#equipo").evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
      await snap(page,"comparison-demo-"+width);
    }
    await modal.getByRole("button",{name:"Elegir Opción B"}).click();
    await expect(modal.getByRole("status")).toContainText("sigue teniendo envío gratis");
    await modal.getByRole("button",{name:"Volver"}).click();
    expect(calls).toEqual([]);
  } finally {await rig.close();}
});
test("quick search ignores accents, works with the keyboard and does not resume or send a conversation",async({page})=>{
  const rig=await projectRig(page,[]);
  const calls:string[]=[];
  page.on("request",r=>{if(r.method()==="POST" && /\/(resume|input|proposals|guardian)$/u.test(r.url())) calls.push(r.url());});
  try {
    await page.locator("#proj-prompt").fill("borrador local");
    await page.keyboard.press("Control+k");
    await expect(page.locator("#quick-input")).toBeFocused();
    await page.locator("#quick-input").fill("guardian aqui");
    await expect(page.locator("#quick-results [role=option]")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.locator("#guard-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#guard-dialog")).toBeHidden();
    await expect(page.locator("#proj-prompt")).toHaveValue("borrador local");
    await page.locator("#quick-open").click();
    await page.locator("#quick-input").fill("sin coincidencias 3535");
    await expect(page.locator("#quick-status")).toContainText("Sin resultados");
    await page.locator("#quick-input").fill("equipo");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await expect(page.locator("#quick-results [aria-selected=true]")).toContainText("Equipo");
    await snap(page,"palette");
    await page.keyboard.press("Enter");
    await expect(page.locator("#equipo")).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.locator("#quick-input").fill("web");
    await expect(page.locator("#quick-results [aria-selected=true]")).toContainText("web");
    await page.keyboard.press("Enter");
    await expect(page.locator("#proj-prompt")).toBeVisible();
    expect(calls).toEqual([]);
  } finally {await rig.close();}
});
test("comparing pasted patches is local, bounded and keeps both texts on language switch",async({page})=>{
  const rig=await projectRig(page,[]);
  const marker="PRIVATE_DUEL_68439";
  const leaks:string[]=[];
  page.on("request",r=>{if(r.url().includes(marker)||r.postData()?.includes(marker)) leaks.push(r.url());});
  try {
    await page.locator('[data-route="guardian"]').click();
    await page.locator(".lab-vs").click();
    await expect(page.locator(".duet")).toBeHidden();
    await page.getByRole("button",{name:"Elijo A"}).click();
    await expect(page.locator(".versus-report > p")).toContainText("4,99");
    await expect(page.locator(".versus-report .versus-option").first()).toContainText("0 → 4,99");
    await expect(page.locator(".versus-report .versus-option").last()).toContainText("Sin avisos");
    await page.locator(".versus-toggle").click();
    const a=page.locator("#versus-A");
    const b=page.locator("#versus-B");
    const first="-let a = 1;\n+debugger; // "+marker;
    const second="--- a/file.js\n+++ b/file.js\n@@ -1,2 +1,2 @@\n-absent\n+broken";
    await a.fill(first);
    await b.fill(second);
    await page.getByRole("button",{name:"Comparar en local"}).click();
    await expect(page.locator(".versus-report .versus-option").last()).toContainText("parcial");
    await expect(page.locator(".versus-report")).not.toContainText(marker);
    await page.locator('button[data-lang="en"]:visible').first().click();
    await expect(a).toHaveValue(first);
    await expect(b).toHaveValue(second);
    await b.fill("x".repeat(240001));
    await expect(b).toHaveAttribute("aria-invalid","true");
    await expect(page.getByRole("button",{name:"Compare locally"})).toBeDisabled();
    await page.getByRole("button",{name:"Clear both"}).click();
    await expect(a).toHaveValue("");
    await expect(b).toHaveValue("");
    expect(leaks).toEqual([]);
  } finally {await rig.close();}
});
