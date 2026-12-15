// Real standalone HTML from the installer. Browser offline throughout. No website or personal profile.
import {chromium,expect} from "@playwright/test";
import {join,dirname,resolve} from "node:path";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {recoverApp} from "../dist/client/create/files.js";
const file=resolve(process.argv[2]),dir=join(dirname(file),"Uso");
const data=await readFile(file,"utf8");
expect(recoverApp(data)).toMatchObject({kind:"booking",busy:["18:00"]});
const expected=[...data.matchAll(/<script>([\s\S]+?)<\/script>/gu)];
expect(expected).toHaveLength(1);
await mkdir(dir,{recursive:true});
const browser=await chromium.launch({headless:true,args:["--disable-gpu","--renderer-process-limit=1","--disable-extensions","--js-flags=--max-old-space-size=96"]});
const issues=[],outside=[],tested=[];
try{
 const page=await browser.newPage({offline:true,viewport:{width:414,height:810},deviceScaleFactor:2,reducedMotion:"reduce",locale:"es-ES"});
 page.setDefaultTimeout(6500);
 page.on("pageerror",err=>issues.push(err.name));
 page.on("request",r=>{if(/^https?:/.test(r.url()))outside.push("network");});
 page.on("console",msg=>{if(msg.type()==="error")issues.push("browser");});
 await page.goto(pathToFileURL(file).href);
 const shot=name=>page.screenshot({path:join(dir,name+".png"),animations:"disabled",fullPage:true});
 const slot=s=>page.locator('[data-slot="'+s+'"]');
 const action=page.locator(".fvm-main");
 const save=page.getByRole("button",{name:"Guardar copia"});
 for(const width of [320,375,414,1280]){
  await page.setViewportSize({width,height:810});
  await page.reload(); // each viewport begins with a fresh, saved copy, without the prior cancellation notice
  await expect(slot("18:00")).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await slot("18:00").evaluate(el=>el.click());
  await expect(action).toBeDisabled();
  await shot("abierto-"+width);
  await slot("19:00").focus();await page.keyboard.press("Space");
  await expect(action).toContainText("19:00");
  await shot("seleccion-"+width);
  await action.focus();await page.keyboard.press("Enter");
  await expect(slot("19:00")).toContainText("Reservada");await expect(action).toBeDisabled();
  await expect(slot("18:00")).toContainText("Ocupada");
  await shot("reservado-"+width);
  if(width===414){
   const next=page.waitForEvent("download");
   await save.click();const copy=await next;
   const dest=join(dir,"Nueva copia.html");
   await copy.saveAs(dest);
   const html=await readFile(dest,"utf8");
   expect(recoverApp(html)).toMatchObject({kind:"booking",busy:["18:00","19:00"]});
   expect(html).toContain(expected[0][1]);
   await page.goto(pathToFileURL(dest).href);
   await expect(slot("18:00")).toBeDisabled();await expect(slot("19:00")).toBeDisabled();
   await expect(slot("20:00")).toBeEnabled();
   await page.goto(pathToFileURL(file).href);
   await expect(slot("19:00")).toBeEnabled();
  }else{
   await slot("19:00").click();
   await expect(action).toContainText("Cancelar");
   await action.click();
   await expect(slot("19:00")).toContainText("Libre");
  }
  tested.push(width);
 }
 expect(issues).toEqual([]);expect(outside).toEqual([]);
 const report={template:"Reservas · Pista Norte",htmlSha256:createHash("sha256").update(data).digest("hex"),offline:true,issues,outside,tested,keyboard:true,saveCopy:true,originalKept:true,available:"19:00",unavailable:"18:00",outcome:"19:00 · Reserva confirmada"};
 await writeFile(join(dir,"verificado.json"),JSON.stringify(report,null,2));
 console.log(report);
}finally{await browser.close()}
