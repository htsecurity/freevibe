/** Local native clients. Real packaged renderer / state / child-process adapter,
 * generated input only. Never run with an existing HOME or real account. */
import {expect} from "@playwright/test";
import {writeFile,readFile} from "node:fs/promises";
import {join} from "node:path";
import {workspace,testClient} from "./sesion.mjs";
import {testCodex} from "./codex-prueba.mjs";

const stream=String.raw`
const safe=fs.realpathSync(home);
if(!safe.includes("Perfil de prueba ")||!fs.realpathSync(".").startsWith(safe+path.sep+"proyectos"+path.sep))process.exit(75);
const packet=JSON.parse(input.split("\n").at(-1));
if(!packet.task.includes("pista")||!input.includes("brief public updates"))process.exit(81);
const codex=args.includes("exec");
const file="horario.js";
const open="Voy a comprobar de dónde sale la lista de pistas.";
const middle="La pista Norte ya estaba reservada. Voy a excluirla de las horas disponibles.";
const end="**Corregido.** La pista Norte ya no aparece libre a las seis. Verifiqué el cambio en \x60horario.js\x60.";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const did=(id,name,input)=>emit({type:"assistant",parent_tool_use_id:null,message:{content:[{type:"text",text:id==="r"?open:middle},{type:"thinking",thinking:"RAW_HIDDEN_PLAN"},{type:"tool_use",id,name,input}]}});
const result=id=>emit({type:"user",message:{content:[{type:"tool_result",tool_use_id:id,content:"RAW_HIDDEN_RESULT",is_error:false}]}});
const item=(what,kind="completed")=>emit({type:"item."+kind,item:what});
const msg=(id,text,phase="commentary")=>item({type:"agent_message",id,phase,text});
const call={id:"r",type:"command_execution",command:"/bin/zsh -lc 'cat horario.js'",status:"in_progress"};
const edit={id:"w",type:"file_change",changes:[{path:"horario.js",kind:"update",content:"RAW_HIDDEN_SOURCE"}]};
(async()=>{
 if(codex){
  emit({type:"thread.started",thread_id:"only-local"});
  item({id:"test",type:"reasoning",text:"RAW_HIDDEN_PLAN"});
  msg("open",open);item(call,"started");
 }else{
  emit({type:"assistant",parent_tool_use_id:"child",message:{content:[{type:"text",text:"RAW_HIDDEN_CHILD"},{type:"tool_use",id:"unused",name:"Bash",input:{command:"RAW_HIDDEN_ARG"}}]}});
  did("r","Read",{file_path:path.resolve(file)});
 }
 const current=fs.readFileSync(file,"utf8");
 await sleep(350);
 if(codex)item({...call,aggregated_output:"RAW_HIDDEN_RESULT",exit_code:0,status:"completed"});else result("r");
 await sleep(210);
 if(codex){msg("check",middle);item(edit,"started");}
 else did("w","Edit",{file_path:path.resolve(file),old_string:"RAW_HIDDEN_SOURCE"});
 for(let i=0;i<130&&!fs.existsSync(path.join(home,"finish"));i++)await sleep(90);
 fs.writeFileSync(file,current.replace("true","false"));
 if(!fs.readFileSync(file,"utf8").includes("false"))process.exit(4);
 if(codex){
   item({...edit,status:"completed"});msg("done",end,"final_answer");emit({type:"turn.completed",usage:{input_tokens:311,output_tokens:55}});
 }else{
   result("w");emit({type:"result",subtype:"success",result:end});
 }
})().catch(()=>process.exit(92));
`;

const managed=String.raw`
const safe=fs.realpathSync(home);
if(!safe.includes("Perfil de prueba ")||!input.includes('field "update"'))process.exit(53);
const history=JSON.parse(input.split("\n").at(-1)).messages;
const previous=history.at(-1);
let result;
if(previous.role==="tool"){
 if(!previous.content.includes("libreALasSeis=true")||input.includes("Voy a comprobar el horario"))process.exit(59);
 for(let i=0;i<130&&!fs.existsSync(path.join(home,"finish"));i++)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,85);
 result={answer:"**Ya lo he localizado.** La pista aparece libre porque el horario aún dice que está disponible."};
}else{
 if(!previous.content.includes("pista"))process.exit(74);
 result={tool:"read_file",args:{path:"horario.js"},update:"Voy a comprobar el horario que está usando la página."};
}
if(args.includes("exec")){
 emit({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(result)}});
 emit({type:"turn.completed",usage:{input_tokens:160,output_tokens:74}});
}else emit({type:"result",subtype:"success",result:JSON.stringify(result)});
`;

