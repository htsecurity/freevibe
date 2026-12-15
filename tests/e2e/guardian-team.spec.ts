import { fakeReview } from "./reviewer-events.js";
import { test, expect, type Page } from "@playwright/test";
import { chmod, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reviewerPath } from "../../src/guardian/reviewer.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const project = "proyectos/web";
const original = {"envio.js":"function envio(total) {\n  return total >= 50 ? 0 : 4.99;\n}\n"};
const feature = (webShell:boolean)=>({plane:{features:async()=>({nativePicker:false,sandboxEngine:undefined,webShell})}});
const captures = process.env.FV_DUO_SHOTS;

async function shot(page:Page,name:string):Promise<void> {
  if (!captures || test.info().project.name!=="chromium") return;
  await mkdir(captures,{recursive:true});
  await page.screenshot({path:join(captures,name+".png"),animations:"disabled"});
}

/** Both executables are in the test account. Refuse to start if resolution could ever use a real CLI. */
async function standins(rig:ProjectRig):Promise<void> {
  const script = [
    "#!/bin/sh","set -eu",
    'test -z "$(ls -A)"',
    'name=$(basename "$0")',
    'if [ "$1" = "app-server" ]; then exit 1; fi',
    'if [ "$*" = "login status" ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi',
    'if [ "$*" = "--safe-mode auth status --json" ]; then echo \'{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}\'; exit 0; fi',
    'echo "$name" >> "$HOME/calls"',
    'cat > "$HOME/$name.txt"',
    'while [ ! -f "$HOME/$name.done" ]; do sleep 0.1; done',
    fakeReview,
  ].join("\n");
  const bin=await rig.api.folder(".local/bin",{codex:script,claude:script});
  const folder=await rig.api.folder(project,original);
  for (const who of ["codex","claude"] as const) {
    await chmod(join(bin,who),0o700);
    expect(await reviewerPath(who,folder)).toBe(await realpath(join(bin,who)));
  }
}

async function consent(page:Page,writer:"claude"|"codex",cap:string): Promise<void> {
  const modal = page.locator("#guard-dialog");
  await page.locator("#guard-open").click();
  await modal.locator("#guard-writer").selectOption(writer);
  await modal.locator("#guard-connect").click();
  await expect(modal.locator(".duo-member strong")).toHaveText(writer==="codex"?["Codex","Claude Code"]:["Claude Code","Codex"]);
  await modal.locator("#guard-cap").selectOption(cap);
  await expect(modal.locator("#guard-plan")).toBeChecked();
  await expect(modal.locator("#guard-disclosure")).toContainText("generar cargos");
  await modal.locator(".guard-limits summary").click();
  await modal.locator("#guard-goal").fill("El envío es gratis desde 50 €.");
  await modal.locator(".guard-limits summary").click();
  await shot(page,"confirm-"+writer);
  await modal.locator("#guard-authorize").click();
  await expect(modal.locator(".duo-status")).toContainText("Esperando cambios");
  await page.locator("#guard-close").click();
}

