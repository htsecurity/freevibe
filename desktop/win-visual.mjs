// Optional visual check on the process under desktop/win-qa.mjs only.
import {join} from "node:path";
import {realpath} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import booking from "./win-reservas.mjs";
const idle=()=>{
 const output=execFileSync("/usr/sbin/ioreg",["-r","-c","IOHIDSystem","-d","1"],{encoding:"utf8"});
 return Number(output.match(/"HIDIdleTime"\s+=\s+([0-9]+)/)?.[1]??0)/1e9;
};
export default async function visibleTrial(qa){
 const {page,context,out,report}=qa;
 const {WINC,CXLAB,CX_BOTTLE,FVBASE,CXROOT}=process.env;
 if(!FVBASE||CXLAB!==join(FVBASE,"qa/Win laboratory")||CX_BOTTLE!=="FreevibeQA"||!report.profile.startsWith("Pantalla QA ")||
 WINC!==join(CXLAB,"Bottles",CX_BOTTLE,"drive_c")||await realpath(WINC)!==WINC||CXROOT!=="/Applications/CrossOver.app/Contents/SharedSupport/CrossOver")throw Error("QA bottle required");
 const session=await context.browser().newBrowserCDPSession();
 try{
   report.phase="painting";
   const {processInfo}=await session.send("SystemInfo.getProcessInfo").catch(()=>({processInfo:[]}));
   const parents=processInfo.filter(row=>row.type==="browser");
   if(parents.length===1&&Number.isInteger(parents[0].id)&&parents[0].id>0&&idle()>300){
     const windowTool=join(WINC,"Freevibe QA/SoloMiVentana.exe");
     if(await realpath(windowTool)!==windowTool)throw Error("QA helper unavailable");
     try{
       execFileSync(join(CXROOT,"bin/wine"),["--no-gui","--no-update","--bottle",CX_BOTTLE,"--wait",String.raw`C:\Freevibe QA\SoloMiVentana.exe`,String(parents[0].id)],{
         cwd:CXLAB,env:{...process.env,FV_TEST_VISIBLE:"FreevibeQA-061"},stdio:"ignore",timeout:14000});
       report.showInactive=true;
     }catch(error){report.showInactive=false;report.helperResult=error.status;}
     await page.waitForTimeout(1000);
     report.homeShot=await page.screenshot({path:join(out,"Windows-Home.png"),timeout:5400,animations:"disabled"}).then(()=>true,()=>false);
   }else report.noQAWindow=true;
 }finally{await session.detach().catch(()=>{});}
 await booking(qa);
 report.templateShot=await page.screenshot({path:join(out,"Windows-Reservas.png"),animations:"disabled",timeout:4500}).then(()=>true,()=>false);
}
