import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {join,dirname} from "node:path";
import {mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile,link} from "node:fs/promises";
import {tmpdir} from "node:os";
import {collectAddons} from "../src/addons/import-catalog.js";
import {parse as parseToml} from "smol-toml";
import {importedAddons} from "../src/addons/imports.js";
import {skillLibrary,parseSkill} from "../src/addons/skills.js";
const clean=(s:string)=>s;
const alive=()=>true;
const skill=(name:string,text:string)=>"# "+name+"\n"+text;
const server=(url:string)=>JSON.stringify({mcpServers:{calendar:{type:"streamable-http",url}}});
const secret="DO_NOT_STORE_FAKE_VALUE_3534";
let home:string,store:string,project:{pid:string;root:string};
async function put(relative:string,content:string):Promise<string>{
 const path=join(home,relative);
 await mkdir(dirname(path),{recursive:true});await writeFile(path,content);return path;
}
const personal=()=>importedAddons(clean,{home,parseToml,env:{}},store);
const shared=()=>importedAddons(clean,{home,project,parseToml,env:{}},store);
beforeEach(async()=>{
 home=await realpath(await mkdtemp(join(tmpdir(),"freevibe importación ")));
 store=join(home,"fv");project={pid:"1".repeat(16),root:join(home,"demo")};
});
afterEach(async()=>rm(home,{recursive:true,force:true}));
describe("references from installed clients",()=>{
 it("discovers Codex home, shared skills and Claude home without reading shell exports",async()=>{
  const codex=join(home,"account C"),claude=join(home,"account A");
  const env={CODEX_HOME:codex,CLAUDE_CONFIG_DIR:claude,DEMO_TOKEN:secret};
  await put("account C/config.toml",'[mcp_servers."club-list"]\nurl = "https://example.org/club"\nbearer_token_env_var = "DEMO_TOKEN"\n');
  await put("account C/skills/rules/SKILL.md",skill("Comprobar","Solo los fines de semana."));
  await put(".agents/skills/design/SKILL.md",skill("Diseño","Comprueba el contraste."));
  await put("account A/skills/club/SKILL.md",skill("Reglas","No repitas la reserva."));
  await put("account A/.claude.json",server("https://example.org/mcp"));
  await put(".claude.json",server("https://example.org/wrong"));
  await put(".codex/config.toml",'[mcp_servers.other]\nurl = "https://example.org/other"');
  const lib=importedAddons(clean,{home,parseToml,env},store);
  const x=await lib.scan([],alive);
  expect(x).toMatchObject({skills:3,servers:2,auth:1,skipped:0});
  const gated=(await lib.list()).find(l=>l.state==="auth");
  if(!gated)throw Error("Missing auth-gated connection");
  expect(gated.name).toBe("club-list");
  await expect(lib.connection(gated.id)).rejects.toThrow();
  expect(await lib.connection(gated.id,"user-set")).toEqual({name:"club-list",url:"https://example.org/club",type:"http",token:"user-set"});
  const disk=await readFile(join(store,"connections.json"),"utf8");
  for(const key of [secret,"DEMO_TOKEN","user-set","example.org",home,"contraste"])expect(disk).not.toContain(key);
 });
 it("isolates trusted projects, omits unrelated Claude local scopes and disallows stale source references",async()=>{
  const paths=join(home,"demo"),other=join(home,"private");
  const own=await put("demo/.claude/skills/timetable/SKILL.md",skill("Tabla","Comprueba 18:00"));
  await put(".claude.json",JSON.stringify({projects:{[paths]:{mcpServers:{roster:{command:"node",args:["demo.mjs"]}}},[other]:{mcpServers:{private:{url:"https://example.org/other"}}}}}));
  const mcp=await put("demo/.mcp.json",server("https://example.org/mcp"));
  await put("demo/.codex/config.toml",'[mcp_servers.disabled]\nenabled=false\ncommand="node"');
  expect(await personal().scan([],alive)).toMatchObject({servers:0,skills:0});
  const lib=shared();
  expect(await lib.scan([],alive)).toMatchObject({servers:2,skills:1,skipped:1});
  const list=await lib.list();
  expect(list.every(i=>i.scope===project.pid)).toBe(true);
  expect((await personal().list())).toEqual([]);
  const skillRef=list.find(s=>s.kind==="skill");
  const http=list.find(s=>s.kind==="http");
  const stdio=list.find(s=>s.kind==="stdio");
  if(!skillRef||!http||!stdio)throw Error("Missing an imported skill or MCP server");
  expect(await lib.connection(stdio.id)).toMatchObject({type:"stdio",file:process.execPath,args:["demo.mjs"]});
  await expect(personal().connection(http.id)).rejects.toThrow();
  await expect(personal().skill(skillRef.id)).rejects.toThrow();
  expect((await lib.skill(skillRef.id)).body).toContain("18:00");
  await writeFile(own,skill("Tabla","Tarde"));
  await writeFile(mcp,server("https://example.org/changed"));
  await expect(lib.skill(skillRef.id)).rejects.toThrow();
  await expect(lib.connection(http.id)).rejects.toThrow();
  expect(await lib.scan([],alive)).toMatchObject({servers:0,skills:0,conflicts:2});
  await lib.remove(skillRef.id);
  expect(await readFile(own,"utf8")).toContain("Tarde");
  expect(await lib.scan([],alive)).toMatchObject({skills:1,conflicts:1});
 });
 it("merges duplicates across clients, keeps manual copies and isolates malformed entries",async()=>{
  const manual=skillLibrary(clean,store);
  const source=skill("Control","No se duplica");
  await manual.save(source,parseSkill(source,clean).revision);
  await put(".claude/skills/main/SKILL.md",source);
  await put(".claude/skills/bad/SKILL.md","---\nname: ]\n---\nmal");
  await put(".codex/skills/main/SKILL.md",skill("CONTROL","texto distinto"));
  await put(".codex/skills/dev/SKILL.md",skill("Diseño","Revisa todos los tamaños"));
  await put(".claude.json","{ malformed-json ");
  await put(".codex/config.toml",'[mcp_servers.main]\nurl="https://example.org/calendar"\n[mcp_servers.alias]\nurl="https://example.org/calendar"\n[mcp_servers.broken]\ncommand=40');
  const current=await manual.list();
  const out=await personal().scan(current,alive);
  expect(out).toMatchObject({skills:1,servers:1,duplicates:2,skipped:3,conflicts:1});
  expect(await personal().scan(current,alive)).toMatchObject({skills:0,servers:0});
  expect(await manual.list()).toEqual(current);
 });
 it("does not copy secrets, session state, headers, raw args or unsafe URLs",async()=>{
  await put(".claude.json",JSON.stringify({
    account:{email:"email@example.org",token:secret},
    mcpServers:{
     token:{url:"https://example.org/secured",headers:{Authorization:"Bearer "+secret}},
     custom:{url:"https://example.org/internal",headers:{"X-API-Key":secret}},
     local:{command:"node",args:["--api-key",secret]},
     vars:{command:"npx",env:{PASSWORD:secret}},
     userinfo:{url:"https://me:"+secret+"@example.org/mcp"},
     query:{url:"https://example.org/mcp?token="+secret},
     invalid:{url:"http://example.org/mcp"},
     sse:{url:"https://example.org/events",type:"sse"}
    }
  }));
  await put(".agents/skills/unsafe/SKILL.md",skill("Privado","TOKEN="+secret));
  const lib=personal();const stats=await lib.scan([],alive);
  expect(stats).toMatchObject({servers:6,skills:0,auth:1,setup:5,skipped:3});
  const items=await lib.list();
  for(const row of items){
   await expect(lib.connection(row.id)).rejects.toThrow();
   expect(JSON.stringify(await lib.inspect(row.id))).not.toContain(secret);
  }
  const bytes=JSON.stringify(stats)+await readFile(join(store,"connections.json"),"utf8");
  for(const key of [secret,"Authorization","X-API-Key","me:","example.org","--api-key"])expect(bytes).not.toContain(key);
 });
 it.skipIf(process.platform==="win32")("includes shared symlinks but refuses escapes, linked config files and hard links",async()=>{
  const a=await put(".agents/skills/one/SKILL.md",skill("Lista","Primer paso"));
  const outside=await put("extra/SKILL.md",skill("Otro","No leer"));
  const share=join(home,".claude/skills");
  await mkdir(share,{recursive:true});
  await symlink(dirname(a),join(share,"normal"));
  await symlink(dirname(outside),join(share,"escape"));
  await mkdir(join(home,"demo/.agents/skills"),{recursive:true});
  await symlink(dirname(a),join(home,"demo/.agents/skills/escape"));
  await symlink(await put("private.json",server("https://example.org/unused")),join(home,".claude.json"));
  await mkdir(join(share,"hard"));
  await link(outside,join(share,"hard","SKILL.md"));
  expect(await shared().scan([],alive)).toMatchObject({skills:1,servers:0,duplicates:1,skipped:4});
 });
 it("refuses a stale import and serializes repeated requests without leaks",async()=>{
  await put(".claude.json",server("https://example.org/only"));
  const lib=personal();
  await expect(lib.scan([],()=>false)).rejects.toThrow();
  expect(await lib.list()).toEqual([]);
  const attempts=await Promise.all([lib.scan([],alive),lib.scan([],alive),lib.scan([],alive)]);
  expect(attempts.map(v=>v.servers).reduce((a,b)=>a+b)).toBe(1);
  expect((await lib.list())).toHaveLength(1);
  expect((await collectAddons({home,env:{}},clean)).items).toHaveLength(1);
 });
});