test("automatic review follows edits across routes, coalesces updates and marks an older reply", async ({page})=>{
  test.skip(process.platform==="win32","POSIX stand-in");
  test.setTimeout(60_000);
  const rig=await projectRig(page,[],feature(true));
  const home=rig.api.home;
  const calls:string[]=[];
  const watches=new Map<string,string>();
  page.on("request",r=>{
    if(!r.url().endsWith("/guardian")) return;
    const body=r.postDataJSON() as {action:string;id?:string};
    calls.push(body.action);
    if(body.id && body.action!=="stop") watches.set(r.url(),body.id);
  });
  const statuses=async () => {
    const values:number[]=[];
    for (const [url,id] of watches) {
      values.push(await page.evaluate(async({url,id})=>{
        const headers={"content-type":"application/json","x-fv-app":window.localStorage.getItem("freevibe.app") ?? ""};
        return (await fetch(url,{headers,method:"POST",body:JSON.stringify({action:"scan",id})})).status;
      },{url,id}));
    }
    return values;
  };
  try {
    await standins(rig);
    await consent(page,"codex","3");
    expect(calls.slice(0,2)).toEqual(["options","start"]);
    expect(await readdir(home)).not.toContain("calls");
    const other=await rig.api.openTrusted("proyectos/tienda",{"tema.js":"const theme = 1;"});
    await page.goto(rig.origin+"/#/p/"+other);
    await expect(page.locator("#proj-path")).toContainText("tienda");
    await page.locator("#guard-open").click();
    await page.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(page.locator("#guard-dialog")).toContainText("Esperando el primer cambio");
    await page.locator("#guard-close").click();
    await rig.api.folder(project,{"envio.js":original["envio.js"].replace("4.99","5.99")});
    await page.locator('a[data-route="equipo"]').click();
    const card=page.locator('.team-item[data-pid="'+rig.pid+'"]');
    await expect(page.locator(".team-item")).toHaveCount(2);
    await expect(card).toContainText("Revisando v",{timeout:16_000});
    const packet=await readFile(join(home,"claude.txt"),"utf8");
    expect(packet).toContain("El envío es gratis desde 50 €.");
    expect(packet).toContain("5.99");
    expect(packet).not.toContain("tema.js");
    await rig.api.folder(project,{"envio.js":original["envio.js"].replace(" >= 50 ? 0 : 4.99",">50?0:4.99")});
    await expect(card).toContainText("en cola",{timeout:9_000});
    await expect(card).toContainText("aviso");
    await shot(page,"team-busy");
    await page.locator("#team-search").fill("claude");
    await expect(page.locator(".team-item")).toHaveCount(1);
    await page.locator("#team-search").fill("");
    await card.getByRole("button",{name:"Ver revisión"}).click();
    const modal=page.locator("#guard-dialog");
    await expect(modal.locator(".duo-status")).toContainText("en cola");
    await shot(page,"duo-queue");
    await writeFile(join(home,"claude.done"),"ok");
    await expect(modal.locator(".duo-status .guard-stale")).toBeVisible({timeout:5_000});
    await expect(modal.locator(".duo-reply b")).toHaveCount(0);
    await expect(modal.locator("#guard-handoff")).toHaveCount(0);
    await expect(modal.locator(".duo-status")).toContainText("Revisión lista",{timeout:25_000});
    await expect(modal.locator(".duo-status .guard-stale")).toHaveCount(0);
    await expect(modal.locator(".duo-reply")).toContainText("<b>OK</b>");
    expect(await readFile(join(home,"claude.txt"),"utf8")).toContain("total>50");
    expect((await readFile(join(home,"calls"),"utf8")).trim()).toBe("claude\nclaude");
    await modal.getByRole("button",{name:"Pausar revisor"}).click();
    await expect(modal.locator(".duo-status")).toContainText("En pausa");
    await modal.getByRole("button",{name:"Reanudar envíos"}).click();
    await expect(modal.locator(".duo-status")).toContainText("2/3 intentos");
    await expect(modal.locator(".duo-status")).toContainText("Revisión lista");
    await page.locator("#guard-close").click();
    await page.locator('a[data-route="equipo"]').click();
    await page.locator("#team-pause").click();
    await expect(card).toContainText("En pausa");
    expect(calls).not.toContain("send");
    expect(calls).not.toContain("preview");
    expect(calls.filter(s=>s==="start")).toHaveLength(2);
    expect(await statuses()).toEqual([200,200]);
    await page.reload();
    await expect(page.locator(".team-item")).toHaveCount(2);
    await expect(page.locator("#team-pause")).toBeHidden();
    // Chromium can detach the old frame before Playwright sees keepalive requests. Check actual ownership on the server.
    await expect.poll(statuses).toEqual([409,409]);
  } finally {await rig.close();}
});

