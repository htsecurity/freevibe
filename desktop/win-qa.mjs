// Local smoke under CrossOver in a disposable Windows prefix only. No desktop data imported.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {readFile,mkdir,writeFile,realpath,open} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {chromium,expect} from "@playwright/test";
const {WINC,WINUSER,CXLAB,CX_BOTTLE,CXROOT,FVBASE}=process.env;
if(!CXLAB||!FVBASE||CXLAB!==join(FVBASE,"qa/Win laboratory")||CX_BOTTLE!=="FreevibeQA"||!WINC.startsWith(CXLAB+"/Bottles/")||!WINUSER.startsWith(WINC+"/")||await realpath(WINUSER)!==WINUSER)throw Error("Requires dedicated CrossOver test prefix");
const profileName=process.env.QA_WIN_PROFILE||"Prueba de interfaz";
if(!/^[a-zA-Z0-9 ]+$/.test(profileName))throw Error("Invalid profile");
const profile=join(WINC,"Freevibe QA",profileName);
const out=join(CXLAB,"Evidence",profileName);
await mkdir(out,{recursive:true});
const user=String.raw`C:\users\crossover\AppData\Local\Programs\Freevibe\Freevibe.exe`;
const args=["--no-gui","--no-update","--bottle",CX_BOTTLE,"--wait",user,
 "--user-data-dir=C:\\Freevibe QA\\"+profileName,"--remote-debugging-port=0","--start-hidden","--no-first-run",
 "--disable-gpu","--disable-renderer-backgrounding","--disable-backgrounding-occluded-windows","--disable-background-timer-throttling","--disable-sync","--disable-extensions","--disable-component-update","--disable-background-networking","--enable-logging=stderr"];
// A second launch can leave a stale debugging endpoint until the new browser finishes booting.
const lastEndpoint=await readFile(join(profile,"DevToolsActivePort"),"utf8").catch(()=>"");
const before=Date.now();
let lines="";
const log=await open(join(out,"run.log"),"w",0o600);
const child=spawn(join(CXROOT,"bin","wine"),args,{cwd:CXLAB,env:{...process.env,FREEVIBE_NO_UPDATE_CHECK:"1",FREEVIBE_LANG:"es",FREEVIBE_HOME:"",WINEDEBUG:"-all"},stdio:["ignore",log.fd,log.fd]});
const done=once(child,"exit");
const readLog=async()=>{lines=(await readFile(join(out,"run.log"),"utf8")).slice(-9000);};
let browser,page;
const again=process.env.QA_WIN_SCRIPT==="win-reopen";
const report={test:"CrossOver x64",profile:profileName,phase:"open",issues:[],startHidden:true};
try{
 let uri;
 for(let tick=0;tick<330&&child.exitCode===null;tick++){
   await readLog();
   const ws=lines.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)/);
   if(ws){uri=ws[1];break;}
   const active=await readFile(join(profile,"DevToolsActivePort"),"utf8").catch(()=>"");
   const info=active===lastEndpoint?[]:active.trim().split(/\r?\n/);
   if(/^\d+$/.test(info[0])&&/^\/devtools\/browser\/[\da-f-]+$/.test(info[1])){uri="ws://127.0.0.1:"+info[0]+info[1];break;}
   await delay(110);
 }
 if(!uri)throw Error("CDP not available");
 // Chromium advertises a browser before WebContents is initialized under Wine.
 // Attach only after the app has a real target in this private, ephemeral profile.
 report.phase="target";
 const local="http://127.0.0.1:"+new URL(uri).port;
 await expect.poll(async()=>{
   if(child.exitCode!==null)return false;
   try{
     const options={redirect:"error",signal:AbortSignal.timeout(1400)};
     const profile=await (await fetch(local+"/json/version",options)).json();
     if(profile.webSocketDebuggerUrl!==uri)return false;
     const list=await (await fetch(local+"/json/list",options)).json();
     return list.some(t=>t.type==="page"&&/^http:\/\/127\.0\.0\.1:\d+\//u.test(t.url));
   }catch{return false;}
 },{intervals:[180,250,450],timeout:53000}).toBe(true);
 report.phase="attach";
 browser=await chromium.connectOverCDP(uri,{timeout:12000});
 const context=browser.contexts()[0];
 const appPage=()=>context.pages().find(p=>/^http:\/\/127\.0\.0\.1:\d+\//u.test(p.url()));
 await expect.poll(()=>Boolean(appPage()),{timeout:14000}).toBe(true);
 page=appPage();
 page.setDefaultTimeout(15500);
 page.on("pageerror",e=>report.issues.push(e.name));
 report.phase="app";
 await page.waitForURL(/http:\/\/127\.0\.0\.1:\d+\/.*/u,{timeout:44000});
 await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.desktop),{timeout:12000}).toBe("true");
 const ready=page.locator(again?"#welcome-new:visible,#proj-prompt:visible,.pick-row:visible":"#welcome-new:visible").first();
 await expect(ready).toBeVisible({timeout:23000});
 report.controlVisible=await ready.isVisible();
 report.launch=Date.now()-before;
 await expect(page.locator("html")).toHaveAttribute("lang",/^es/);
 report.es=true;
 if(process.env.QA_EXPECT_VERSION){
  await expect(page.locator("#version")).toContainText(process.env.QA_EXPECT_VERSION,{timeout:16000});
  report.version=process.env.QA_EXPECT_VERSION;
 }
 // A hidden Wine window can have no compositor surface. Keep rendered pixels
 // separate from DOM checks. Capture only the app's own isolated test surface.
 const path=join(out,again?"Windows-reinicio.png":"Windows.png");
 report.screenshot=await page.screenshot({path,animations:"disabled",timeout:3200}).then(()=>true,()=>false);
 if(!report.screenshot){
   const session=await context.newCDPSession(page);
   try{
     const capture=session.send("Page.captureScreenshot",{format:"png",fromSurface:false,captureBeyondViewport:false}).catch(()=>undefined);
     const data=await Promise.race([capture,delay(1900,null,{ref:false})]);
     if(data?.data&&data.data.length>6400){
       await writeFile(path,Buffer.from(data.data,"base64"));
       report.screenshot=true;
     }
   }finally{await session.detach().catch(()=>{});}
 }
 if(process.env.QA_WIN_SCRIPT)await(await import("./"+process.env.QA_WIN_SCRIPT+".mjs")).default({page,context,out,report});
 report.phase="done";
}catch(e){
 process.exitCode=1;report.error=e?.name;report.issue=String(e?.message??"").split("\n")[0]?.replace(/(?:ws|http)s?:\/\/[^ ]+/gi,"[local]").slice(0,89);
 if(page)await page.screenshot({path:join(out,"ventana.png"),timeout:2300}).catch(()=>{});
}finally{
 if(page)await page.close().catch(()=>{});
 if(browser)await browser.close().catch(()=>{});
 const exit=await Promise.race([done,delay(16000,null,{ref:false})]);
 if(!exit){child.kill("SIGTERM");process.exitCode=1;}
 report.exit=exit;
 await log.close();await readLog();
 await writeFile(join(out,"diagnostic.txt"),lines.replace(/(?:ws|http)s?:\/\/[^\s]+/gi,"[local]").replace(/#k=\S+/g,"[omitted]"),{mode:0o600});
 await writeFile(join(out,again?"restart.json":"test.json"),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}
