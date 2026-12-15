import { test,expect } from "@playwright/test";
import { mkdir,readFile } from "node:fs/promises";
import { join } from "node:path";
import { recoverApp } from "../../web/create/files.js";
import { projectRig } from "./project-rig.js";

test("the template builder exports a working local app, changes language and never submits its data",async({page})=>{
  const rig=await projectRig(page,[]);
  const marker="Plan privado 9172";
  const leaks:string[]=[];
  page.on("request",r=>{
    if (r.url().includes("9172") || r.postData()?.includes("9172") ||
        (r.method()==="POST" && /\/(input|run|guardian|proposals|open)$/u.test(r.url()))) leaks.push(r.url());
  });
  const errors:string[]=[];
  page.on("pageerror",err=>errors.push(err.message));
  try {
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.goto(rig.origin+"/#/");
    await page.locator("#home-create").click();
    await expect(page.locator("#crear")).toBeVisible();
    await expect(page.locator("#crear h1")).toHaveText("Crea tu app gratis");
    await page.locator("#fc-title").fill(marker);
    await page.locator("#fc-items").fill("Uno\nUno");
    await expect(page.locator("#fc-save")).toBeDisabled();
    await page.locator("#fc-items").fill("Uno\nDos");
    await page.locator(".fc-color[data-skin=sun]").click();
    await page.locator(".fvm-main").click();
    const first=await page.locator(".fvm-result").innerText();
    await page.locator(".fvm-main").click();
    await expect(page.locator(".fvm-result")).not.toHaveText(first);
    await page.locator(".fvm-sub").last().click();
    await expect(page.locator(".fvm-result")).toHaveText(first);
    await page.locator(".fc-template[data-kind=timer]").click();
    await page.locator("#fc-duration").fill("5");
    await expect(page.locator(".fvm-clock")).toHaveText("05:00");
    await page.locator(".fc-template[data-kind=split]").click();
    await expect(page.locator(".fvm-result")).toContainText("11,88");
    await page.locator(".fc-template[data-kind=plans]").click();
    await expect(page.locator("#fc-title")).toHaveValue(marker);
    await page.locator('button[data-lang="en"]:visible').first().click();
    await expect(page.locator("#crear h1")).toHaveText("Build a free app");
    await expect(page.locator("#fc-title")).toHaveValue(marker);
    await expect(page.locator(".fvm")).toHaveAttribute("data-skin","sun");
    const save=page.waitForEvent("download");
    await page.locator("#fc-save").click();
    const file=await save;
    const bytes=await readFile(await file.path());
    expect(recoverApp(bytes.toString("utf8"))).toEqual({title:marker,lang:"en",v:1,skin:"sun",items:["Uno","Dos"],kind:"plans"});
    await page.locator("#fc-title").fill("Something else");
    await page.locator("#fc-file").setInputFiles({name:file.suggestedFilename(),mimeType:"text/html",buffer:bytes});
    await page.locator(".fc-open .fc-button").click();
    await expect(page.locator("#fc-title")).toHaveValue(marker);
    await page.locator('a[data-route="equipo"]').click();
    await expect(page.locator("#crear h1")).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await page.locator("#quick-input").fill("Templates");
    await expect(page.getByRole("option",{name:/^Templates · no account/})).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("#fc-title")).toHaveValue(marker);
    expect(errors).toEqual([]);
    expect(leaks).toEqual([]);
  } finally {await rig.close();}
});

