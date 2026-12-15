// Manual inclusion check. Only a brand new HOME with no credentials, a single local listener
// OR one free public model. Never inherit provider settings, user files, or a terminal login.
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {join} from "node:path";
import {writeFile,readFile,mkdir,mkdtemp} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {setTimeout as wait} from "node:timers/promises";
import {workspace} from "./prepare.mjs";
const here=process.env.FV_ROOT||process.cwd();
const env=process.env;
const test=env.FV_SMOKE;
if(!["local","gratis"].includes(test)||env.CI||env.QA_HOME||env.QA_APP||env.FV_LAB_CLIENT)throw Error("Prueba manual aislada");
const local=test==="local",dry=env.FV_EXERCISE==="catalog";
if(process.argv[1]===import.meta.filename){
 const home=await mkdtemp(join(workspace,"qa/Perfil de prueba "));
 console.log("Nuevo laboratorio",home);
 const cfg=join(home,".freevibe");
 await mkdir(cfg,{mode:0o700});
 const providers=JSON.parse(await readFile(join(here,"catalog/providers.json"),"utf8"));
 const disabledProviders=providers.filter(p=>local||p.id!=="kilo").map(p=>p.id);
 await writeFile(join(cfg,"config.json"),JSON.stringify({token:"fv-local-"+randomBytes(24).toString("base64url"),disabledProviders,maxAttempts:1}),{mode:0o600,flag:"wx"});
 let server;
 const stop=()=>{if(server?.exitCode===null)server.kill("SIGTERM")};
 process.on("exit",stop);
 try{
  if(local){
   const tmp=join(workspace,"qa/ollama-ensayo");
   const ls=createServer();ls.listen(0,"127.0.0.1");await once(ls,"listening");
   const port=ls.address().port;ls.close();await once(ls,"close");
   env.FV_OLLAMA="http://127.0.0.1:"+port;
   server=spawn("/usr/local/bin/ollama",["serve"],{env:{HOME:tmp,CFFIXED_USER_HOME:tmp,PATH:"/usr/bin:/bin:/usr/sbin:/sbin",OLLAMA_HOST:"127.0.0.1:"+port,OLLAMA_NO_CLOUD:"1",OLLAMA_MODELS:join(tmp,"models"),OLLAMA_KEEP_ALIVE:"0s",OLLAMA_MAX_LOADED_MODELS:"1",OLLAMA_NUM_PARALLEL:"1",OMP_NUM_THREADS:"1",GOMAXPROCS:"1",OLLAMA_CONTEXT_LENGTH:"12288"},stdio:"ignore"});
   for(let i=0;i<80;i++){
    const a=await fetch(env.FV_OLLAMA+"/api/tags",{signal:AbortSignal.timeout(600)}).then(r=>r.json()).catch(()=>null);
    if(a?.models?.some(m=>m.name==="qwen3:0.6b"))break;
    if(server.exitCode!==null||i===79)throw Error("No se encontró el modelo local");
    await wait(140);
   }
  }else if(!dry){
   const publicList=await (await fetch("https://ai-gateway.kilo.ai/api/v1/models",{signal:AbortSignal.timeout(9000),redirect:"error"})).json();
   const model=publicList.data.find(m=>m.id==="z-ai/glm-5.3:free");
   if(Number(model?.pricing?.prompt)!==0||Number(model?.pricing?.completion)!==0||!model.pricing.prompt||!model.pricing.completion)throw Error("No se ha podido verificar el precio cero");
   console.log("Kilo public model, no key, both rates zero");
   await writeFile(join(workspace,"qa/enviado-kilo.json"),JSON.stringify({model:model.id,at:Date.now()}),{mode:0o600,flag:"wx"});
  }
  env.QA_HOME=home;env.QA_SCRIPT="desktop/prueba-sin-clave.mjs";
  await import("./qa.mjs");
 }finally{stop()}
}
