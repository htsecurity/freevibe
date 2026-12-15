// An isolated desktop with a simulated ACP client. All state, HTTP, events, disk diffs and UI are real.
// No user credentials, global CLI or remote endpoint is reachable from this fixture.
import {mkdir,writeFile,readFile,access} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
import {workspace} from "./sesion.mjs";
import {grantOnce,record} from "./prueba-cuenta.mjs";
const script=String.raw`
const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2);
const emit=data=>process.stdout.write(JSON.stringify(data)+"\n");
if(args.includes("whoami")){emit({isAuthenticated:true});process.exit(0);}
if(!args.includes("agent")||!args.includes("stdio")||args[args.indexOf("--permission-mode")+1]!=="default")process.exit(9);
const sessionId="qa-not-a-real-session";
const info={sessionId,configOptions:[
 {id:"model",type:"select",category:"model",currentValue:"grok-4.7",options:[{value:"grok-4.7",name:"Grok 4.7"}]},
 {id:"mode",type:"select",currentValue:"default",options:[{value:"default",name:"Default"}]},
]};
const rpc=packet=>emit({jsonrpc:"2.0",...packet}),done=(id,result)=>rpc({id,result});
const update=data=>rpc({method:"session/update",params:{sessionId,update:data}});
const tool=(id,title,rawInput,status,kind)=>update({sessionUpdate:"tool_call",title,toolCallId:id,status,kind,rawInput});
const change=(id,status,extra)=>update({sessionUpdate:"tool_call_update",toolCallId:id,status,...extra});
const message=text=>update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let submit;
let permission;
require("node:readline").createInterface({input:process.stdin}).on("line",async line=>{
 const {id,method,params,result}=JSON.parse(line);
 if(method==="initialize")return done(id,{protocolVersion:1,agentCapabilities:{}});
 if(method==="session/new")return done(id,info);
 if(method==="session/cancel")return process.exit(0);
 if(id===900&&!method)return permission?.(result?.outcome?.optionId==="once");
 if(method!=="session/prompt")return;
 if(!process.cwd().startsWith(fs.realpathSync(process.env.HOME)+path.sep+"proyectos"+path.sep))process.exit(10);
 submit=id;
 const text=params.prompt[0].text;
 fs.appendFileSync(path.join(process.env.HOME,"envios-verificados"),"1");
 const last=text.slice(-840).split(/(?=Pausa de prueba|Permiso de prueba|Interrupción de prueba|Límite de prueba)/u).at(-1);
 if(last.includes("Pausa de prueba"))return;
 if(last.includes("Permiso de prueba")){
   rpc({id:900,method:"session/request_permission",params:{sessionId,toolCall:{title:"Guardar borrador",kind:"edit",rawInput:{Path:"borrador.html",Content:"Prueba"}},options:[{kind:"allow_once",optionId:"once"},{kind:"reject_once",optionId:"no"}]}});
   const yes=await new Promise(r=>{permission=r;});
   message(yes?"Acción autorizada":"Acción rechazada");
   return done(id,{stopReason:"end_turn"});
 }
 if(last.includes("Interrupción de prueba")){
   tool("f2","write_file",{file_path:"agenda.html"},"in_progress","edit");
   fs.writeFileSync("agenda.html","<main><h1>Agenda</h1><p>Pista Norte</p></main>",{flag:"wx"});
   change("f2","completed");
   await wait(940);
   return process.exit(4);
 }
 if(last.includes("Límite de prueba")){
   return done(id,{stopReason:"max_turn_requests"});
 }
 await wait(480);
 update({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"RAW_HIDDEN_THOUGHT"}});
 await wait(650);
 tool("r","read_file",{file_path:process.cwd()+"/club.json",private:"RAW_HIDDEN_ARG"},"in_progress","other");
 await wait(1600);
 if(JSON.parse(fs.readFileSync("club.json","utf8")).reservas.length!==1)process.exit(35);
 change("r","completed");
 await wait(10800);
 message("La pista está ocupada a las seis. ");
 await wait(1300);
 const content="<main><h1>Pista Norte</h1><p>18:00 · Ocupada</p><p>19:00 · Libre</p></main>";
 const input={Path:"horario.html",Content:content};
 tool("w","write_file",input,"pending","edit");
 rpc({id:900,method:"session/request_permission",params:{sessionId,toolCall:{toolCallId:"w",title:"Guardar el horario",kind:"edit",rawInput:input},options:[{kind:"allow_once",optionId:"once"},{kind:"reject_once",optionId:"no"}]}});
 const yes=await new Promise(r=>{permission=r;});
 if(!yes)process.exit(12);
 change("w","in_progress",{locations:[{path:process.cwd()+"/horario.html"}]});
 await wait(1400);
 fs.writeFileSync("horario.html",content,{flag:"wx"});
 change("w","completed");
 await wait(650);
 change("c","in_progress",{kind:"execute",rawInput:{command:"node --test --unused=RAW_HIDDEN_FLAG"}});
 await wait(1700);
 const html=fs.readFileSync("horario.html","utf8");
 change("c",html.includes("19:00 · Libre")?"completed":"failed");
 await wait(730);
 message("He guardado el horario. La de las siete está libre.");
 await wait(450);
 done(submit,{stopReason:"end_turn"});
});
`;
export default async function trial(qa){
 const {home,context,page,status,capture}=qa;
 if(process.env.QA_HOME||!home.includes("Perfil de prueba "))throw Error("Only disposable profiles allowed");
 const bin=join(home,".local","bin");
 await mkdir(bin,{recursive:true});
 await writeFile(join(bin,"grok"),"#!/usr/bin/env node\n"+script,{mode:0o700,flag:"wx"});
 const cdp=await context.newCDPSession(page);
 const size=async(width,height)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 await size(1280,768);
 if(process.env.QA_DARK==="1")await page.emulateMedia({colorScheme:"dark",reducedMotion:"no-preference"});
 const folder=await workspace(qa,"Pista Norte");
 await writeFile(join(folder,"club.json"),JSON.stringify({pista:"Norte",hora:"18:00",reservas:["Alba"],capacidad:1}),{flag:"wx"});
 const loc=s=>page.locator(s);
 const board=loc("#proj-work"),verb=loc(".run-verb"),box=loc("#proj-prompt"),gate=loc("#proj-cards .pcard").first();
 let sent=0;
 page.on("response",resp=>{const endpoint=new URL(resp.url()).pathname.split("/").at(-1);if(["input","acp","state","abort"].includes(endpoint)) console.log("QA endpoint",endpoint,resp.status());});
 const send=async q=>{
  await expect(loc("#agent-acp")).not.toBeVisible();
  await expect(loc("#proj-acp-model")).toContainText("Grok 4.7");
  await box.fill(q);console.log("Envío de prueba",++sent);
  const input=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/input"),{timeout:4800});
  await box.press("Enter");
  const reply=await input;
  expect(reply.ok()).toBe(true);
 };
 const choose=async()=>{
  if(await loc("#proj-agent-grok").getAttribute("aria-pressed")!=="true"||!(await loc("#proj-acp-model").innerText()).includes("Grok 4.7")){
   await loc("#agent-trigger").click();await loc("#proj-agent-grok").click();
   await expect(loc('[data-client-model="grok-4.7"]')).toHaveAttribute("aria-pressed","true");
   await loc("#agent-acp-use").click();
  }
 };
 const result={client:"Grok Build • fixture ACP v1",viewport:"1280x768",steps:[]};
 const checkpoint=async name=>{
   await capture(name);
   expect(await board.innerText()).not.toContain("RAW_HIDDEN");
   expect(await page.locator("body").innerText()).not.toContain("RAW_HIDDEN");
   const geom=await page.evaluate(()=>{
    const r=s=>document.querySelector(s)?.getBoundingClientRect();
    const board=r("#proj-work"),prompt=r("#proj-prompt"),log=r("#proj-log"),stop=r("#run-stop");
    return {visible:board.y>=0&&prompt.bottom<=innerHeight+1&&(!stop||stop.right<=innerWidth),space:Math.round(log.height),overflow:document.documentElement.scrollWidth>innerWidth};
   });
   expect(geom.visible).toBe(true);expect(geom.overflow).toBe(false);
   result.steps.push({name,geometry:geom,label:await verb.textContent()});
 };
 await choose();
 if(process.env.QA_DARK==="1")await capture("inicio-oscuro");
 if(await loc("#star-dismiss").isVisible())await loc("#star-dismiss").click();
 await box.fill("¿Qué pista queda libre a las siete? Guárdame una página con el horario.");
 const finish=await record(qa);
 await page.waitForTimeout(500);
 await box.press("Enter");
 await expect(board).toHaveAttribute("data-status","running");
 await expect(verb).toContainText("Leyendo club.json",{timeout:8500});
 await checkpoint("leyendo");
 await loc("#run-button").focus();await page.keyboard.press("Space");
 await expect(loc("#run-detail")).toBeVisible();
 await checkpoint("registro");
 await loc("#run-button").click();
 await box.focus();
 await expect(board).toHaveAttribute("data-tone","quiet",{timeout:14500});
 await expect(box).toBeFocused();
 await expect(board).toContainText("Sin novedades");
 await checkpoint("esperando");
 await expect(verb).toContainText("Recibiendo respuesta",{timeout:6000});
 await expect(loc("#proj-log")).not.toContainText("La pista está ocupada");
 await expect(gate).toBeVisible();
 await expect(verb).toContainText("Te toca decidir");
 await expect(gate).toContainText("horario.html");
 await expect(gate).toHaveAccessibleDescription(/Grok Build.*horario\.html.*Pista Norte/u);
 const ids=(await gate.getAttribute("aria-describedby")).split(" ");
 for(const id of ids)await expect(gate.locator("#"+id)).toBeVisible();
 await checkpoint("pendiente");
 await grantOnce(page,gate,gate.locator('[data-value="allow"]'));
 await expect(verb).toContainText("Editando");
 await checkpoint("guardando");
 await expect(verb).toContainText("Probando");
 await expect(board).toContainText("1 archivo");
 await checkpoint("probando");
 await expect(board).toHaveAttribute("data-status","done");
 await expect(loc("#run-open")).toBeVisible();
 await checkpoint("listo");
 await loc("#run-open").click();
 await loc("#project-html-open").click();
 await expect(loc("#project-html-image img")).toBeVisible();
 await checkpoint("resultado");
 await finish();
 await page.keyboard.press("Escape");
 await page.reload();
 await expect(board).toHaveAttribute("data-status","done");
 await choose();
 await send("Pausa de prueba");
 await expect(board).toHaveAttribute("data-status","running");
 await page.waitForTimeout(2400);
 console.log("Recargar durante");
 await page.reload();
 await expect(board).toHaveAttribute("data-status","running",{timeout:11000});
 await size(850,690);
 await page.emulateMedia({reducedMotion:"reduce",colorScheme:"dark"});
 await box.fill("Borrador intacto");
 await checkpoint("reabrir-durante");
 expect(await board.evaluate(n=>n.getAnimations({subtree:true}).length)).toBe(0);
 await loc("#run-stop").click();
 await expect(board).toHaveAttribute("data-status","cancelled");
 await expect(box).toHaveValue("Borrador intacto");
 await checkpoint("detenido");
 await loc("#run-continue").click();await expect(box).toHaveValue("Borrador intacto");
 await choose();
 await send("Permiso de prueba");
 await expect(gate).toBeVisible();
 await checkpoint("permiso-estrecho");
 await grantOnce(page,gate,gate.locator(".pcard-opt").first());
 await expect(board).toHaveAttribute("data-status","done");
 expect(await access(join(folder,"borrador.html")).then(()=>true,()=>false)).toBe(false);
 await send("Límite de prueba");
 await expect(board).toHaveAttribute("data-status","error");
 await expect(board).toContainText("límite de peticiones");
 await size(1280,768);
 await send("Interrupción de prueba");
 await expect(board).toHaveAttribute("data-status","running");
 await expect(board).toHaveAttribute("data-status","error");
 await expect(board).toContainText("conexión");
 await expect(board).toContainText("1 archivo");
 await checkpoint("interrupcion");
 await page.reload();
 await expect(board).toHaveAttribute("data-status","error");
 await expect(loc("#run-open")).toBeVisible();
 await loc("#run-button").click();
 await expect(loc("#run-detail")).toContainText("agenda.html");
 await checkpoint("fallo-registro");
 await loc("#run-open").click();
 await expect(loc("#project-html-open")).toBeVisible();
 await page.keyboard.press("Escape");
 await loc("#run-continue").click();
 await expect(box).toHaveValue(/Revisa primero/);
 expect((await readFile(join(home,"envios-verificados"),"utf8")).length).toBe(5);
 expect((await readFile(join(folder,"agenda.html"),"utf8"))).toContain("Pista Norte");
 await checkpoint("borrador");
 status.checks.push({...result,network:status.outside,stopWhileTyping:true,approved:1,denied:1,recovery:"draft only",reopened:"running, done & error"});
}