test("mobile users can reach the result and return to the title, even at 320 pixels",async({page})=>{
  const rig=await projectRig(page,[]);
  try {
    await page.locator('a[data-route="crear"]').click();
    for(const width of [1440,1024,760,390,320]) {
      await page.setViewportSize({width,height:width>900?960:844});
      await expect(page.locator("#fc-save")).toBeVisible();
      const bounds=await page.evaluate(()=>["#crear",".fc-sheet",".fc-steps",".fvm"].map(s=>{
        const el=document.querySelector(s);
        if (!el) throw new Error(s);
        return el.scrollWidth-el.clientWidth;
      }));
      for(const delta of bounds) expect(delta).toBeLessThanOrEqual(1);
      const dir=process.env.FV_CREATE_APP_SHOTS;
      if(dir && test.info().project.name==="chromium") {
        await mkdir(dir,{recursive:true});
        await page.screenshot({path:join(dir,"app-"+width+".png"),animations:"disabled"});
      }
    }
    await page.locator(".fc-jump").click();
    await expect(page.locator("#fc-preview")).toBeFocused();
    await page.locator(".fc-back").click();
    await expect(page.locator("#fc-title")).toBeFocused();
  } finally {await rig.close();}
});
test("portable download from home and the command palette shares only the build artifact and its language",async({page})=>{
  const modules:string[]=[];
  const errors:string[]=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",r=>{if(r.url().endsWith("/portable-file.js"))modules.push(r.url());});
  const rig=await projectRig(page,[]);
  try{
    const literal=(await readFile("dist/client/portable-file.js","utf8")).trim().split("export const documentSource = ").at(-1);
    if(!literal)throw new Error("Missing portable payload");
    const es=JSON.parse(literal.slice(0,-1)) as string;
    const en=es.replace('<html lang="es"', '<html lang="en"');
    const marker="Borrador privado 702834";
    await page.goto(rig.origin+"/#/crear");
    await page.locator("#fc-title").fill(marker);
    await page.goto(rig.origin+"/#/");
    await page.locator("details.home-more summary").click();
    await expect(page.locator("#portable")).toHaveAccessibleName("Descargar Freevibe sin conexión");
    expect(modules).toHaveLength(0);
    const start=page.waitForEvent("download");
    await page.locator("#portable").click();
    const first=await start;
    expect(first.suggestedFilename()).toBe("Freevibe.html");
    expect(await readFile(await first.path(),"utf8")).toBe(es);
    expect(modules).toHaveLength(1);
    await page.goto(rig.origin+"/#/guardian");
    await page.locator(".lab-tab").nth(1).click();
    await page.locator("#lab-paste").fill("+ "+marker+" / "+rig.pid);
    await page.locator('button[data-lang="en"]:visible').first().click();
    await page.keyboard.press("Control+k");
    await page.locator("#quick-input").fill("Download Freevibe");
    const next=page.waitForEvent("download");
    await page.keyboard.press("Enter");
    const copy=await readFile(await (await next).path(),"utf8");
    expect(copy).toBe(en);
    expect(copy).not.toContain(marker);
    expect(copy).not.toContain(rig.pid);
    await expect(page.locator("#lab-paste")).toHaveValue("+ "+marker+" / "+rig.pid);
    const fresh=await page.context().newPage();
    try {
      const remote:string[]=[];
      await fresh.route("**/*",route=>{remote.push(route.request().url());return route.abort();});
      await fresh.setContent(copy);
      await expect(fresh.locator("html")).toHaveAttribute("lang","en");
      await expect(fresh.locator("#fc-title")).not.toHaveValue(marker);
      await fresh.locator('[data-screen="guardian"]').click();
      await fresh.locator(".lab-tab").nth(1).click();
      await expect(fresh.locator("#lab-paste")).toHaveValue("");
      expect(remote).toEqual([]);
    } finally {await fresh.close();}
    expect(errors).toEqual([]);
  } finally {await rig.close();}
});

test("a failed offline download gives recovery instructions without a GitHub invitation",async({page})=>{
  const rig=await projectRig(page,[]);
  try{
    await page.route("**/portable-file.js",route=>route.abort());
    await page.goto(rig.origin+"/#/");
    await page.locator("details.home-more summary").click();
    await page.locator("#portable").click();
    await expect(page.locator("#portable-error")).toBeVisible();
    await expect(page.locator("#portable")).not.toHaveAttribute("aria-busy","true");
    await expect(page.locator("#star-invite")).toBeHidden();
    await page.locator("#portable-dismiss").click();
    await expect(page.locator("#portable-error")).toBeHidden();
  } finally {await rig.close();}
});