test("Claude can write while Codex reviews with a hard one-request limit and local checks continue",async({page})=>{
  test.skip(process.platform==="win32","POSIX stand-in");
  const rig=await projectRig(page,[],feature(true));
  try {
    await standins(rig);
    await consent(page,"claude","1");
    await writeFile(join(rig.api.home,"codex.done"),"ok");
    await rig.api.folder(project,{"envio.js":original["envio.js"].replace(">=",">")});
    const live=page.locator("#guard-live");
    await expect(live).toContainText("Revisión lista",{timeout:17_000});
    await expect(live).toContainText("1/1");
    await live.click();
    await expect(page.locator(".duo-reply")).toContainText("simulada de codex");
    await page.locator("#guard-handoff").click();
    await expect(page.locator("#proj-prompt")).toHaveValue(/Avisos locales.*envio\.js.*4,99.*simulada de codex/s);
    await live.click();
    await rig.api.folder(project,{"envio.js":"let x = ;"});
    await expect(page.locator(".duo-status")).toContainText("Límite alcanzado",{timeout:9_000});
    await expect(page.locator(".guard-issue").first()).toContainText("envio.js");
    await expect(page.locator(".duo-status .guard-stale")).toBeVisible();
    await expect(page.locator("#guard-handoff")).toHaveCount(0);
    expect((await readFile(join(rig.api.home,"calls"),"utf8")).trim()).toBe("codex");
    await page.getByRole("button",{name:"Dejar de vigilar"}).click();
    await expect(live).toBeHidden();
    await page.locator("#guard-close").click();
    await page.locator('[data-route="uso"]').click();
    await page.locator("#qm-tab-tokens").click();
    await expect(page.locator(".qm-total strong")).toHaveText("76");
    await expect(page.locator(".qm-reviews")).toContainText("76 tokens");
    expect(await page.locator("#uso").textContent()).not.toContain("envio.js");
    expect((await readFile(join(rig.api.home,"calls"),"utf8")).trim()).toBe("codex");
  } finally {await rig.close();}
});

