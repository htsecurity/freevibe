// Exercise the installed EXE with the real local export. Never start an external client.
import {join} from "node:path";
import {expect} from "@playwright/test";
import {mkdir,readFile,readdir,realpath} from "node:fs/promises";

export default async function booking({page,context,report}){
 const {WINC,CXLAB,CX_BOTTLE,FVBASE}=process.env;
 if(!FVBASE||CXLAB!==join(FVBASE,"qa/Win laboratory")||CX_BOTTLE!=="FreevibeQA"||
   WINC!==join(CXLAB,"Bottles",CX_BOTTLE,"drive_c")||await realpath(WINC)!==WINC)throw Error("Test bottle only");
 const label="Mi pista "+Date.now().toString().slice(-8);
 const dir=join(WINC,"Freevibe QA",label);
 await mkdir(dir);
 const network=[];
 await context.route("**/*",route=>{
   const url=new URL(route.request().url());
   if(url.hostname==="127.0.0.1"&&!url.pathname.endsWith("/input"))return route.continue();
   network.push(url.protocol);
   return route.abort();
 });
 const click=async node=>{
  await expect(node).toBeVisible({timeout:11000});
  await expect(node).toBeEnabled();
  await node.focus({timeout:4500});await page.keyboard.press("Enter");
 };
 const session=await context.browser().newBrowserCDPSession();
 try{
  report.phase="opening-template";
  await click(page.locator("#welcome-create"));
  await click(page.locator('.fc-template[data-kind="booking"]'));
  const hour=h=>page.locator('.fvm [data-slot="'+h+'"]');
  const reserve=page.locator(".fvm .fvm-main");
  await expect(hour("18:00")).toBeDisabled();
  await click(hour("19:00"));
  await expect(reserve).toContainText("19:00");
  await click(reserve);
  await expect(hour("19:00")).toHaveText(/Reservada/);
  await expect(hour("18:00")).toBeDisabled();
  report.reservation={busy:"18:00",confirmed:"19:00"};
  report.phase="saving";
  await session.send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:"C:\\Freevibe QA\\"+label,eventsEnabled:true});
  await click(page.locator("#fc-save"));
  const files=async()=>(await readdir(dir)).filter(n=>n.endsWith(".html"));
  await expect.poll(async()=>(await files()).length,{timeout:16000}).toBe(1);
  const bytes=await readFile(join(dir,(await files())[0]));
  expect(bytes.toString("utf8")).toContain("Pista Norte");
  report.exportedBytes=bytes.length;
  report.phase="importing";
  await page.locator("#fc-title").fill("Para descartar");
  await page.locator("#fc-file").setInputFiles({name:"Pista Norte.html",mimeType:"text/html",buffer:bytes});
  await expect(page.locator("#fc-title")).toHaveValue("Para descartar");
  await click(page.getByRole("button",{name:"Usar estos datos",exact:true}));
  await expect(page.locator("#fc-title")).toHaveValue("Pista Norte");
  await expect(hour("18:00")).toBeDisabled();
  await expect(hour("19:00")).toBeEnabled();
  report.imported=true;
  report.externalRequests=network.length;
  expect(network).toHaveLength(0);
 }finally{await session.detach().catch(()=>{});}
}
