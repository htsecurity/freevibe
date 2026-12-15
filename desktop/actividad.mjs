// Disposable CLI fixture with real DOM input, permissions, per-session bookkeeping and packaged runtime.
import {expect} from "@playwright/test";
import {testClient,workspace} from "./sesion.mjs";
import {watch} from "./prueba-cuenta.mjs";
const fake=String.raw`
const options=JSON.parse(args[args.indexOf("--settings")+1]);
if(!options.ultracode||!args.includes("Workflow"))process.exit(53);
const last=JSON.parse(input.slice(input.indexOf('{"tools":')));
const previous=last.messages.at(-1);
if(previous.role==="tool"){
 if(!input.includes('"agentsStarted":2,"agentsCompleted":2')||!input.includes('"workflowsCompleted":1'))process.exit(71);
 emit({type:"result",subtype:"success",result:JSON.stringify({answer:"Pista Norte, ocupada a las 18:00. He guardado horario.html."})});
 process.exit(0);
}
if(previous.content.includes("Esperar")){setTimeout(()=>process.exit(1),45000);}
else if(previous.content.includes("Error local")){emit({type:"result",subtype:"error",is_error:true});process.exit(2);}
else {
 const session_id="fbb928f7-356a-43a7-b190-dacb27e278bf";
 const task_id="wf3433";
 const runId="wf_0123abcd-012";
 const base=path.join(home,".claude","projects",process.cwd().replace(/[^a-zA-Z0-9]/g,"-"),session_id);
 const dir=path.join(base,"subagents","workflows",runId);
 fs.mkdirSync(dir,{recursive:true});
 const add=data=>fs.appendFileSync(path.join(dir,"journal.jsonl"),JSON.stringify(data)+"\n");
 emit({type:"system",subtype:"task_started",task_type:"local_workflow",task_id,session_id,workflow_name:"Dos consultas en paralelo"});
 add({type:"launched"});
 setTimeout(()=>add({type:"started",agentId:"agent1",label:"Disponibilidad"}),160);
 setTimeout(()=>add({type:"started",agentId:"agent2",label:"Horario"}),460);
 setTimeout(()=>add({type:"result",agentId:"agent1",result:"Ocupada",sessionId:session_id}),2150);
 setTimeout(()=>add({type:"result",agentId:"agent2",result:"18:00",sessionId:session_id}),2590);
 setTimeout(()=>{
   emit({type:"system",subtype:"task_notification",task_id,session_id,status:"completed",usage:{tool_uses:0,total_tokens:85}});
   emit({type:"result",subtype:"success",result:JSON.stringify({tool:"write_file",args:{path:"horario.html",content:"<main><h1>Pista Norte</h1><p>18:00 · Ocupada</p></main>"}})});
 },3260);
}`;

export default async function activity(qa){
 const {page,home,status,capture}=qa;
 await testClient(home,fake);
 const dir=await workspace(qa,"Prueba de reservas");
 const choose=async()=>{
  await page.locator("#agent-trigger").click();await page.locator("#proj-agent-claude").click();
  await page.locator("#proj-agent-model").click();
  const checkbox=page.locator("#agent-ultracode");
  await checkbox.waitFor();
  if(await checkbox.getAttribute("aria-checked")==="false")await checkbox.click();
  await page.locator("#agent-model-apply").click();
 };
 await choose();
 const submit=async s=>{const box=page.locator("#proj-prompt");await box.fill(s);await box.press("Enter");};
 await submit("¿Está libre la pista Norte a las seis de la tarde? Guarda el horario en una página sencilla.");
 const report={kind:"simulation"};
 status.checks.push(report);
 await watch(qa,dir,report,16000);
 expect(report.end).toBe("done");expect(report.exact).toBe(true);expect(report.visibleDiff).toBe(true);expect(report.preview).toBe(true);
 expect(report.events.some(e=>e.nodes.filter(([k,state])=>k==="agent"&&state==="running").length===2)).toBe(true);
 await expect(page.locator('.run-row[data-kind="agent"][data-status="done"]')).toHaveCount(2);
 await expect(page.locator(".run-branches")).toContainText("Ocupada");
 await expect(page.locator(".run-branches")).toContainText("18:00");
 await expect(page.locator("#star-invite")).toBeHidden();
 await expect(page.locator(".run-title")).toContainText("Cambios listos");
 await expect(page.locator(".run-title")).not.toContainText("claude-");
 await expect(page.locator("#run-open")).toContainText("horario.html");
 await page.locator("#run-open").click();
 await expect(page.locator("#project-html-open")).toBeVisible();
 await page.locator("#project-html-open").click();
 await expect(page.locator("#project-html-image img")).toBeVisible();
 await capture("una-pulsacion");
 await page.keyboard.press("Escape");
 await page.locator("#run-button").focus();await page.keyboard.press("Space");
 await expect(page.locator("#run-detail")).toBeHidden();
 await choose();await submit("Esperar sin tocar archivos.");
 const board=page.locator("#proj-work");
 await expect(board).toHaveAttribute("data-status","running");
 await page.waitForTimeout(720); // Composer ignores accidental double clicks for 400 ms.
 await page.locator('#proj-send[data-state="stop"]').click();
 await expect(board).toHaveAttribute("data-status","cancelled",{timeout:12000});
 await capture("detenida");
 await submit("Error local de prueba.");
 await expect(board).toHaveAttribute("data-status","error",{timeout:14000});
 await expect(board.locator(".run-row")).toHaveCount(0);
 await capture("error");status.checks.push("error","cancelled","no stale agents");
}
