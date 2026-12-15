import {mkdir,readFile,writeFile,access} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
import {workspace} from "./sesion.mjs";

export default async function setup(qa){
 const {home,context,page,capture,status}=qa;
 if(process.env.QA_HOME||!home.includes("Perfil de prueba "))throw Error("Only disposable profiles allowed");
 const cdp=await context.newCDPSession(page);
 const size=(width,height)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 const loc=s=>page.locator(s);
 const sent=[],login=[];
 page.on("request",r=>{
   const tail=new URL(r.url()).pathname.split("/").at(-1);
   if(tail==="input")sent.push(1);
   if(tail==="direct"&&r.postDataJSON()?.action==="signin")login.push(r.postDataJSON().who);
 });
 await size(1250,794);
 await workspace(qa,"Mi club");
 const text="Quiero ver qué pistas están libres esta tarde.";
 const box=loc("#proj-prompt");
 await box.fill(text);
 await box.press("Enter");
 const check=async(who,expected="missing")=>{
   if(!await loc("#agent-choices").isVisible())await loc("#agent-trigger").click();
   await expect(loc("#proj-agent-"+who+" .choice-state")).toHaveAttribute("data-checked",expected);
   await loc("#proj-agent-"+who).click();
 };
 for(const [who,title,host] of [["claude","Claude Code","code.claude.com"],["codex","Codex","developers.openai.com"],["grok","Grok Build","docs.grok.com"],["agy","Antigravity","antigravity.google"]]){
   await check(who);
   const panel=loc(who==="codex"||who==="claude"?"#client-setup":"#agent-acp");
   await expect(panel).toBeVisible();
   await expect(panel).toContainText(title);
   await expect(panel.locator('a[target="_blank"]').first()).toBeVisible();
   const site=new URL(await panel.locator('a[target="_blank"]').first().getAttribute("href"));
   expect(site.protocol).toBe("https:");expect(site.hostname).toBe(host);
   await expect(panel).not.toContainText(/Usar (predeterminado|en esta conversación)/i);
   await expect(loc("#proj-banner")).not.toContainText("Claude");
   await expect(panel.getByText("Plantillas sin cuenta")).toBeVisible();
   await expect(box).toHaveValue(text);expect(sent.length+login.length).toBe(0);
   await capture("instalar-"+who);
   if(who==="codex"||who==="claude"){
     const local=panel.locator("button[data-install-client]");
     await expect(local).toBeVisible();
     await expect(local).toHaveAttribute("data-install-client",who);
     // A synthetic DOM activation is never allowed to launch an installation.
     await local.evaluate(node=>node.click());
     await expect(local).toContainText("Instalar");
     await expect(panel.locator(".install-local progress")).toBeHidden();
   }
   if(who==="codex"){
     await size(390,800);
     expect(await panel.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThan(3);
     await capture("instalar-movil");
     await size(1250,794);
   }
   await panel.getByRole("button",{name:"Volver al mensaje"}).click();
   await expect(box).toBeFocused();
   await expect(box).toHaveValue(text);
   await check(who);
   const recheck=panel.getByRole("button",{name:"Comprobar",exact:true});
   const checked=page.waitForResponse(r=>r.request().method()==="POST"&&
     ["direct","acp"].includes(new URL(r.url()).pathname.split("/").at(-1))&&r.request().postDataJSON().action==="status");
   await recheck.click();
   await checked;
   await expect(panel).not.toContainText("Comprobando");
   await expect(recheck).toBeVisible();
   await page.keyboard.press("Escape");
   await expect(panel).toBeHidden();
   await expect(box).toBeFocused();
   // Send a real character to the current focus. Locator.press() would mask a focus loss.
   await page.keyboard.press("j");
   await expect(box).toHaveValue(text+"j");
   await page.keyboard.press("Backspace");
   await expect(box).toHaveValue(text);
   expect(sent.length+login.length).toBe(0);
 }
 await box.press("Enter");
 await check("claude");
 const panel=loc("#client-setup"),bin=join(home,".local","bin");
 await mkdir(bin,{recursive:true});
 // Stand-in only. No downloaded software is run by this test, no browser auth.
 const receipt=join(home,"access-fixture");
 await writeFile(join(bin,"claude"),`#!/usr/bin/env node
const fs=require("node:fs"),file=require("node:path").join(process.env.HOME,"access-fixture");
const signed=fs.existsSync(file);
if(process.argv.includes("status")){
  console.log(JSON.stringify({loggedIn:signed,authMethod:signed?"claude.ai":"none",apiProvider:"firstParty"}));process.exit(0);
}
if(process.argv.includes("login")&&!signed){fs.writeFileSync(file,"ok",{flag:"wx"});process.exit(0);}
process.exit(21);
`,{mode:0o700,flag:"wx"});
 await panel.getByRole("button",{name:"Comprobar",exact:true}).click();
 await expect(panel).toHaveAttribute("data-state","signed-out");
 await expect(access(receipt)).rejects.toThrow();
 await capture("entrar");
 await panel.getByRole("button",{name:"Iniciar sesión con Claude"}).click();
 await expect(panel).toBeHidden({timeout:9500});
 await expect(loc("#agent-trigger")).toContainText("Claude");
 await expect(box).toHaveValue(text);
 expect(await readFile(receipt,"utf8")).toBe("ok");
 expect(login).toEqual(["claude"]);expect(sent).toEqual([]);
 await capture("conectado");
 status.checks.push({setup:"4 unavailable clients",guideLinks:true,refocusAfterCheck:["claude","codex","grok","agy"],typedCharacterKept:true,fixtureLogin:"Claude",oneExplicitLogin:true,neverSent:true,appOnly:true});
}