export default async function trial(qa){
 const {home,context,page,status,capture}=qa;
 const which=process.env.QA_071?.split("-")[0];
 const normal=process.env.QA_071?.endsWith("-ask");
 if(!["claude","codex"].includes(which)||process.env.QA_HOME||!home.includes("Perfil de prueba "))throw Error("Only disposable profiles allowed");
 const claude=which==="claude";
 await (claude?testClient:testCodex)(home,normal?managed:stream,!normal);
 const cdp=await context.newCDPSession(page);
 const size=async(width,height)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 await size(1290,830);
 await page.emulateMedia({colorScheme:claude?"light":"dark",reducedMotion:claude?"reduce":"no-preference"});
 const folder=await workspace(qa,"Reservas de pádel");
 await writeFile(join(folder,"horario.js"),"const libreALasSeis=true;\n",{flag:"wx"});
 const loc=s=>page.locator(s);
 const board=loc("#proj-work"),box=loc("#proj-prompt"),log=loc("#proj-log-col");
 await loc("#agent-trigger").click();await loc("#proj-agent-"+which).click();
 if(normal){
   await expect(loc("#proj-permissions")).toHaveAttribute("data-permission","ask");
   await box.fill("¿Por qué sigue saliendo libre la pista Norte?");
   await box.press("Enter");
   await expect(log).toContainText("Voy a comprobar el horario");
   await expect(log.locator(".tool")).toHaveCount(1);
   await expect(log.locator(".tool")).toHaveAttribute("data-state","ok");
   await expect(log.locator(".tool")).toContainText("horario.js");
   await capture("12-"+which+"-preguntar");
   await writeFile(join(home,"finish"),"ok",{flag:"wx"});
   await expect(board).toHaveAttribute("data-status","done");
   await expect(log).toContainText("Ya lo he localizado.");
   await expect(log).not.toContainText('"update"');
   await expect(log.locator(".trace-note")).toHaveCount(1);
   await expect(log.locator(".tool")).toHaveCount(1);
   await capture("13-"+which+"-preguntar");
   status.checks.push({which,mode:"ask",comments:1,tools:1,done:true});return;
 }
 const mode=claude?"dont-ask":"workspace";
 await loc("#proj-permissions").click();
 await loc("#agent-permissions [data-permission="+mode+"]").click();
 await expect(loc("#proj-permissions")).toHaveAttribute("data-permission",mode);
 await box.fill("La pista Norte ya está reservada a las seis. ¿Por qué sigue saliendo libre? Corrígelo.");
 await box.press("Enter");
 await expect(board).toHaveAttribute("data-status","running");
 await expect(log).toContainText("lista de pistas.");
 await expect(log).toContainText("horas disponibles.");
 await expect(log.locator(".trace-line[data-kind=write]")).toHaveCount(1);
 await expect(log.locator(".trace-line")).toHaveCount(2);
 await expect(log).not.toContainText("RAW_HIDDEN");
 await box.fill("¿Y a las siete?");
 await expect(loc("#proj-steer")).toBeHidden();
 await box.fill("");
 await capture("10-"+which+"-progreso");
 await writeFile(join(home,"finish"),"ok",{flag:"wx"});
 await expect(board).toHaveAttribute("data-status","done");
 await expect(log).toContainText("Verifiqué el cambio");
 await expect(log).not.toContainText("RAW_HIDDEN");
 await expect(log.locator(".trace-line[data-status=done]")).toHaveCount(2);
 expect((await readFile(join(folder,"horario.js"),"utf8"))).toContain("false");
 await capture("11-"+which+"-resultado");
 status.checks.push({which,mode,comments:2,steps:2,done:true,hiddenTools:true});
}
