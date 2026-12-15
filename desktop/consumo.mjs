// An isolated desktop with four deterministic clients. No real account data in recordings or guides.
import {join} from "node:path";
import {writeFile,mkdir} from "node:fs/promises";
import {expect} from "@playwright/test";
const cli=String.raw`#!/usr/bin/env node
const name=require("node:path").basename(process.argv[1]);
const args=process.argv.slice(2);
const iso=n=>new Date(Date.now()+n*60000).toISOString();
const emit=row=>console.log(JSON.stringify(row));
const privateId="DEMO-HIDDEN@invalid.test";
if(name==="codex"&&args[0]==="app-server"){
 require("node:readline").createInterface({input:process.stdin}).on("line",s=>{
   const f=JSON.parse(s);
   if(f.method==="initialize"){emit({id:f.id,result:{userAgent:"QA"}});return;}
   if(f.method==="initialized")return;
   if(f.method==="account/rateLimits/read"){
    const current=Math.floor(Date.now()/1000);
    emit({id:f.id,result:{email:privateId,rateLimits:{primary:{usedPercent:100,windowDurationMins:300,resetsAt:current+170*60},secondary:{usedPercent:58,windowDurationMins:10080,resetsAt:current+9000*60}}}});
   }
 });
 return;
}
if(name==="codex"&&args.includes("status"))console.error("Logged in using ChatGPT");
else if(name==="claude"&&args.at(-1)==="/usage")console.log("You are using your subscription\nCurrent session: 11% used\nCurrent week (all models): 27% used");
else if(name==="claude"&&args.includes("status"))emit({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty",email:privateId});
else if(name==="agy"&&args.includes("--status"))process.exit(0);
else if(name==="agy"&&args.includes("usage"))emit({email:privateId,status:"SUCCESS",command:{name:"usage",data:{groups:[
 {name:"Gemini",buckets:[{window:"5h",remaining_fraction:.67,reset_time:iso(170)},{window:"weekly",remaining_fraction:.81,reset_time:iso(5291)}]},
 {name:"Claude + GPT",buckets:[{window:"day",remaining_count:36,reset_time:iso(97)}]}
]}}});
else if(name==="grok"&&args.includes("whoami"))emit({email:privateId,isAuthenticated:true});
else if(name==="grok"&&args.includes("usage"))emit({email:privateId,status:"ok",usedPercent:36,period:"weekly",resetsAt:iso(5347)});
else process.exit(49);
`;
export async function examples(home){
 const dir=join(home,".local/bin");
 await mkdir(dir,{recursive:true});
 for(const name of ["codex","claude","agy","grok"])await writeFile(join(dir,name),cli,{mode:0o700,flag:"wx"});
 const usage=join(home,".freevibe","usage");await mkdir(usage,{recursive:true});
 const ledger=[];
 for(let i=0;i<5;i++){
  const t=Date.now()-i*86400000-20_000;
  const rows=["claude","codex","agy","grok"].map((who,k)=>({t,who,input:3560+i*719+k*401,output:701+k*96+i*135}));
  rows.push({who:"agy",input:0,output:0,unmetered:true,t});
  const file=join(usage,"direct-"+new Date(t).toISOString().slice(0,10)+".jsonl");
  await writeFile(file,rows.map(r=>JSON.stringify(r)).join("\n")+"\n",{mode:0o600,flag:"a"});
  ledger.push(file);
 }
}
export default async function trial({home,page,capture,status}) {
 await examples(home);
 await page.locator('[data-route="uso"]').first().click();
 const body=page.locator("#uso");
 const click=async selector=>page.locator("#qm-"+selector).click();
 const empty=async()=>{
  await expect(body.locator(".qm-wrap")).toHaveAttribute("data-private","true");
  await expect(body).toContainText("Cifras ocultas");
  await expect(body).not.toContainText(/\d|%|[$€]|DEMO-HIDDEN/u);
  await expect(body.locator("[role=meter], [role=progressbar], [aria-valuenow], svg text")).toHaveCount(0);
 };
 await expect(page.locator("#qm-client-agy")).toHaveAttribute("data-state","ready",{timeout:21500});
 await expect(page.locator("#qm-client-grok")).toHaveAttribute("data-state","ready");
 await expect(body).toContainText(/73\s*%/u,{timeout:16000});
 for (const n of [42,89,67,81,64])await expect(body).toContainText(new RegExp(n+"\\s*%","u"));
 await expect(body).not.toContainText("DEMO-HIDDEN");
 await capture("limites");
 for(const [key,n] of [["grok",64],["agy",67],["claude",73],["codex",42]]){
   await click("filter-"+key);
   await expect(body).toContainText(new RegExp(n+"\\s*%","u"));
   if(key==="agy")await capture("gemini");
 }
 await click("filter-all");
 await click("privacy");
 await empty();
 await capture("oculto");
 for(const mode of ["tokens","cost","limits"]){
   await click("tab-"+mode);
   for(const key of ["claude","agy","grok","codex","opencode","muse",...(mode==="limits"?[]:["gateway"]),"all"]){await click("filter-"+key);await empty();}
 }
 await page.reload();
 await empty();
 await click("privacy");
 await click("tab-tokens");
 await expect(body).toContainText("Gemini");
 await expect(body).toContainText("Grok");
 await page.waitForTimeout(720);
 await capture("tokens");
 await click("filter-grok");await capture("grok-local");
 await click("filter-all");
 await click("tab-cost");await page.waitForTimeout(450);await capture("coste");
 await click("tab-limits");
 await expect(body).toContainText(/73\s*%/u);
 status.checks.push({clients:4,privacy:"7 limit filters, 8 token and cost filters + reload",accountData:"synthetic",localData:true});
}
