// Isolated third-party client adapters exercised through the packaged app.
// The only executables visible to this test are known, local CLI fixtures.
import {mkdir,readFile,writeFile,access} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
import {workspace} from "./sesion.mjs";
import {grantOnce} from "./prueba-cuenta.mjs";

export default async function trial(qa){
 const {home,context,page,capture,status}=qa;
 if(process.env.QA_HOME||!home.includes("Perfil de prueba "))throw Error("Only disposable profiles allowed");
 const fixture=(await readFile(new URL("../tests/fixtures/local-acp-client.cjs",import.meta.url),"utf8"))
   .replace('root=path.join(home,"Mi pista")','root=path.join(home,"proyectos","Mi pista")');
 const bin=join(home,".local","bin");
 await mkdir(bin,{recursive:true});
 for(const name of ["agy","grok","claude","codex","opencode","muse"]){
   await writeFile(join(bin,name),["opencode","muse"].includes(name)?fixture:"#!/bin/sh\nexit 1\n",{mode:0o700,flag:"wx"});
 }
 const scenario=name=>writeFile(join(home,"scenario"),name,{mode:0o600});
 const calls=()=>readFile(join(home,"calls"),"utf8");
 await scenario("regular");
 const cdp=await context.newCDPSession(page);
 const size=(width=1366,height=826)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 await size();
 const folder=await workspace(qa,"Mi pista");
 const loc=s=>page.locator(s);
 const gate=loc("#proj-cards .pcard").first(),box=loc("#proj-prompt"),panel=loc("#agent-acp");
 const uses=[],sent=[];
 page.on("request",r=>{
   if(r.method()!=="POST")return;
   const path=new URL(r.url()).pathname;
   if(path.endsWith("/input")){
     const {acp}=r.postDataJSON();
     sent.push(acp?{who:acp.who,model:acp.model,level:acp.level}:null);
   }else if(path.endsWith("/acp")){
     const body=r.postDataJSON();
     if(body.action==="use")uses.push({who:body.who,level:body.level,confirm:body.confirm});
     if(body.action==="login")uses.push({unexpectedLogin:true});
   }
 });
 const query=async who=>{
   await loc("#agent-trigger").click();
   await expect(loc("#proj-agent-"+who)).toBeVisible();
   await loc("#proj-agent-"+who).click();
   await expect(panel).toBeVisible();
 };
 const model=id=>loc('[data-client-model="'+id+'"]');
 const use=loc("#agent-acp-use");
 const pick=async (who,id)=>{
   await query(who);
   await expect(model(id)).toBeVisible();
   await expect(use).toBeDisabled();
   await expect(panel).toContainText(who==="muse"?"experimental":"Use balance");
   await model(id).click();
   await expect(model(id)).toHaveAttribute("aria-pressed","true");
   await expect(use).toBeEnabled();
   const dial=loc("#acp-effort-slider");
   await expect(dial).toBeVisible();
   await dial.press("End");
   await expect(dial).toHaveAttribute("aria-valuetext","Alto");
   await expect(panel).not.toContainText("PRIVATE");
   await capture(who+"-modelo");
   await use.click();
   await expect(panel).not.toBeVisible();
   await expect(loc("#proj-acp-model")).toContainText(id);
   await expect(loc("#proj-acp-model")).toContainText("Alto");
 };
 const ask=async()=>{
   await box.fill("Apunta que la pista está libre a las siete en pista.txt.");
   await box.press("Enter");
   await expect(gate).toBeVisible({timeout:15000});
   await expect(gate).toContainText("pista.txt");
   await expect(gate).toContainText("19:00 libre");
   await expect(page.locator("body")).not.toContainText("PRIVATE");
 };
 await pick("opencode","opencode/test-free");
 expect((await calls()).includes("prompt")).toBe(false);
 await ask();
 await capture("opencode-pregunta");
 await grantOnce(page,gate,gate.locator(".pcard-opt").first());
 await expect(loc("#proj-work")).toHaveAttribute("data-status","done");
 await expect(loc("#proj-log")).toContainText("Denegado");
 expect(await access(join(folder,"pista.txt")).then(()=>true,()=>false)).toBe(false);
 if(await loc("#star-dismiss").isVisible())await loc("#star-dismiss").click();
 await scenario("api");
 await query("muse");
 await expect(panel).toContainText(/clave de API/);
 await expect(use).not.toBeVisible();
 await capture("muse-api");
 await page.keyboard.press("Escape");
 await scenario("regular");
 await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
 await pick("muse","muse-spark-1.2");
 await ask();
 await capture("muse-pregunta");
 await grantOnce(page,gate,gate.locator('[data-value="allow"]'));
 await expect(loc("#proj-work")).toHaveAttribute("data-status","done");
 await expect(loc("#proj-log")).toContainText("Guardado");
 await expect(loc("#proj-work")).toContainText("1 archivo");
 expect(await readFile(join(folder,"pista.txt"),"utf8")).toBe("19:00 libre");
 await expect(loc("#proj-log")).not.toContainText("PRIVATE");
 await capture("muse-resultado");
 expect(uses).toEqual([{who:"opencode",level:"high",confirm:true},{who:"muse",level:"high",confirm:true}]);
 expect(sent).toEqual([{who:"opencode",model:"opencode/test-free",level:"high"},{who:"muse",model:"muse-spark-1.2",level:"high"}]);
 const observed=(await calls()).trim().split("\n");
 expect(observed.filter(x=>x==="prompt")).toHaveLength(2);
 expect(observed.filter(x=>x==="no"||x==="once")).toEqual(["no","once"]);
 await page.reload();
 await expect(loc("#proj-work")).toHaveAttribute("data-status","done");
 await expect(loc("#proj-acp-model")).toContainText("Elegir modelo");
 expect(sent).toHaveLength(2);
 status.checks.push({clients:"OpenCode & Meta Muse Code / executable ACP fixtures only",explicitSelection:true,
  providerChargeWarning:true,apiBlocked:true,denied:"opencode",approvedOnce:"muse",diskVerified:true,sent,reauthRequired:true});
}
