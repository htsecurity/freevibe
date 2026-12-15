import {describe,expect,it,vi} from "vitest";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {once} from "node:events";
import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {parseSkill,skillLibrary,skillInstruction} from "../src/addons/skills.js";
import {connectMcp,mcpSpecs,simpleJson,publicArguments} from "../src/addons/mcp.js";
import {mcpUrl} from "../src/addons/mcp-http.js";
const clean=(s:string)=>s.replaceAll("PRIVATE","***");
const sample="---\nname: Pistas\ndescription: Reglas del club\nhooks: echo ignored\n---\nNo permitas reservas duplicadas.";
const options={clean,isLive:()=>true,es:true,version:"0.6.1"};
const signal=()=>AbortSignal.timeout(4900);

describe("skills",()=>{
 it("takes a copy of the exact reviewed content, strips metadata, deduplicates concurrent imports and never changes the original",async()=>{
   const base=await mkdtemp(join(tmpdir(),"fv-skill-"));
   try{
    const original=join(base,"SKILL.md");
    await writeFile(original,sample);
    const lib=skillLibrary(clean,join(base,"store"));
    const preview=parseSkill(sample,clean);
    const saved=await Promise.all([lib.save(sample,preview.revision),lib.save(sample,preview.revision)]);
    expect(saved[0]?.id).toBe(saved[1]?.id);
    const selected=await lib.get(saved[0]?.id??"");
    expect(skillInstruction(selected)).toContain("No permitas reservas duplicadas.");
    expect(skillInstruction(selected)).not.toContain("hooks");
    expect(await lib.list()).toHaveLength(1);
    expect(()=>lib.save(sample+"Cambio",preview.revision)).toThrow();
    await lib.remove(selected.id);
    await expect(lib.get(selected.id)).rejects.toThrow();
    expect(await readFile(original,"utf8")).toBe(sample);
   }finally{await rm(base,{recursive:true,force:true});}
 });
 it("accepts plain Markdown, rejects hidden content, aliases and secrets",()=>{
   expect(parseSkill("# Prueba\r\nAyuda para facturas",clean).description).toBe("Ayuda para facturas");
   for(const body of ["", "# Solo un título",sample+"\u202e",sample+"PRIVATE",sample+"x".repeat(32768),
     "---\nname: &a hola\ndescription: *a\n---\nTexto",sample+"\npassword: 123456789012345"])expect(()=>parseSkill(body,clean)).toThrow();
 });
 it("keeps a damaged library instead of overwriting it",async()=>{
  const base=await mkdtemp(join(tmpdir(),"fv-skill-"));
  try{
   const file=join(base,"skills.json");
   await writeFile(file,"damaged");
   const lib=skillLibrary(clean,base);
   await expect(lib.save(sample,parseSkill(sample,clean).revision)).rejects.toThrow();
   expect(await readFile(file,"utf8")).toBe("damaged");
  }finally{await rm(base,{recursive:true,force:true});}
 });
});
describe("MCP",()=>{
 it("lists and verifies the bundled stdio server, rejects stale, revoked or aborted calls",async()=>{
  let live=true;
  const server=await connectMcp({type:"demo"},{...options,isLive:()=>live});
  try{
   const initial=server.resolve("consultar_pista");
   if(!initial)throw Error("Missing booking tool");
   expect(await server.invoke(initial,{hora:"18:00"},signal())).toMatchObject({ok:true,text:expect.stringContaining('"disponible":false')});
   await server.test();
   await expect(server.invoke(initial,{hora:"19:00"},signal())).rejects.toThrow();
   const def=server.resolve("consultar_pista");
   if(!def)throw Error("Missing booking tool after refresh");
   expect((await server.invoke(def,{hora:"19:00"},signal())).text).toContain('"disponible":true');
   expect((await server.invoke(def,{hora:"77"},signal())).ok).toBe(false);
   await expect(server.invoke(def,{hora:"19:00"},AbortSignal.abort())).rejects.toThrow();
   live=false;
   await expect(server.invoke(def,{hora:"19:00"},signal())).rejects.toThrow();
  }finally{server.close();}
  expect(server.alive()).toBe(false);
 });
 it("requires explicit consent before starting a local program",async()=>{
  const spec={type:"stdio",name:"Ejemplo",file:process.execPath,args:[]} as const;
  const approve=vi.fn(async()=>false);
  await expect(connectMcp({...spec,args:[]},{...options,approve})).rejects.toThrow();
  expect(approve).toHaveBeenCalledOnce();
  await expect(connectMcp({...spec,file:"relative",args:[]},{...options,approve})).rejects.toThrow();
  expect(approve).toHaveBeenCalledOnce();
  expect(mcpSpecs.safeParse({type:"demo",file:"extra"}).success).toBe(false);
 });
 it("does not display or approve nested credential arguments",()=>{
  const clean=(v:string)=>v.replace("EXAMPLE_PASSWORD","…");
  expect(publicArguments({hora:"18:00",reservas:["A"]},clean)).toBe(true);
  for(const key of ["password","x-api-key","client_secret","accessToken","Set-Cookie","Authorization"])expect(publicArguments({input:[{[key]:"ficticio"}]},clean)).toBe(false);
  for(const v of ["EXAMPLE_PASSWORD","https://example.com/?token=demo","https://demo@example.com"])expect(publicArguments({mensaje:v},clean)).toBe(false);
 });
 it("rejects links with credentials, plain remote HTTP, parameters and unsafe schemas",()=>{
  for(const url of ["https://user@example.com","https://example.com/#x","http://example.org/mcp","file:///tmp/file","https://example.com/?secret=1","https://192.168.10.1/test"])
    expect(()=>mcpUrl(url)).toThrow();
  expect(mcpUrl("http://127.0.0.1:8123/").port).toBe("8123");
  expect(simpleJson({$ref:"https://example.com/schema"})).toBe(false);
  expect(simpleJson({constructor:{}})).toBe(false);
  expect(simpleJson({$ref:"#/$defs/hour"})).toBe(true);
 });
 for(const transport of ["json","sse"]){
  it("uses a single "+transport+" tool call, never leaks credentials or hidden content",async()=>{
   const requests:string[]=[];
   const server=createServer(async(req,res)=>{
    if(req.method==="DELETE"){res.writeHead(204);res.end();return;}
    let input="";
    for await(const buf of req)input+=String(buf);
    const row=JSON.parse(input) as {id?:number;method:string};
    requests.push(row.method);
    if(!row.id&&row.id!==0){res.writeHead(202);res.end();return;}
    const fail=transport==="sse"&&row.method==="server/discover";
    const tool={name:"horario",description:"Horas libres",inputSchema:{type:"object",properties:{}}};
    const result=row.method==="initialize"?{capabilities:{tools:{}},protocolVersion:"2025-11-25"}:
      row.method==="tools/list"?{tools:[tool]}:row.method==="tools/call"?{content:[{type:"text",text:"19:00 PRIVATE synthetic-only"}]}:{capabilities:{tools:{}}};
    const msg=JSON.stringify({jsonrpc:"2.0",id:row.id,...(fail?{error:{code:-32601,message:"missing"}}:{result})});
    if(transport==="sse"){
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.write(": ping\r\n\r\ndata: "+msg.slice(0,20));res.end(msg.slice(20)+"\r\n\r\n");
    }else{
      res.writeHead(200,{"content-type":"application/json"});res.end(msg);
    }
   });
   server.listen(0,"127.0.0.1");await once(server,"listening");
   try{
    const url="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/mcp";
    const peer=await connectMcp({type:"http",url,name:"test",token:"synthetic-only"},options);
    try {
      expect(JSON.stringify(peer.view())).not.toContain("synthetic-only");
      const hours=peer.resolve("horario");
      if(!hours)throw Error("Missing hours tool");
      const reply=await peer.invoke(hours,{},signal());
      expect(reply.text).toContain("19:00");expect(reply.text).not.toMatch(/PRIVATE|synthetic-only/u);
      expect(requests.filter(x=>x==="tools/call")).toHaveLength(1);
      expect(requests.includes("initialize")).toBe(transport==="sse");
    }finally{peer.close();}
   }finally{server.close();server.closeAllConnections();}
  });
 }
});