test("pair setup is explicit and unavailable tools offer a local alternative",async({page})=>{
  const rig=await projectRig(page,[],feature(false));
  const calls:string[]=[];
  page.on("request",r=>{if(r.url().endsWith("/guardian")) calls.push(String(r.postDataJSON().action));});
  try {
    await page.locator("#guard-open").click();
    const modal=page.locator("#guard-dialog");
    await expect(modal.locator("#guard-connect")).toBeVisible();
    expect(calls).toEqual([]);
    await shot(page,"setup");
    await modal.locator("#guard-connect").click();
    await expect(modal).toContainText("Claude Code no está disponible");
    await modal.locator("#guard-swap").click();
    await expect(modal).toContainText("Codex no está disponible");
    await expect(modal.locator("#guard-authorize")).toHaveCount(0);
    await modal.getByRole("button",{name:"Volver al modo local"}).click();
    expect(calls).toEqual(["options"]);
    await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    expect(calls).toEqual(["options","start"]);
  } finally {await rig.close();}
});
test("line comments stay private, survive polling and leave old revisions out of the handoff",async({page})=>{
  const rig=await projectRig(page,[],feature(false));
  const modal=page.locator("#guard-dialog");
  const leaks:string[]=[];
  const marker="ESTRICTAMENTELOCAL6891";
  page.on("request",r=>{if(r.url().includes(marker)||r.postData()?.includes(marker)) leaks.push(r.url());});
  try {
    await rig.api.folder(project,{...original,"color.js":"const color = 1;"});
    await page.locator("#guard-open").click();
    await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await rig.api.folder(project,{"envio.js":original["envio.js"].replace(">=",">"),"color.js":"const color = 2;"});
    await modal.getByRole("button",{name:"Revisar ahora"}).click();
    await modal.locator("#guard-inspect").click();
    const diff=modal.locator(".guard-diff");
    const add=diff.locator('[data-diff="add"]').filter({hasText:"return"});
    const del=diff.locator('[data-diff="del"]').filter({hasText:"return"});
    await expect(add).toHaveCount(1);
    const select=modal.locator("#guard-file-filter");
    await select.selectOption({label:'"envio.js"'});
    await expect(diff).not.toContainText("color.js");
    await del.click();
    const input=modal.locator("#guard-comment-text");
    const saveNote=modal.getByRole("button",{name:"Guardar nota"});
    await expect(saveNote).toBeDisabled();
    const beat=page.waitForResponse(r=>r.url().endsWith("/guardian") && r.request().postDataJSON().action==="scan");
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await beat;
    await expect(saveNote).toBeDisabled();
    await input.fill("Conservar el límite original "+marker);
    await input.press("Control+Enter");
    await expect(del).toBeFocused();
    await del.press("ArrowDown");
    await expect(add).toBeFocused();
    await add.press("Enter");
    await input.fill("Cubrir 49, 50 y 51 euros.");
    await modal.getByRole("button",{name:"Guardar nota"}).click();
    await expect(modal.locator(".review-note")).toHaveCount(2);
    await modal.getByRole("button",{name:"Resolver",exact:true}).first().click();
    await modal.locator(".guard-pr summary").click();
    await expect(modal.locator(".guard-pr")).toContainText("Cubrir 49");
    await expect(modal.locator(".guard-pr")).not.toContainText(marker);
    await modal.getByRole("button",{name:"Reabrir",exact:true}).click();
    await expect(modal.locator(".guard-pr")).toContainText(marker);
    await modal.locator(".guard-pr summary").click();
    await add.click();
    await input.fill("Mantener lo que estoy escribiendo.");
    await rig.api.folder(project,{"color.js":"const color = 3;"});
    await expect(modal.locator(".guard-lines")).toContainText("ha cambiado desde",{timeout:8000});
    await expect(input).toHaveValue("Mantener lo que estoy escribiendo.");
    await expect(input).toBeFocused();
    await input.press("Control+Enter");
    await expect(modal.locator(".review-note[data-status=stale]")).toHaveCount(2);
    await expect(modal.getByRole("button",{name:"Pasar al borrador"})).toHaveCount(0);
    await modal.getByRole("button",{name:"Actualizar vista"}).click();
    await add.click();
    await input.fill("Con 50 euros debe seguir siendo gratis.");
    await modal.getByRole("button",{name:"Guardar nota"}).click();
    await del.click();
    await input.fill("Este era el contrato de la tienda.");
    await modal.getByRole("button",{name:"Guardar nota"}).click();
    await modal.locator(".guard-lines").scrollIntoViewIfNeeded();
    await shot(page,"review-notes");
    await page.locator("#guard-close").click();
    await page.locator("#guard-open").click();
    await expect(modal.locator(".review-note")).toHaveCount(4);
    await modal.getByRole("button",{name:"Pasar al borrador"}).click();
    const draft=page.locator("#proj-prompt");
    await expect(draft).toHaveValue(/envio\.js:\+2.*gratis/u);
    await expect(draft).toHaveValue(/envio\.js:−2.*contrato/u);
    await expect(draft).not.toHaveValue(new RegExp(marker,"u"));
    expect(leaks).toEqual([]);
    await page.locator("#guard-open").click();
    await modal.getByRole("button",{name:"Dejar de vigilar"}).click();
    await expect(modal.locator(".review-note")).toHaveCount(0);
  } finally {await rig.close();}
});
test("the walkthrough preserves the chosen roles and shows both paths before any submission",async({page})=>{
  const rig=await projectRig(page,[],feature(false));
  const calls:string[]=[];
  page.on("request",r=>{if(r.url().endsWith("/guardian")) calls.push(String(r.postDataJSON().action));});
  try {
    await page.goto(rig.origin+"/#/guardian");
    await page.locator("#guardian .duet-swap").click();
    await page.locator("#guardian .duet-step").nth(2).click();
    for(const lang of ["en","es"]) {
      await page.locator('button[data-lang="'+lang+'"]:visible').first().click();
      await expect(page.locator("html")).toHaveAttribute("lang",lang==="es"?"es-ES":"en");
      await expect(page.locator("#guardian .duet")).toHaveAttribute("data-step","2");
    }
    await expect(page.locator(".duet-person strong").first()).toHaveText("Claude Code");
    await page.locator(".lab-watch").click();
    await expect(page.locator("#guard-hint")).toBeVisible();
    await page.locator(".pick-recent").first().click();
    const modal=page.locator("#guard-dialog");
    await expect(modal.locator("#guard-writer")).toHaveValue("claude");
    await expect(modal.locator(".duo-invite")).toContainText("Claude Code escribe y Codex revisa");
    for (const [width,height] of [[1280,720],[390,844],[320,720]] as const) {
      await page.setViewportSize({width,height});
      await expect.poll(()=>modal.evaluate(d=>d.scrollWidth-d.clientWidth)).toBeLessThanOrEqual(1);
      await expect(modal.locator("#guard-connect")).toBeInViewport({ratio:1});
      await expect(modal.getByRole("button",{name:"Vigilar esta carpeta"})).toBeInViewport({ratio:1});
      await shot(page,"modes-"+width);
    }
    expect(calls).toEqual([]);
    await modal.locator("#guard-connect").click();
    await expect(modal).toContainText("Codex no está disponible");
    expect(calls).toEqual(["options"]);
  } finally {await rig.close();}
});
test("pinned review and composer stay usable together through a save, expansion, resize and route change",async({page})=>{
  const rig=await projectRig(page,[],feature(false));
  const calls:string[]=[];
  page.on("request",r=>{if(r.url().endsWith("/guardian")) calls.push(String(r.postDataJSON().action));});
  try {
    await page.setViewportSize({width:1440,height:940});
    await rig.api.folder(project,original);
    const pane=page.locator("#guard-pane");
    const modal=page.locator("#guard-dialog");
    const prompt=page.locator("#proj-prompt");
    await prompt.fill("Texto del usuario.");
    await page.locator("#guard-open").click();
    await modal.locator("#guard-pin").click();
    await expect(modal).toBeHidden();
    await expect(pane).toBeVisible();
    await pane.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(pane).toContainText("Esperando el primer cambio");
    await prompt.fill("Conservar el borrador.");
    await rig.api.folder(project,{"envio.js":original["envio.js"].replace(">=",">")});
    await expect(pane.locator(".guard-proof")).toContainText("0 → 4,99",{timeout:10_000});
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue("Conservar el borrador.");
    await pane.locator("#guard-inspect").click();
    await pane.locator(".guard-line[data-diff=add]").first().click();
    const text=page.locator("#guard-comment-text");
    await text.fill("Revisar el límite en 50.");
    await pane.locator("#guard-pin").click();
    await expect(modal).toBeVisible();
    await expect(text).toHaveValue("Revisar el límite en 50.");
    await modal.locator("#guard-pin").click();
    await text.press("Control+Enter");
    await expect(pane.locator(".review-note")).toContainText("Revisar el límite");
    for(const width of [1220,1440,1920]) {
      await page.setViewportSize({width,height:900});
      const boxes=await page.evaluate(()=>["guard-pane","proj-composer","main"].map(id=>{
        const el=document.getElementById(id);
        if(!el) throw Error(id);
        return {overflow:el.scrollWidth-el.clientWidth,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right};
      }));
      for(const d of boxes) expect(d.overflow).toBeLessThanOrEqual(1);
      expect(boxes[1]?.right).toBeLessThanOrEqual(boxes[0]?.left??0);
      await shot(page,"pinned-"+width);
    }
    await pane.getByRole("button",{name:"Pasar al borrador"}).click();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(/Revisar el límite.*Conservar el borrador/s);
    await expect(pane).toBeVisible();
    await page.setViewportSize({width:390,height:844});
    await expect(pane).toBeHidden();
    await expect(modal).toBeHidden();
    await expect(prompt).toBeFocused();
    await page.locator("#guard-open").click();
    await expect(modal.locator("#guard-pin")).toBeHidden();
    await expect(modal.locator(".review-note")).toContainText("Revisar el límite");
    await page.setViewportSize({width:1366,height:900});
    await modal.locator("#guard-pin").click();
    await expect(pane).toBeVisible();
    await page.locator("#guard-pin").focus();
    await page.setViewportSize({width:875,height:860});
    await expect(modal).toBeVisible();
    await expect(pane).toBeHidden();
    await page.setViewportSize({width:1366,height:900});
    await modal.locator("#guard-pin").click();
    await page.locator('[data-route="equipo"]').click();
    await expect(pane).toBeHidden();
    await expect(page.locator("#guard-body")).toBeEmpty();
    await page.locator(".team-item").getByRole("button",{name:"Ver revisión"}).click();
    await expect(modal.locator(".review-note")).toContainText("Revisar el límite");
    expect(calls.filter(s=>s==="start")).toHaveLength(1);
    expect(calls).not.toContain("send");
  } finally {await rig.close();}
});
test("opt-in notifications reach a covered window once without paths, filenames or source",async({page})=>{
  // A desktop editor can be active without hiding the browser tab. Do not ask the OS for permission.
  await page.addInitScript(()=>{
    Object.defineProperty(document,"hasFocus",{configurable:true,value:()=>document.body?.dataset.editor!=="active"});
    Object.defineProperty(document,"hidden",{configurable:true,get:()=>false});
    class FakeNotice {
      static permission: NotificationPermission = "default";
      static async requestPermission(): Promise<NotificationPermission> {
        const d=document.body.dataset;
        d.requests=String(Number(d.requests || 0)+1);
        FakeNotice.permission=d.grant==="yes"?"granted":"denied";
        return FakeNotice.permission;
      }
      onclick?: ()=>void;
      constructor(title:string,options:NotificationOptions) {
        const d=document.body.dataset;
        d.count=String(Number(d.count || 0)+1);
        d.exposed=JSON.stringify({title,...options});
        document.addEventListener("test-toast",()=>this.onclick?.(),{once:true});
      }
      close(): void { document.body.dataset.closed="yes"; }
    }
    Object.defineProperty(window,"Notification",{configurable:true,value:FakeNotice});
  });
  const rig=await projectRig(page,[],feature(false));
  const modal=page.locator("#guard-dialog");
  const host=page.locator("body");
  try {
    await rig.api.folder(project,original);
    await page.locator("#guard-open").click();
    await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    const box=modal.locator("#guard-notify");
    await expect(box).not.toBeChecked();
    await expect(host).not.toHaveAttribute("data-requests");
    await box.click();
    await expect(modal).toContainText("no permite notificaciones");
    await expect(box).not.toBeChecked();
    await page.evaluate(()=>{ document.body.dataset.grant="yes"; });
    await box.click();
    await expect(box).toBeChecked();
    await expect(host).toHaveAttribute("data-requests","2");
    await page.locator("#guard-close").click();
    await page.evaluate(()=>{ document.body.dataset.editor="active"; });
    const edit={"envio.js":original["envio.js"].replace(">=",">")};
    await rig.api.folder(project,edit);
    await expect(host).toHaveAttribute("data-count","1",{timeout:10_000});
    const shown=await host.getAttribute("data-exposed");
    expect(shown).toContain("Guardián · 1 aviso");
    expect(shown).not.toMatch(/proyectos|envio|4\.99|return|total/);
    await page.evaluate(()=>document.dispatchEvent(new Event("test-toast")));
    await expect(modal).toBeVisible();
    await expect(modal.locator(".guard-issue").first()).toContainText("envio.js");
    const scan=async()=>{
      await modal.getByRole("button",{name:"Revisar ahora"}).click();
      await expect(modal.getByRole("button",{name:"Revisar ahora"})).toBeEnabled();
    };
    await scan();
    await expect(host).toHaveAttribute("data-count","1");
    await rig.api.folder(project,original);
    await scan();
    await expect(modal.locator(".guard-issue")).toHaveCount(0);
    await rig.api.folder(project,edit);
    await scan();
    await expect(host).toHaveAttribute("data-count","2");
    await expect(host).toHaveAttribute("data-exposed",/Ha vuelto un aviso anterior/);
    await page.evaluate(()=>{ document.body.dataset.editor="inactive"; window.dispatchEvent(new Event("focus")); });
    await expect(host).toHaveAttribute("data-closed","yes");
    await rig.api.folder(project,{"envio.js":"let x = ;"});
    await scan();
    await expect(host).toHaveAttribute("data-count","2");
    await box.uncheck();
    await page.evaluate(()=>{ document.body.dataset.editor="active"; });
    await rig.api.folder(project,edit);
    await scan();
    await expect(host).toHaveAttribute("data-count","2");
  } finally { await rig.close(); }
});
async function gitCopy(rig:ProjectRig, id:string, branch:string): Promise<string> {
  const root=await rig.api.folder(project,{...original,".git/HEAD":"ref: refs/heads/main\n"});
  const sub=".git/worktrees/"+id;
  const copy=await rig.api.folder("proyectos/"+id,{...original,".git":"gitdir: "+join(root,sub)+"\n"});
  await rig.api.folder(project,{
    [sub+"/HEAD"]:"ref: refs/heads/"+branch+"\n",
    [sub+"/commondir"]:"../..\n",
    [sub+"/gitdir"]:join(copy,".git")+"\n",
  });
  return copy;
}

