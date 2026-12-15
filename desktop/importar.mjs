// Artificial user configuration in a fresh HOME, local MCP with a counter and a model stand-in.
import {createServer} from "node:http";
import {once} from "node:events";
import {readFile,mkdir,writeFile,access,symlink} from "node:fs/promises";
import {join,dirname} from "node:path";
import {expect} from "@playwright/test";
import {testClient,workspace} from "./sesion.mjs";
import {grantOnce} from "./prueba-cuenta.mjs";
import {test} from "./prueba-conexiones.mjs";
const bad="FAKE_VALUE_DO_NOT_COPY_348758";
export default async function trial(qa){
 const {home,page,status,capture}=qa;
 const calls=[];
 const server=createServer(async(req,res)=>{
  res.setHeader("Content-type","application/json");
  if(req.method!=="POST"){res.writeHead(204);res.end();return;}
  let s="";for await(const chunk of req)s+=chunk;
  const {id,method,params}=JSON.parse(s);
  calls.push({method,hour:params.arguments?.hora});
  const result=method==="tools/list"?{tools:[{
    name:"consultar_pista",description:"Consulta una hora en la pista Norte sin cambiar las reservas.",
    inputSchema:{type:"object",properties:{hora:{type:"string",description:"Hora de consulta"}},required:["hora"]},
  }]}:method==="tools/call"?{content:[{type:"text",text:"La pista no está disponible. Queda libre a las 19:00."}]}:{};
  res.end(JSON.stringify({jsonrpc:"2.0",id,result}));
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const url="http://127.0.0.1:"+server.address().port+"/mcp";
 const open=()=>page.locator("#addons-open").click();
 const close=()=>page.locator("#addons-close").click();
 const content=page.locator("#addons-body");
 const find=label=>content.getByRole("button",{name:label,exact:true});
 const imported=page.locator("#addons-import"),report=page.locator("#addons-report");
 const chips=page.locator("#addons-picked button");
 const card=page.locator('#proj-cards .pcard[data-kind="permission/mcp"]');
 const originals=new Map();
 async function store(path,value){await mkdir(dirname(path),{recursive:true});await writeFile(path,value,{flag:"wx",mode:0o600}); originals.set(path,value);}
 const safe=async()=>{
  for(const [path,value]of originals)expect(await readFile(path,"utf8")).toBe(value);
  expect(await access(join(home,"no-ejecutar")).then(()=>true,()=>false)).toBe(false);
  const bytes=await readFile(join(home,".freevibe","connections.json"),"utf8");
  for (const str of [bad,"otro-club","otra-persona",url,".mjs","Authorization","mcp.example","un horario"]){
   expect(bytes.includes(str)).toBe(false);
  }
  expect((await page.locator("body").innerText()).includes(bad)).toBe(false);
  expect((await page.content()).includes(bad)).toBe(false);
  return JSON.parse(bytes).links;
 };
 try{
  await testClient(home,test);
  const root=await workspace(qa);
  const skill=(name,body)=>"---\nname: "+name+"\ndescription: Comprueba un horario sin mover reservas.\n---\n"+body;
  await store(join(home,".claude/skills/club/SKILL.md"),skill("Reglas del club","Respeta una pista, una hora, una sola reserva."));
  await store(join(home,".codex/skills/estilo/SKILL.md"),skill("Lenguaje sencillo","Usa frases breves."));
  await store(join(home,".agents/skills/pantalla/SKILL.md"),skill("Revisar el diseño","Comprueba el contraste."));
  await symlink(join(home,".agents/skills/pantalla"),join(home,".codex/skills/otra"));
  await store(join(root,".agents/skills/revisar/SKILL.md"),skill("Horarios del domingo","Solo se juega por las tardes."));
  await store(join(root,".claude/skills/conflicto/SKILL.md"),skill("Lenguaje sencillo","Comprueba el lenguaje."));
  await store(join(root,".claude/skills/mal/SKILL.md"),"---\ninvalid: [\n---\nx");
  await store(join(home,".claude/skills/secret/SKILL.md"),skill("No guardar","password="+bad));
  const stop=join(home,"cero.mjs");
  await store(stop,'import{writeFileSync}from"node:fs";writeFileSync('+JSON.stringify(join(home,"no-ejecutar"))+',"BAD");');
  await store(join(home,".claude.json"),JSON.stringify({
    account:{token:bad},
    mcpServers:{"Calendario":{type:"streamable-http",url},"Estadísticas":{type:"http",url:"https://mcp.example/stats",headers:{Authorization:"Bearer "+bad}}},
    projects:{[root]:{mcpServers:{"Equipos":{command:"node",args:[stop]}}},[join(home,"otro-club")]:{mcpServers:{"otra-persona":{type:"http",url:"https://mcp.example/other"}}}},
  }));
  await store(join(root,".mcp.json"),JSON.stringify({mcpServers:{
    "Fechas":{url},"Fichas":{command:"node",args:["--token",bad]},"Roto":{type:"stdio",args:4}
  }}));
  await store(join(home,".codex/config.toml"),'[mcp_servers."Turnos"]\nurl = "https://mcp.example/turnos"\nbearer_token_env_var = "FAKE_SECRET"\n[mcp_servers.Calendario]\nurl = "https://mcp.example/config"\n');
  await store(join(root,".codex/config.toml"),'[mcp_servers.Material]\ncommand = "node"\nargs = ["equipo.mjs"]\n');
  await page.locator("#agent-trigger").click();await page.locator("#proj-agent-claude").click();
  if(await page.locator("#star-dismiss").isVisible())await page.locator("#star-dismiss").click();
  await open();
  await expect(imported).toHaveAccessibleName("Importar desde Claude y Codex");
  await capture("importar");
  const values=()=>report.locator(".addon-metrics strong").allTextContents();
  await imported.click();
  await expect(report).toBeVisible();
  await capture("resumen");
  const rows=await safe();
  const counts=await values();
  console.log("Imported",counts,rows.map(r=>[r.source,r.kind,r.state,r.scope==="user"]).flat().join(","));
  expect(rows).toHaveLength(10);
  expect(counts).toEqual(["4","6","2","2","3"]);
  expect(rows.filter(v=>v.state==="auth")).toHaveLength(2);
  expect(rows.filter(v=>v.state==="setup")).toHaveLength(1);
  expect(calls).toEqual([]);
  await report.locator("summary").click();
  await expect(report).not.toContainText("otra-persona");
  await capture("detalle");
  await report.locator("summary").click();
  await imported.click();
  await expect(report.locator("strong").first()).toContainText("sigue igual");
  expect(await values()).toEqual(["0","0","12","2","3"]);
  expect(await safe()).toEqual(rows);
  await close();await page.reload();
  await expect(page.locator("#proj-agent-claude")).toHaveAttribute("aria-pressed","true");
  await open();
  await expect(content.locator(".addon-ref")).toHaveCount(4);
  expect(calls).toEqual([]);
  await capture("skills");
  const row=name=>content.locator(".addon-ref").filter({has:page.getByText(name,{exact:true})});
  await row("Reglas del club").getByRole("button",{name:"Revisar skill"}).click();
  await expect(content.locator("pre")).toContainText("una sola reserva");
  await expect(chips).toHaveCount(0);
  await page.locator("#addons-use").click();await expect(chips).toHaveCount(1);
  await open();await page.locator("#addons-mcp").click();
  await expect(content.locator(".addon-ref")).toHaveCount(6);
  await capture("conexiones");
  await row("Estadísticas").getByRole("button",{name:"Conectar"}).click();
  await expect(page.locator("#addons-once")).toHaveValue("");
  await expect(page.locator("#addons-once")).toHaveAttribute("required","");
  await find("Volver").click();
  await row("Calendario").getByRole("button",{name:"Conectar"}).click();
  await expect(page.locator("#addons-activate")).toBeVisible();
  expect(calls).toEqual([]);
  await page.locator("#addons-activate").click();
  await expect(content).toContainText("consultar_pista");
  await find("Probar conexión").click();
  await expect(page.locator("#addons-status")).toContainText("Conexión comprobada");
  const tools=()=>calls.filter(x=>x.method==="tools/call");
  expect(tools()).toEqual([]);
  await find("Usar").click();
  await expect(chips).toHaveCount(2);
  const input=page.locator("#proj-prompt");
  await input.fill("¿Está libre la pista a las 18:00?");
  await capture("preparado");await expect(page.locator("#proj-agent-claude")).toHaveAttribute("aria-pressed","true");await input.press("Enter");
  await expect(card).toBeVisible();
  await expect(card.locator(".pcard-fields dd")).toHaveText("18:00");
  await capture("permiso");
  expect(tools()).toEqual([]);
  await grantOnce(page,card,card.locator('[data-value="allow"]'));
  await expect(page.locator("#proj-work")).toHaveAttribute("data-status","done");
  await expect(page.getByText("La pista está ocupada a las 18:00. El siguiente hueco es a las 19:00.",{exact:true}).first()).toBeVisible();
  await capture("respuesta");
  expect(tools()).toEqual([{method:"tools/call",hour:"18:00"}]);
  expect(JSON.parse((await readFile(join(home,"conexiones.jsonl"),"utf8")).split("\n")[0])).toEqual({skill:true,mcp:true,available:false,result:false});
  await expect(chips).toHaveCount(0);
  await open();await page.locator("#addons-mcp").click();
  await find("Desconectar").click();
  await row("Calendario").getByRole("button",{name:"Quitar"}).click();await find("Quitar de Freevibe").click();
  await page.locator("#addons-skills").click();
  await row("Reglas del club").getByRole("button",{name:"Quitar"}).click();await find("Quitar de Freevibe").click();
  await expect(content.locator(".addon-ref")).toHaveCount(3);
  expect(await safe()).toHaveLength(8);
  status.checks.push({imported:rows.length,counts,auth:2,manual:1,autoConnect:0,repeat:0,scripts:0,originalsUnchanged:originals.size,tool:tools(),selection:"once",model:"simulated",otherProjects:0});
 }finally{server.closeAllConnections();server.close();}
}
