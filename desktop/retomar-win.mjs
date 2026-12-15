// Resume an interrupted disposable CrossOver QA session. Never attach to a user's browser.
import {chromium,expect} from "@playwright/test";
import {join} from "node:path";
import {readFile,writeFile,realpath} from "node:fs/promises";
if(!process.env.FVBASE||!process.env.CXLAB||process.env.CXLAB!==join(process.env.FVBASE,"qa/Win laboratory"))throw Error("Missing QA directory");
const profileName=process.env.QA_WIN_PROFILE;
if(!profileName||!/^[a-zA-Z0-9 ]+$/.test(profileName))throw Error("Invalid profile");
const out=join(process.env.CXLAB,"Evidence",profileName);
if(await realpath(out)!==out)throw Error("Not our test profile");
const log=await readFile(join(out,"run.log"),"utf8");
const profile=join(process.env.WINC,"Freevibe QA",profileName);
const [port,id]=(await readFile(join(profile,"DevToolsActivePort"),"utf8").catch(()=>"")).trim().split(/\r?\n/);
const url=log.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)/)?.[1];
if(!url||port&&url!=="ws://127.0.0.1:"+port+id)throw Error("No matching isolated app");
let page,browser;
const report={test:"CrossOver x64",phase:"attach",issues:[]};
try{
 browser=await chromium.connectOverCDP(url,{timeout:8500});
 const context=browser.contexts()[0];
 if(!context||context.pages().length!==1)throw Error("Unexpected tabs");
 page=context.pages()[0];
 page.setDefaultTimeout(10500);
 report.phase="check";
 const origin=new URL(page.url()).hostname;
 if(origin!=="127.0.0.1")throw Error("Not a loaded window");
 await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.desktop)).toBe("true");
 report.phase="start";
 await expect(page.locator("#welcome-new:visible,#proj-prompt:visible,.pick-row:visible").first()).toBeVisible();
 report.windowPNG=await page.screenshot({path:join(out,"Windows.png"),animations:"disabled",timeout:2100}).then(()=>true,()=>false);
 const content=await page.locator("body").innerText();
 report.es=content.includes("Abrir carpeta");
 report.phase="project";
 if(process.env.QA_WIN_SCRIPT)await(await import("./"+process.env.QA_WIN_SCRIPT+".mjs")).default({page,context,out,report});
 report.phase="done";
}catch(e){
 process.exitCode=1;report.error=e?.name;report.issue=String(e?.message??"").split("\n")[0]?.replace(/(?:ws|http)s?:\/\/[^ ]+/gi,"[local]").slice(0,89);
}finally{
 if(page)await page.close().catch(()=>{});
 if(browser) await browser.close().catch(()=>{});
 await writeFile(join(out,process.env.QA_WIN_SCRIPT==="win-reopen"?"restart.json":"test.json"),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}
