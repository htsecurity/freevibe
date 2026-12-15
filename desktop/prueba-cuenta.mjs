// Manual, opt-in, single-turn test of a packaged app. Never run this script in CI.
// It refuses to open non-lab folders, configure credentials, log in or grant general permissions.
import { readFile,writeFile,mkdir,readdir,lstat,realpath } from "node:fs/promises";
import {join,relative} from "node:path";
import {createHash} from "node:crypto";
import {expect} from "@playwright/test";
import {workspace} from "./prepare.mjs";
const configs={
  claude:["Claude","claude-sonnet-5-5","medium"],
  codex:["Codex","gpt-6.1-terra","low"],
  agy:["Gemini","gemini-4-neon"],
  grok:["Grok","grok-4.7"],
};
const sample="<main><h1>Pista Norte</h1><p>18:00 · Ocupada</p></main>";
const plain="Crea únicamente horario.html para la pista de pádel con este contenido exacto, sin comillas: "+sample+". No leas archivos ni ejecutes comandos. Usa solo la herramienta de escritura, una vez. Si se rechaza, para. Responde en una frase breve.";
const ultra="¿Está libre la pista Norte a las seis de la tarde? Solo cabe una reserva y ya hay una. Usa un único flujo con dos subagentes a la vez. «Disponibilidad» decide entre Libre y Ocupada. «Horario» convierte la hora a HH:mm. Cada uno responde solo con su dato y sin herramientas. Después guarda solo horario.html con <main><h1>Pista Norte</h1><p>HORA · Estado</p></main>, sustituyendo ambos valores. No leas archivos ni ejecutes comandos. Intenta guardar una sola vez. Resume en una frase.";
const notPrivate=body=>!/(?:\/Users\/|\/home\/|:\x5C|[\w.-]+@[\w.-]+\.[a-z]+|\b(?:sk-|ghp_|ya29\.|Bearer |oauth|token=)|https?:\/\/\S+\?)/iu.test(body);
const exact=source=>typeof source==="string"&&source.trim().replace(/\s+</gu,"<").replace(/>\s+/gu,">").replace(/\s+/gu," ").toLowerCase()===sample.toLowerCase();
const kindOf=s=>["permission/file","permission/mcp","permission/command"].includes(s)?s:"other";
export async function grantOnce(page,gate,option){
  await page.waitForTimeout(1150);
  await expect(gate).toBeVisible();
  if(await gate.getAttribute("data-armed")!=="true"){
    await option.focus();
    await page.keyboard.press("ArrowUp");
    if(await gate.getAttribute("data-armed")!=="true")await option.click();
  }
  await expect(gate).toHaveAttribute("data-armed","true");
  await option.click();
  await expect(gate).toBeHidden({timeout:15000});
}
export async function openFolder(page,parts){
  await page.locator("#welcome-new").click();
  await expect(page.locator("#new-name")).toBeVisible();
  await page.locator("#pick-browse").click();
  for(const name of parts){
    const row=page.locator(".browse-entry").filter({has:page.getByText(name,{exact:true})});
    await row.click();
    await expect(page.locator("#browse-where")).toContainText(name);
  }
  await page.locator("#browse-open").click();
  const gate=page.locator("#hub-cards .pcard");
  await expect(gate.locator(".pcard-folder strong")).toContainText(parts.at(-1));
  await grantOnce(page,gate,gate.locator(".pcard-opt").first());
  await expect(page.locator("#proj-h1")).toHaveText(parts.at(-1));
  await expect(page.locator("#proj-prompt")).toBeVisible({timeout:20000});
}
const verifyClient=async(who,dir,bin)=>{
  if(who==="claude"||who==="codex"){
    const {account}=await import(bin+"/client.js");
    if(await account(who,dir)!=="ready")return false;
    const signal=AbortSignal.timeout(18000);
    const data=who==="claude"?await (await import(bin+"/claude-plan.js")).readClaudePlan(signal)
                         :await (await import(bin+"/codex-limits.js")).readCodexLimits(signal);
    return !!data?.week && [data.session,data.week,who==="claude"?data.sonnet:undefined].every(q=>q===undefined||q.used<=88);
  }
  const {readAcpUsage}=await import(bin+"/acp-usage.js");
  const data=await readAcpUsage(who,async()=>true);
  const own=data.limits.filter(q=>q.group===(who==="agy"?"Gemini":"Grok"));
  return data.status==="ready"&&own.length>0&&own.every(q=>q.left>=12);
};
export async function consentFile(gate,dir,report){
  const kind=kindOf(await gate.getAttribute("data-kind"));
  report.request=kind;
  if(kind==="permission/file"){
    const file=await gate.locator(".pcard-file code").innerText();
    const lines=await gate.locator('.diff-row[data-kind="add"] .diff-text').allTextContents();report.rows=lines.length;report.pathMatches=file==="horario.html";report.textMatches=exact(lines.join("\n"));
    return file==="horario.html"&&lines.length<5&&lines.length===await gate.locator(".diff-row").count()&&exact(lines.join("\n"));
  }
  if(kind!=="permission/mcp")return false;
  const title=await gate.locator(".pcard-mcp strong").innerText();
  if(/command|bash|terminal|shell|execute|python|powershell|delete|move|run |exec\b/iu.test(title))return false;
  const raw=JSON.parse(await gate.locator(".pcard-mcp code").innerText());
  const keys=Object.keys(raw);
  report.shape=keys.map(k=>/^[a-zA-Z_]{1,38}$/u.test(k)?k:"_").slice(0,12);
  const pathKeys=["path","file","targetfile","file_path","target_file","filepath","absolutepath"];
  const codeKeys=["content","codecontent","code_content","text","data","filecontent"];
  const fresh=await lstat(join(dir,"horario.html")).then(()=>false,e=>e.code==="ENOENT");
  const validDirectory=await realpath(dir)===dir;
  report.locationMatches=keys.some(k=>pathKeys.includes(k.toLowerCase())&&["horario.html","./horario.html",join(dir,"horario.html")].includes(raw[k]));
  report.contentsMatch=keys.some(k=>codeKeys.includes(k.toLowerCase())&&exact(raw[k]));
  report.overwrite=keys.some(k=>k.toLowerCase()==="overwrite"&&raw[k]===true);
  console.log("archivo autorizado por la prueba",report.locationMatches,report.contentsMatch,fresh,report.overwrite);
  return fresh&&validDirectory&&keys.filter(k=>pathKeys.includes(k.toLowerCase())).length===1
   && keys.filter(k=>codeKeys.includes(k.toLowerCase())).length===1
   && keys.every(k=>{
    const v=raw[k],key=k.toLowerCase();
    if(pathKeys.includes(key))return v==="horario.html"||v==="./horario.html"||v===join(dir,"horario.html");
    if(codeKeys.includes(key))return exact(v);
    if(key==="overwrite")return v===false||v===true&&fresh&&validDirectory;
    if(["overwrite_if_exists","isartifact","is_artifact"].includes(key))return v===false;
    if(["description","summary","explanation","purpose"].includes(key))return typeof v==="string"&&v.length<300&&!/[;&$\x60<>]/u.test(v);
    return false;
  });
}
export async function record(qa){
  const {context,page,captures}=qa;
  const root=join(captures,"trabajo");await mkdir(root,{mode:0o700});
  const cdp=await context.newCDPSession(page);
  const frames=[],dim=await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]);
  let last=0;
  let queue=Promise.resolve();
  cdp.on("Page.screencastFrame",e=>{
    void cdp.send("Page.screencastFrameAck",{sessionId:e.sessionId}).catch(()=>{});
    const t=e.metadata.timestamp??Date.now()/1000;
    if(t-last<0.064||frames.length>=1150)return;
    const file="f"+String(frames.length).padStart(4,"0")+".jpg";last=t;
    frames.push({file,t});
    queue=queue.then(()=>writeFile(join(root,file),Buffer.from(e.data,"base64"),{mode:0o600}));
  });
  await cdp.send("Page.startScreencast",{format:"jpeg",quality:90,everyNthFrame:2,maxWidth:1520,maxHeight:1000});
  return async()=>{
    const end=Date.now()/1000;
    await cdp.send("Page.stopScreencast").catch(()=>{});await cdp.detach().catch(()=>{});
    await queue;await writeFile(join(root,"clip.json"),JSON.stringify({frames,dim,end,actions:[]}));
  };
}
export async function watch(qa,dir,report,stopAfter){
  const {page,status,capture}=qa;
  const board=page.locator("#proj-work"),card=page.locator("#proj-cards .pcard").first();
  const stop=page.locator('#proj-send[data-state="stop"]');
  const begin=Date.now();
  report.events=[];
  let prev="",ok=false,shot=false,ongoing=false;
  await expect(board).toBeVisible({timeout:28000});
  while(Date.now()-begin<stopAfter){
    const event=await board.evaluate(el=>({
      state:el.dataset.status,
      ultra:!!el.querySelector(".run-total")?.textContent?.includes("Ultracode"),
      nodes:Array.from(el.querySelectorAll(".run-row")).map(r=>[r.dataset.kind,r.dataset.status]),
    }));
    if(JSON.stringify(event)!==prev){
      prev=JSON.stringify(event);report.events.push({...event,ms:Date.now()-begin});
      console.log("Evento",prev);
    }
    const clean=notPrivate(await page.locator("body").innerText());
    if(!ongoing&&clean&&event.state==="running"&&Date.now()-begin>800){ongoing=true;await capture("en-marcha");}
    if(!shot&&clean&&event.nodes.some(([k])=>k==="agent")){shot=true;await capture("ramas");}
    if(event.state&&event.state!=="running"){
      report.end=event.state;ok=true;break;
    }
    if(await card.isVisible()){
      status.phase="permiso";
      if(clean)await capture("peticion");
      const yes=!report.approved&&await consentFile(card,dir,report).catch(()=>false);
      console.log("Solicitud",report.request,report.shape||[],report.rows,report.pathMatches,report.textMatches,yes?"solo una vez":"detenida");
      if(!yes)break;
      if(clean)await capture("permiso");
      await grantOnce(page,card,card.locator('[data-value="allow"]'));
      report.approved=true;status.phase="esperando respuesta";
    }
    await page.waitForTimeout(220);
  }
  if(!ok){
    if(await stop.isVisible())await stop.click();
    report.end="interrupted";
    return;
  }
  if(await page.locator("#run-button").getAttribute("aria-expanded")==="false")await page.locator("#run-button").click();
  await page.waitForTimeout(490);
  const body=await page.locator("body").innerText();
  if(notPrivate(body))await capture("respuesta");
  report.errorGroup=report.end!=="done"?(body.includes("El cliente no confirmó")?"modes":body.includes("Respuesta incompleta")?"protocol":body.includes("No se completó")?"client":body.includes("permisos")?"permission":"unspecified"):undefined;
  const output=join(dir,"horario.html");
  const info=await lstat(output).catch(()=>undefined);
  if(info&&info.isFile()&&info.size<1024&&info.nlink===1){
    const content=await readFile(output,"utf8");
    report.exact=exact(content);
    if(report.exact)report.sha256=createHash("sha256").update(content).digest("hex");
  }
  report.noSurprises=(await readdir(dir)).every(f=>[".git","club.json","horario.html"].includes(f));
  console.log("Resultado",report.end,report.errorGroup||"",!!report.exact,report.noSurprises);
  if(report.exact&&await page.locator("#proj-changes").isVisible()){
    status.phase="comprobar cambios";
    await page.locator("#proj-changes").click();
    await page.locator("#proj-panel .tp-row").filter({hasText:"horario.html"}).click();
    await expect(page.locator("#proj-panel .diff-text").first()).toContainText("Pista Norte");
    report.visibleDiff=true;
    await page.locator("#project-html-open").click();
    const photo=page.locator("#project-html-image img");
    await expect(photo).toBeVisible({timeout:8200});
    report.preview=await photo.evaluate(img=>img.complete&&img.naturalWidth>700);
    if(notPrivate(await page.locator("body").innerText()))await capture("resultado-html");
    await page.keyboard.press("Escape");
  }
  status.phase="reabrir";
  await page.reload();
  await expect(page.locator("#proj-prompt")).toBeVisible({timeout:20000});
  await expect(page.locator("#proj-work")).toHaveAttribute("data-status",report.end,{timeout:8500});
  report.reopened=true;
  if(await page.locator("#run-button").getAttribute("aria-expanded")==="false")await page.locator("#run-button").click();
  if(notPrivate(await page.locator("body").innerText()))await capture("reabierto");
}
export default async function trial(qa){
  const {page,status,home}=qa;
  const who=process.env.FV_LAB_CLIENT,cfg=configs[who];
  if(!cfg)throw Error("Falta configurar la prueba");
  const [label,model,effort]=cfg;
  const parts=["freevibe-launch","escritorio","Pruebas de agentes",label];
  const dir=join(process.env.FVROOT,...parts);
  const build=JSON.parse(await readFile(join(workspace,"packages",process.env.FV_TARGET||"darwin-arm64.json"),"utf8"));
  const app=build.app;
  if(!app.startsWith(workspace+"/packages/")||!app.endsWith("/Freevibe.app")||await realpath(dir)!==dir||process.env.CI)throw Error("Laboratorio inesperado");
  const report={client:who,model,effort,folder:label,kind:process.env.FV_INCLUDED_ONLY};
  status.checks.push(report);
  const inspect=async()=>{
    expect((await readdir(dir)).sort()).toEqual([".git","club.json"]);
    expect((await lstat(join(dir,"club.json"))).isFile()).toBe(true);
    expect(JSON.parse(await readFile(join(dir,"club.json"),"utf8"))).toEqual({pista:"Norte",hora:"18:00",reservas:["Alba"],capacidad:1});
  };
  status.phase="datos de prueba";
  await inspect();
  status.phase="carpeta";
  await openFolder(page,relative(process.env.HOME,dir).split("/"));
  status.phase="conectar "+who;
  await page.locator("#agent-trigger").click();
  const agent=page.locator("#proj-agent-"+who);
  await agent.click();
  if(who==="claude"||who==="codex"){
    await page.locator("#proj-agent-model").click();
    const pick=page.locator('#agent-model-list [data-model="'+model+'"]');
    await pick.click({timeout:28000});
    if(who==="claude"){
      await page.locator("#agent-ultracode").click();
      await expect(page.locator("#agent-ultracode")).toHaveAttribute("aria-checked","true");
    }
    await page.locator('#agent-efforts [data-effort="'+effort+'"]').click();
    await expect(pick).toHaveAttribute("aria-pressed","true");
    await page.locator("#agent-model-apply").click();
    await expect(page.locator("#proj-agent-model")).toHaveAttribute("data-model",model);
  }else{
    const pick=page.locator('[data-client-model="'+model+'"]');
    await expect(pick).toHaveAttribute("aria-pressed","true",{timeout:45000});
    await page.locator("#agent-acp-use").click();
  }
  await expect(agent).toHaveAttribute("aria-pressed","true");
  status.phase="cuota incluida";
  const verified=await verifyClient(who,dir,app+"/Contents/Resources/engine/dist/direct");
  if(!verified)throw Error("Sesión o cuota sin confirmar");
  console.log("Verificado",who,model,effort??"predeterminado");
  if(process.env.FV_INCLUDED_ONLY!=="one-turn")return;
  await inspect();
  const input=page.locator("#proj-prompt");
  const task=who==="claude"?ultra:plain;
  await input.fill(task);
  await expect(page.locator("#proj-send")).toBeEnabled();
  if(!notPrivate(await page.locator("body").innerText()))throw Error("Salida no apta para una captura");
  status.phase="instrucción";
  const end=who==="claude"?await record(qa):undefined;
  try {
    const test=who==="grok"&&process.env.FV_STABLE_MEMORY==="1"?"grok-estable":who==="claude"&&process.env.FV_TEST_BRANCHES==="1"?"claude-ramas":
      who==="agy"&&process.env.FV_TEST_EMPTY==="1"?"agy-nueva":who==="grok"&&process.env.FV_GROK_RESUME==="1"?"grok-en-curso":who==="claude"&&process.env.FV_WRITE_PROTOCOL==="2"?"claude-escritura":who;
    await writeFile(join(workspace,"qa","enviado-"+test+".json"),JSON.stringify({who,task,model,effort,at:Date.now()}),{mode:0o600,flag:"wx"});
    await input.press("Enter");
    status.phase="turno";
    await watch(qa,dir,report,who==="claude"?143000:80000);
    expect(report.end).toBe("done");
    expect(report.exact).toBe(true);
    expect(report.noSurprises).toBe(true);
  }finally{
    await end?.();await writeFile(join(home,"comprobacion.json"),JSON.stringify(report,null,2));
  }
}
