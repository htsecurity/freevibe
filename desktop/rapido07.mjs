// An isolated desktop with a loopback-only fake visual model. No calls to providers.
import {expect} from "@playwright/test";
import {illustrations,isolated,sha} from "./editor07-fixture.mjs";

export default async function quick(qa) {
 const {home,page,status,capture}=qa;
 if(!isolated(home))throw Error("New QA profile required");
 const loc=s=>page.locator(s);
 const form=loc("#prompt"),old=loc("#model"),tray=loc("#quick-attachment-tray .attachment-image"),statusLine=loc("#quick-attachment-status");
 const vision="prueba/club-vision",automatic="freevibe/coder";
 const next=[],send=[];
 const origin=new URL(page.url()).origin;
 expect(new URL(origin).hostname).toBe("127.0.0.1");
 await page.route(origin+"/api/status",async route=>{
   const original=await route.fetch();
   const state=await original.json();
   await route.fulfill({json:{...state,models:[automatic,vision,"prueba/texto"],imageModels:[vision]}});
 });
 await page.route(origin+"/v1/chat/completions",async route=>{
   const req=route.request().postDataJSON();send.push(req);
   if(next.shift()==="fail")return route.fulfill({status:400,json:{error:{message:"Unsupported modality"}}});
   return route.fulfill({status:200,json:{choices:[{message:{role:"assistant",content:"Comparativa lista."}}]}});
 });
 await page.reload();await expect(loc("#version")).toHaveText("v0.7");
 await loc('a[data-route="chat"]').first().click();
 await expect(form).toBeVisible();
 await expect(old.locator('option[value="'+vision+'"]')).toContainText("Imágenes");
 await old.selectOption(automatic);
 const [p]=await illustrations(page);
 const paste=async()=>await form.evaluate((field,file)=>{
   const data=new globalThis.DataTransfer();
   data.items.add(new globalThis.File([Uint8Array.from(globalThis.atob(file.data64),c=>c.charCodeAt(0))],file.name,{type:file.mimeType}));
   const event=new globalThis.ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data});
   field.dispatchEvent(event);
   return event.defaultPrevented;
 },p);
 await form.fill("¿A qué hora está libre la pista?");
 expect(await paste()).toBe(true);
 await expect(tray).toHaveCount(1);await expect(statusLine).toContainText("Imágenes");
 await form.press("Enter");
 expect(send.length).toBe(0);
 await old.selectOption(vision);
 await expect(statusLine).toContainText("Has cambiado");
 await statusLine.locator(".attachment-action").first().click();
 await capture("35-Chat-rapido");
 await form.press("Enter");
 await expect(loc("#log .msg-ai").last()).toContainText("Comparativa lista.");
 await expect(tray).toHaveCount(0);
 await expect(loc("#log .sent-media")).toHaveText("1 imagen");
 await loc("#log .ai-quote").last().click();
 await loc("#quick-attachment-tray .attachment-block").click();
 await expect(loc("#quick-pasted-block")).toHaveValue("> Comparativa lista.");
 await page.keyboard.press("Escape");
 await loc("#quick-attachment-tray .attachment-remove").click();
 expect(send[0].model).toBe(vision);
 expect(send[0].messages.at(-1).content.at(-1).image_url.url==="data:image/png;base64,"+p.data64).toBe(true);
 await form.fill("Entendido.");await form.press("Enter");await expect(loc("#log .msg-ai")).toHaveCount(2);
 await expect(loc("#send")).toHaveAttribute("data-state","send");
 expect(JSON.stringify(send[1]).includes("base64")).toBe(false);
 expect(await page.evaluate(data=>JSON.stringify([globalThis.localStorage,globalThis.sessionStorage]).includes(data),p.data64.slice(100,320))).toBe(false);
 await form.fill("Borrador de Pistas Norte");
 expect(await paste()).toBe(true);
 await expect(tray).toHaveCount(1);
 await loc("#new-chat").click();await expect(form).toHaveValue("");
 await expect(tray).toHaveCount(0);
 await form.fill("Un chat distinto");
 await loc(".recent-open").first().click();
 await expect(form).toHaveValue("Borrador de Pistas Norte");await expect(tray).toHaveCount(1);
 await expect(statusLine).toContainText(vision);
 next.push("fail");
 await form.press("Enter");
 await expect.poll(()=>send.length).toBe(3);
 await expect(form).toHaveValue("Borrador de Pistas Norte");await expect(tray).toHaveCount(1);
 await capture("36-Borrador-tras-error");
 status.checks.push({simulation:true,flow:"Chat rápido",model:vision,sha256:sha(Buffer.from(p.data64,"base64")),autoBlocked:true,oneImageTurn:true,separateQuickChats:true,retainedOnFailure:true,noPersistentImage:true});
}
