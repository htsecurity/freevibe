// Playwright drives a hidden packaged FreeVibe under a disposable profile.
// The fake executable implements only the local JSON-RPC paths needed here.
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
import {workspace} from "./sesion.mjs";
import {record} from "./prueba-cuenta.mjs";

const client=String.raw`
const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2);
const safe=fs.realpathSync(process.env.HOME);
if(!safe.includes("Perfil de prueba "))process.exit(51);
const out=answer=>process.stdout.write(JSON.stringify(answer)+"\n");
if(args.includes("whoami")){out({isAuthenticated:true});process.exit(0);}
if(!args.includes("agent")||!args.includes("stdio")||args[args.indexOf("--permission-mode")+1]!=="default")process.exit(9);
const log=row=>fs.appendFileSync(path.join(safe,"local-evidence.jsonl"),JSON.stringify(row)+"\n");
const mode=fs.readFileSync(path.join(safe,"test-mode"),"utf8");
const id="local-"+process.pid;
const init={protocolVersion:1,agentCapabilities:{_meta:{"x.ai/capabilities":{}}}};
const session={sessionId:id,configOptions:[
  {id:"model",type:"select",category:"model",currentValue:"grok-4.7",options:[{value:"grok-4.7",name:"Grok 4.7"}]},
  {id:"mode",type:"select",currentValue:"default",options:[{value:"default",name:"Default"}]},
]};
const rpc=packet=>out({jsonrpc:"2.0",...packet}),finish=(id,result)=>rpc({id,result});
const update=data=>rpc({method:"session/update",params:{sessionId:id,update:data}});
const text=s=>update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:s}});
const tool=(toolCallId,kind,rawInput,status="in_progress")=>update({sessionUpdate:"tool_call",kind,status,toolCallId,rawInput});
const result=(toolCallId,status="completed")=>update({sessionUpdate:"tool_call_update",toolCallId,status});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function gate(key,limit=900){
 while(!fs.existsSync(path.join(safe,key))){
   if(--limit<0)process.exit(8);
   await wait(50);
 }
}
let active=false,permit;
require("node:readline").createInterface({input:process.stdin}).on("line",async line=>{
 const {id:call,method,params,result:answer}=JSON.parse(line);
 if(method==="initialize")return finish(call,init);
 if(method==="_x.ai/interject"){
  if(!params.sessionId)return rpc({id:call,error:{code:mode==="unsupported"?-32601:-32602,message:"Invalid params"}});
  if(!active||params.sessionId!==id||typeof params.text!=="string"||!params.interjectionId)process.exit(13);
  log({type:"steer",text:params.text});
  if(mode==="refusal"||mode==="queue-error")return rpc({id:call,error:{code:-32601,message:"Not available"}});
  if(mode==="timeout")return;
  if(mode==="race")return process.exit(4);
  if(params.text.startsWith("Ahora"))rpc({method:"_x.ai/session/interjection",params});
  else rpc({method:"_x.ai/session/interjection",params:{...params,sessionId:"another",text:"RAW_HIDDEN"}});
  await wait(220);
  return finish(call,{status:"queued"});
 }
 if(method==="session/new")return finish(call,session);
 if(method==="session/cancel")return process.exit(0);
 if(!method&&call===900)return permit?.(answer);
 if(method!=="session/prompt")return;
 if(active||params.sessionId!==id||!fs.realpathSync(".").startsWith(safe+path.sep+"proyectos"+path.sep))process.exit(55);
 active=true;
 const q=JSON.parse(params.prompt[0].text.split("\n").at(-1));
 log({type:"prompt",text:q.task,previous:q.previous.map(m=>m.content)});
 if(q.task.startsWith("Después")||q.task.startsWith("Segunda")){
    text("Recibido en el siguiente turno.");
    return finish(call,{stopReason:"end_turn"});
 }
 await wait(220);
 update({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"RAW_HIDDEN_THOUGHT"}});
 text("Voy a comprobar si el");
 await wait(130);
 text(" formulario de reserva guarda los datos cuando pulsas «Continuar». Revisaré también qué ocurre al volver a la pantalla anterior.");
 await wait(mode==="demo"?1050:105);
 for(let i=0;i<5;i++){
   const name=["index.html","reserva.js","estado.js","pasos.js","reserva.test.js"][i];
   tool("f"+i,"read",{path:process.cwd()+"/"+name,value:"RAW_HIDDEN_ARG"});
   fs.readFileSync(name);
   await wait(mode==="demo"?290:145);
   result("f"+i);
 }
 text("Ya he encontrado la causa. ");
 text("El botón cambia de pantalla antes de guardar la hora.");
 await wait(mode==="demo"?610:110);
 tool("v","execute",{command:"node --test --unused=RAW_HIDDEN_FLAG"});
 result("v","failed");
 tool("e","edit",{path:process.cwd()+"/reserva.js"});
 if(mode==="permission"||mode==="permit"){
  rpc({id:900,method:"session/request_permission",params:{sessionId:id,toolCall:{toolCallId:"e",title:"Guardar la hora",kind:"edit",rawInput:{Path:"reserva.js",Content:"actualizar"}},options:[{kind:"allow_once",optionId:"once"},{kind:"reject_once",optionId:"no"}]}});
  const reply=await new Promise(r=>{permit=r;});
  log({type:"permission",once:reply?.outcome?.optionId==="once"});
  if(reply?.outcome?.optionId!=="once"){
   result("e","failed");text("Se ha rechazado la edición.");
   return finish(call,{stopReason:"end_turn"});
  }
 }
 await gate("finish");
 if(mode==="broken"){
   text("El cambio sigue pendiente de comprobar.");
   await wait(120);
   return process.exit(4);
 }
 const program=fs.readFileSync("reserva.js","utf8");
 fs.writeFileSync("reserva.js",program.replace("siguiente(); guardar();","guardar(); siguiente();"));
 result("e");
 tool("check","execute",{command:"node --test"});
 result("check",fs.readFileSync("reserva.js","utf8").includes("guardar(); siguiente();")?"completed":"failed");
 text("**Listo.** El botón «Continuar» ya guarda la hora antes de avanzar.");
 await wait(190);
 text(" Lo he comprobado en \x60reserva.js\x60.");
 active=false;
 return finish(call,{stopReason:"end_turn"});
});
`;
export default async function trial(qa){
 const {home,context,page,status,capture}=qa;
 if(process.env.QA_HOME||!home.includes("Perfil de prueba "))throw Error("Only disposable profiles allowed");
 const mode=process.env.QA_071||"main";
 const bin=join(home,".local","bin");
 await mkdir(bin,{recursive:true});
 await writeFile(join(home,"test-mode"),mode,{flag:"wx"});
 await writeFile(join(bin,"grok"),"#!/usr/bin/env node\n"+client,{mode:0o700,flag:"wx"});
 const cdp=await context.newCDPSession(page);
 const size=async(width,height)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 await size(1280,800);
 await page.emulateMedia({colorScheme:"dark",reducedMotion:"no-preference"});
 const folder=await workspace(qa,"Reservas del club");
 const activity=async()=>JSON.parse("["+String(await readFile(join(home,"local-evidence.jsonl"))).trim().split("\n").join(",")+"]");
 for(const name of ["index.html","reserva.js","estado.js","pasos.js","reserva.test.js"])
    await writeFile(join(folder,name),name==="reserva.js"?"function continuar(){ siguiente(); guardar(); }\n":"// ensayo local\n",{flag:"wx"});
 const loc=s=>page.locator(s);
 const board=loc("#proj-work"),box=loc("#proj-prompt"),log=loc("#proj-log-col"),gate=loc("#proj-cards .pcard").first();
 const now=loc("#proj-steer"),queued=loc("#proj-queue-list .queue-now");
 page.on("response",response=>{
   const endpoint=new URL(response.url()).pathname.split("/").at(-1);
   if(["steer","input","acp","state","abort","settings"].includes(endpoint)) console.log("QA endpoint",endpoint,response.status());
 });
 page.on("pageerror",error=>console.log("JS:",error.name,error.message.slice(0,160)));
 const shot=async label=>{
   await capture(label);
   expect(await loc("body").innerText()).not.toContain("RAW_HIDDEN");
   const geometry=await page.evaluate(()=>{
     const r=s=>globalThis.document.querySelector(s)?.getBoundingClientRect();
     const prompt=r("#proj-prompt"),log=r("#proj-log"),stop=r("#run-stop");
     const areas=["#proj-controls","#proj-queue","#proj-steer","#proj-send","#proj-work","#proj-dock",".queue-item","#proj-log-col"];
     const over=areas.filter(s=>{const el=globalThis.document.querySelector(s);return el?.getBoundingClientRect().width>0&&(el.scrollWidth>el.clientWidth+2||r(s).right>globalThis.innerWidth+2)});
     const check=selector=>{
       const b=r(selector);const bounds=[r(selector+" .ic"),r(selector+" .enqueue-label")];
       if(!b?.width||bounds.some(child=>!child?.width))return;
       const [symbol,words]=bounds;
       if(words.top<b.top-1||words.bottom>b.bottom+1||Math.abs((words.y+words.height/2)-(symbol.y+symbol.height/2))>2||symbol.right>words.left)over.push("queue alignment");
     };
     check("#proj-send[data-enqueue]");
     return {over,prompt:prompt.bottom<=globalThis.innerHeight+1,stop:!stop||stop.right<=globalThis.innerWidth,space:Math.round(log.height)};
   });
   status.checks.push({label,geometry});console.log(label,geometry);
   expect(geometry.over).toEqual([]);expect(geometry.prompt).toBe(true);expect(geometry.stop).toBe(true);
 };
 const release=()=>writeFile(join(home,"finish"),"yes",{flag:"wx"});
 const choose=async()=>{
  await loc("#agent-trigger").click();await loc("#proj-agent-grok").click();
  await expect(loc('[data-client-model="grok-4.7"]')).toHaveAttribute("aria-pressed","true");
  await loc("#agent-acp-use").click();
  await expect(loc("#proj-acp-model")).toContainText("Grok 4.7");
 };
 await choose();
 if(await loc("#star-dismiss").isVisible())await loc("#star-dismiss").click();
 const film=mode==="demo"?await record(qa):undefined;
 if(film){
   await box.focus();
   await box.pressSequentially("Al pulsar Continuar pierdo la hora de la reserva. ¿Lo arreglas?",{delay:28});
   await page.waitForTimeout(380);
 }else await box.fill("Al pulsar Continuar pierdo la hora de la reserva. ¿Lo arreglas?");
 await box.press("Enter");
 await expect(board).toHaveAttribute("data-status","running");
 await expect(log).toContainText("la pantalla anterior.");
 await expect(log).toContainText("antes de guardar la hora.");
 await expect(loc(".trace-line[data-kind=write]")).toHaveCount(1);
 const first="Ahora conserva también la fecha elegida.";
 const second="Mantén el diseño del calendario.";
 if(film){
    await loc(".trace-fold summary").first().click();
    await page.waitForTimeout(1200);
    await loc(".trace-fold summary").first().click();
    await box.pressSequentially("Ahora céntrate en la hora. Mantén el diseño del calendario.",{delay:39});
    await expect(now).toBeVisible();
    await page.waitForTimeout(740);
    await box.press("Enter");
    await expect(queued).toHaveCount(1);await queued.hover();
    await page.waitForTimeout(1150);
    await queued.click({delay:140});
    await expect(log).toContainText("Recibido por Grok durante la tarea");
    await page.waitForTimeout(1300);
    await release();await expect(board).toHaveAttribute("data-status","done");
    if(await loc("#star-dismiss").isVisible())await loc("#star-dismiss").click();
    await expect(log).toContainText("antes de avanzar.");
    await page.waitForTimeout(1950);
    await film();expect((await activity()).map(r=>r.type)).toEqual(["prompt","steer"]);
    await shot("Final");return;
 }
 await box.fill(first);
 const asks=mode==="permission"||mode==="permit";
 if(mode==="unsupported"||asks){
   if(asks)await expect(gate).toBeVisible();
   await expect(now).toBeHidden();
   if(asks){
      // A click in the first 250 ms is deliberately rejected by the client and broker.
      // Let the card be read and start a fresh pointer gesture inside the intended button.
      const once=mode==="permit";
      const choice=gate.locator(".pcard-opt").filter({hasText:once?/Sí, solo esta vez/:/No$/u});
      await capture(once?"Permitir":"Rechazar");
      await page.mouse.move(14,17);await choice.hover();await choice.click();
      await expect(gate).toBeHidden();
      await expect.poll(async()=> (await activity()).find(row=>row.type==="permission")?.once).toBe(once);
      await expect(box).toHaveValue(first);
      if(once){
        await expect(now).toBeVisible();await release();await expect(log).toContainText("antes de avanzar.");
      }else await expect(log).toContainText("rechazado");
      expect((await readFile(join(folder,"reserva.js"),"utf8")).includes("guardar(); siguiente();")).toBe(once);
   }else{
      await box.fill("Después dime qué ha cambiado.");await box.press("Enter");
      await expect(loc(".queue-item")).toHaveCount(1);
      await expect(queued).toHaveCount(0);await release();
      await expect(log).toContainText("Recibido en el siguiente turno.");
   }
   await expect(board).toHaveAttribute("data-status","done");
   expect((await activity()).some(r=>r.type==="steer")).toBe(false);return;
 }
 await expect(now).toBeVisible();
 if(mode==="cancel"){
   await loc("#run-stop").click();
   await expect(board).toHaveAttribute("data-status","cancelled");
   await expect(now).toBeHidden();await expect(box).toHaveValue(first);
   await expect(log).toContainText("antes de guardar la hora.");
   expect(await activity()).toHaveLength(1);
   await shot("Detenida");return;
 }
 if(mode==="queue-error"){
   await box.press("Enter");
   await expect(queued).toHaveCount(1);await box.fill(second);await queued.click();
   await expect(queued).toHaveCount(0);await expect(box).toHaveValue(first+"\n"+second);
   await expect(loc("#proj-banner")).toBeVisible();
   await release();await expect(board).toHaveAttribute("data-status","done");
   await expect(box).toHaveValue(first+"\n"+second);
   expect((await activity()).map(r=>r.type)).toEqual(["prompt","steer"]);return;
 }
 if(mode==="english"){
   await loc('[data-lang="en"]:visible').first().click();
   await expect(now).toHaveText("Send now");await expect(log).toContainText("Read 5 files");
   await expect(loc("#proj-send")).toHaveAccessibleName(/Queue for later/);
   await expect(loc("#run-stop")).toHaveAccessibleName("Stop task");
   await box.press("Enter");await expect(queued).toHaveText("Send now");
   await box.fill(second);await queued.click();await expect(log).toContainText("Received by Grok");
   await expect(box).toHaveValue(second);
   await release();await expect(board).toHaveAttribute("data-status","done");
   expect(await activity()).toHaveLength(2);return;
 }
 if(mode==="broken"){
   await release();await expect(board).toHaveAttribute("data-status","error");
   await expect(log).toContainText("El cambio sigue pendiente de comprobar.");
   await expect(now).toBeHidden();await expect(box).toHaveValue(first);await shot("corte");return;
 }
 if(["refusal","timeout","race"].includes(mode)){
   await now.click();await expect(box).toHaveValue(first,{timeout:8500});
   await expect(loc("#proj-banner")).toBeVisible();
   if(mode!=="race")await release();
   await expect(board).toHaveAttribute("data-status",mode==="race"?"error":"done");
   expect((await activity()).filter(r=>r.type==="steer")).toHaveLength(1);return;
 }
 await shot("01-Paso-a-paso");
 await box.press("Enter");
 await expect(queued).toHaveCount(1);
 await box.fill(second);await expect(now).toBeVisible();
 await shot("02-Enviar-ahora");
 if(mode==="widths"){
   for(const [w,h] of [[1440,900],[1120,740],[1010,680],[820,650],[740,560],[690,720],[580,830],[390,715],[343,690]]){
     await size(w,h);await page.waitForTimeout(140);await shot("Ancho-"+w);
   }
   await release(); await expect(board).toHaveAttribute("data-status","done");return;
 }
 await size(390,844);
 await expect.poll(()=>loc("#proj-log").evaluate(node=>node.scrollHeight-node.clientHeight-node.scrollTop)).toBeLessThan(3);
 await shot("03-Movil");
 const count=loc("#proj-queue-count");
 await count.focus();await page.keyboard.press("Space");
 await expect(queued).toBeHidden();await expect(box).toHaveValue(second);
 await expect(now).toBeVisible();
 await count.press("Enter");
 await expect(queued).toBeVisible();
 // Toggling the queue resizes the transcript. Let ResizeObserver follow
 // the new bottom before scrolling back, as a reader would do.
 await loc("#proj-log").evaluate(async node=>{
   await new Promise(resolve=>globalThis.requestAnimationFrame(()=>globalThis.requestAnimationFrame(resolve)));
   if(node.scrollHeight<=node.clientHeight)throw Error("Expected an overflowing transcript");
   node.scrollTop=0;
 });
 await expect(loc("#proj-latest")).toBeVisible();
 await box.fill(second+"\n\n");
 await expect(loc("#proj-latest")).toBeVisible();
 expect(await loc("#proj-log").evaluate(node=>node.scrollTop)).toBeLessThan(4);
 await loc("#proj-latest").click();await expect(loc("#proj-latest")).toBeHidden();
 await box.fill(second);
 await size(1280,800);
 await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});
 await shot("04-Claro");
 await queued.click();await expect(queued).toHaveCount(0);
 await expect(log).toContainText("Recibido por Grok durante la tarea");
 await expect(box).toHaveValue(second);
 await now.focus();await page.keyboard.press("Enter");
 await box.fill("Lo siguiente");
 await expect(log).toContainText("Enviado a Grok durante la tarea");
 await expect(box).toHaveValue("Lo siguiente");
 await expect(loc(".queue-item")).toHaveCount(0);
 const history=await activity();
 expect(history.map(r=>r.type)).toEqual(["prompt","steer","steer"]);
 expect(history.slice(1).map(r=>r.text)).toEqual([first,second]);
 await box.fill("");
 await page.emulateMedia({colorScheme:"dark",reducedMotion:"no-preference"});
 await release();
 await expect(board).toHaveAttribute("data-status","done");
 await expect(log).toContainText("antes de avanzar.");
 expect((await activity()).length).toBe(3);
 expect((await readFile(join(folder,"reserva.js"),"utf8"))).toContain("guardar(); siguiente();");
 await shot("05-Resultado");
 await loc(".trace-fold summary").first().click();await expect(log).toContainText("estado.js");
 await shot("06-Desplegado");
 const route=await page.evaluate(()=>globalThis.location.hash);
 const settings=async()=>{await page.evaluate(()=>{globalThis.location.hash="#/ajustes/general";});await expect(loc("#conversation-title")).toBeVisible();};
 const select=async name=>{
   const save=page.waitForResponse(r=>r.request().method()==="PUT"&&new URL(r.url()).pathname==="/app/api/settings");
   await loc('[data-conversation-choice="'+name+'"]').click();expect((await save).ok()).toBe(true);
   await expect(loc('[data-conversation-choice="'+name+'"]')).toHaveAttribute("aria-pressed","true");
 };
 const back=async()=>{await page.evaluate(path=>{globalThis.location.hash=path;},route);await expect(box).toBeVisible();};
 await settings();await select("simple");await capture("07-Ajustes");
 await page.reload();await expect(loc('[data-conversation-choice="simple"]')).toHaveAttribute("aria-pressed","true");
 await back();await expect(log).toContainText("antes de avanzar.");await expect(loc(".trace-line")).toHaveCount(0);
 await shot("08-Simplificada");
 await settings();await select("steps");await back();
 await expect(loc(".trace-fold")).toHaveCount(1);
 await expect(log.locator(".steer-receipt")).toHaveCount(2);
 const timeline=await log.innerText();
 const fragments=["pantalla anterior.","Leyó 5 archivos","guardar la hora.","Ahora conserva también","Mantén el diseño","Comprobó","antes de avanzar."];
 const positions=fragments.map(word=>timeline.indexOf(word));
 expect(positions.every((p,i)=>p>=0&&(!i||p>positions[i-1]))).toBe(true);
 await shot("09-Recuperado");
 expect((await activity()).length).toBe(3);
 status.checks.push({mode,turns:1,steers:2,queueEmpty:true,restored:true});
}
