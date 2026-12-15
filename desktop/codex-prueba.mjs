// Isolated local fixture for status and model selection. No generation unless a scenario explicitly supplies an answer.
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
export async function testCodex(home,answer="process.exit(41);",native=false){
if(!home.includes("Perfil de prueba ")||process.env.QA_HOME)throw Error("Only a new test home");
const script=String.raw`
const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2),home=process.env.HOME;
const emit=data=>console.log(JSON.stringify(data));
if(args.includes("status")){
  const gate=path.join(home,"hold-lookup");
  const until=Date.now()+6200;
  while(fs.existsSync(gate)&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,35);
  const ready=!fs.existsSync(path.join(home,"reject-lookup"));
  console.error(ready?"Logged in using ChatGPT":"Not logged in");process.exit(ready?0:1);
}
if(args[0]==="app-server"){
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const f=JSON.parse(line);
    if(f.method==="initialize")emit({id:f.id,result:{userAgent:"local-fixture"}});
    if(f.method==="account/rateLimits/read"){
      const file=path.join(home,"week-fixture.json");
      const data=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):{};
      const rateLimits={limitId:"codex",primary:{usedPercent:93,windowDurationMins:300}};
      if(typeof data.value==="number")rateLimits.secondary={usedPercent:data.value,windowDurationMins:10080,resetsAt:Math.round(Date.now()/1000)+36000};
      setTimeout(()=>emit({id:f.id,result:{rateLimits}}),data.wait||0);
    }
    if(f.method==="model/list")emit({id:f.id,result:{data:[
       {model:"gpt-6.1",displayName:"GPT-6.1 Terra",isDefault:true,supportedReasoningEfforts:["low","medium","high","xhigh"].map(reasoningEffort=>({reasoningEffort}))},
       {model:"gpt-test",displayName:"GPT Prueba",supportedReasoningEfforts:["low","xhigh","persistent"].map(reasoningEffort=>({reasoningEffort}))},
       {model:"gpt-small",displayName:"GPT Small",supportedReasoningEfforts:[{reasoningEffort:"low"}]}
    ]}});
  });
  return;
}
const input=fs.readFileSync(0,"utf8");
if(!input.includes("Freevibe project protocol"))process.exit(9);
`+answer;
const bin=join(home,".local","bin");
await mkdir(bin,{recursive:true});
await writeFile(join(bin,"codex"),"#!/usr/bin/env node\n"+(native?script.replace("Freevibe project protocol","You are working in the project opened in Freevibe"):script),{mode:0o700,flag:"wx"});
}