test("Git worktrees open the chosen checkout and each local watch sees its own edits only",async({page})=>{
  const rig=await projectRig(page,[],feature(false));
  const calls:string[]=[];
  page.on("request",r=>{ if(r.url().endsWith("/guardian")) calls.push(r.postDataJSON().action); });
  const modal=page.locator("#guard-dialog");
  const team=page.locator('a[data-route="equipo"]');
  const main=page.locator('.team-item[data-pid="'+rig.pid+'"]');
  try {
    const target=await gitCopy(rig,"precios","checkout/envio");
    await rig.api.trust(target);
    await page.locator("#guard-open").click();
    await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await page.locator("#guard-close").click();
    await team.click();
    await main.locator(".team-copies").click();
    const list=page.locator("#team-copies");
    await expect(list.locator(".folder-choice")).toHaveCount(2);
    await expect(list.locator(".folder-choice[data-current=true]")).toContainText("main");
    await expect(list.locator(".folder-choice[data-current=false]")).toContainText("precios");
    await page.setViewportSize({width:320,height:820});
    expect(await list.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.locator("#folders-filter").fill("sin resultados");
    await expect(list).toContainText("Sin coincidencias");
    await page.locator("#folders-filter").fill("ENVIO");
    await expect(list.locator(".folder-choice")).toHaveCount(1);
    await page.setViewportSize({width:1366,height:880});
    await list.getByRole("button",{name:/Abrir copia · checkout/}).click();
    await expect(modal).toBeVisible();
    await expect(modal.locator("#guard-path")).toContainText("precios");
    expect(calls.filter(v=>v==="start")).toHaveLength(1);
    await modal.getByRole("button",{name:"Vigilar esta carpeta"}).click();
    await expect(modal).toContainText("Esperando el primer cambio");
    await writeFile(join(target,"envio.js"),original["envio.js"].replace(">=",">"));
    await modal.getByRole("button",{name:"Revisar ahora"}).click();
    await expect(modal.locator(".guard-proof")).toContainText("0 → 4,99");
    await page.locator("#guard-close").click();
    await team.click();
    await expect(page.locator(".team-item")).toHaveCount(2);
    await expect(main).toContainText("Esperando cambios");
    const other=page.locator(".team-item").filter({hasText:"precios"});
    await expect(other).toContainText("1 aviso");
    await other.locator(".team-copies").click();
    await expect(list.locator(".folder-choice[data-current=true]")).toContainText("checkout/envio");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    expect(calls.filter(v=>v==="folders")).toHaveLength(2);
    expect(calls.some(v=>["send","preview","options"].includes(v))).toBe(false);
  } finally {await rig.close();}
});

test("Git worktrees preserve the trust gate and do not send a review for the selected folder",async({page})=>{
  const rig=await projectRig(page,[],feature(false));
  const calls:string[]=[];
  page.on("request",r=>{ if(r.url().endsWith("/guardian")) calls.push(r.postDataJSON().action); });
  try {
    await gitCopy(rig,"nueva","topic/fees");
    await page.locator('a[data-route="equipo"]').click();
    await page.locator(".team-copies").click();
    await page.locator("#team-copies").getByRole("button",{name:/Abrir copia · topic/}).click();
    const gate=page.locator("#hub-cards .pcard");
    await expect(gate).toBeVisible();
    await expect(gate).toContainText("nueva");
    expect(rig.answers).toHaveLength(0);
    expect(calls).toEqual(["folders"]);
  } finally {await rig.close();}
});
