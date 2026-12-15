import { chmod, link, lstat, mkdir, readFile, readdir, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trustProject, updateAppState } from "../src/app/app-state.js";
import { pidOf } from "../src/web/live-project.js";
import { localDraft, type DraftAccess } from "../src/web/project/drafts.js";
import { afterAcceptance, DRAFT_ROUTES } from "../src/web/routes/drafts.js";
import { holdSubmission } from "../src/web/project/parallel-lifecycle.js";
import type { LiveProject } from "../src/web/live-project.js";
import type { RouteContext } from "../src/web/routes/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

describe("private desktop drafts",()=>{
  let t:TempProject,access:DraftAccess,folder:string;
  const draft="Comprueba si la pista 22 está disponible.\nDime qué hora queda libre.";
  const save=(text:string,profile=access)=>localDraft(profile,{action:"save",text});
  const read=(profile=access)=>localDraft(profile,{action:"load"});
  async function file(){
    const record=(await readdir(folder)).find(n=>/^[a-f0-9]{64}\.bin$/u.test(n));
    if(!record)throw new Error("Missing encrypted draft");
    return join(folder,record);
  }
  beforeEach(async()=>{
    t=await createTempProject({});
    await chmod(t.home,0o700);
    folder=join(t.home,"private-drafts");
    access={root:t.root,scope:"chat:A",live:()=>true,redact:s=>s.replaceAll("protected-sample","[redacted]")};
  });
  afterEach(async()=>{vi.restoreAllMocks();await t.cleanup();});

  it("uses an authenticated encrypted record, random IV and a private key, never puts data in the project",async()=>{
    expect(await save(draft)).toEqual({state:"saved"});
    const record=await file();
    expect((await readdir(folder)).sort()).toEqual([record.slice(folder.length+1),"local.key"].sort());
    expect(await readdir(t.root)).toEqual([]);
    if(process.platform!=="win32"){
      expect((await lstat(folder)).mode&0o777).toBe(0o700);
      for(const path of [record,join(folder,"local.key")])expect((await lstat(path)).mode&0o777).toBe(0o600);
    }
    const first=await readFile(record);
    expect(first.includes("pista")).toBe(false);
    expect(await read()).toEqual({state:"restored",text:draft});
    await save(draft);
    const second=await readFile(record);
    expect(second.equals(first)).toBe(false);
    second.writeUInt8(second.readUInt8(16)^8,16);
    await writeFile(record,second);
    expect(await read()).toEqual({state:"memory"});
  });

  it("keeps tenants, chats, blank startup, copies, and identical folder names apart",async()=>{
    const root=join(t.outside,"project");
    await mkdir(root);
    await save(draft);
    const record=await file();
    const previous=await readFile(record);
    for(const other of [{...access,root},{...access,scope:"chat:B"},{...access,scope:"opening"}]){
      expect(await read(other)).toEqual({state:"empty"});
      const ids=new Set(await readdir(folder));
      expect(await save("Otra tarea",other)).toEqual({state:"saved"});
      const [added]=(await readdir(folder)).filter(f=>!ids.has(f));
      if(!added)throw new Error("Scopes shared a file");
      await writeFile(join(folder,added),previous);
      expect(await read(other)).toEqual({state:"memory"});
      expect(await read()).toEqual({state:"restored",text:draft});
    }
    await rename(t.root,join(t.base,"moved"));
    await mkdir(t.root);
    expect(await read()).toEqual({state:"empty"});
  });
  it("orders competing edits and never clears new input when a preceding message is accepted",async()=>{
    await Promise.all([save("una"),save(draft),save("la petición siguiente")]);
    await localDraft(access,{action:"consume",text:draft});
    expect(await read()).toEqual({state:"restored",text:"la petición siguiente"});
    await localDraft(access,{action:"consume",text:"la petición siguiente"});
    expect(await read()).toEqual({state:"empty"});
    await save(draft);await save("");
    expect(await read()).toEqual({state:"empty"});
    await save(draft);await localDraft(access,{action:"forget"});
    expect(await read()).toEqual({state:"empty"});
  });
  it.each(["protected-sample","API_KEY=ficticia-contenido","Authorization: Bearer ejemplo-ningun-valor",
    "Cookie: nombre=valor","xai-fictitiousUnusable000","password: passwd","token = hello","texto \u202e oculto",
    "!echo haz-otra-cosa","/new","c".repeat(25000)].map((s,i)=>[i,s] as const))("does not persist unsafe draft %i or return the previous value",async(_id,secret)=>{
    await save(draft);
    expect(await save(secret)).toEqual({state:"memory"});
    expect(await read()).toEqual({state:"empty"});
    expect(await readdir(folder)).toEqual(["local.key"]);
  });
  it.skipIf(process.platform==="win32"||process.getuid?.()===0).each(["discard","send"] as const)("retries a failed %s on a read-only drafts folder without restoring the previous revision",async mode=>{
    await save(draft);
    const previous=await file();
    const question="Consulta la pista de las ocho del jueves.";
    await chmod(folder,0o500);
    try{
      expect(await save(question)).toEqual({state:"memory"});
      const op=mode==="discard"?{action:"forget" as const}:{action:"consume" as const,text:question};
      expect(await localDraft(access,op)).toEqual({state:"memory"});
      const marker=(await readdir(t.home)).find(f=>/^\.discard-[0-9a-f]{64}$/u.test(f));
      if(!marker)throw Error("Missing draft deletion marker");
      expect((await readFile(join(t.home,marker))).length).toBe(0);
      expect(await read()).toEqual({state:"memory"});
    }finally{await chmod(folder,0o700);}
    expect(await localDraft(access,{action:"retry"})).toEqual({state:"empty"});
    expect(await read()).toEqual({state:"empty"});
    await expect(lstat(previous)).rejects.toMatchObject({code:"ENOENT"});
    expect((await readdir(t.home)).filter(f=>f.startsWith(".discard-"))).toEqual([]);
  });
  it.skipIf(process.platform==="win32"||process.getuid?.()===0)("cannot delete a new draft in another window when retrying an old erase",async()=>{
    await save(draft);
    await chmod(folder,0o500);
    try{expect(await localDraft(access,{action:"forget"})).toEqual({state:"memory"});}
    finally{await chmod(folder,0o700);}
    expect(await save(draft)).toEqual({state:"saved"});
    await localDraft(access,{action:"retry"});
    expect(await read()).toEqual({state:"restored",text:draft});
  });

  it.each([true,false])("retains the other copy draft after accepting the first message (assignment %s)",async assignment=>{
    const root=join(t.outside,"Freevibe-B-0123456789abcdef01234567");
    await mkdir(root);await trustProject(root);
    const pid=pidOf(root);
    const note="Que el domingo también se vean las horas libres.";
    const project={pid,root,openingId:"new",chatOnly:false,session:{
      sessionId:()=>"new",redact:access.redact,resumed:()=>false,transcript:()=>[],
    }};
    const services={desktopDrafts:true,redact:access.redact,auth:{hasLiveSession:()=>true},hub:{live:()=>project}};
    const route=DRAFT_ROUTES[0];
    if(!route)throw Error("Missing draft route");
    const context={params:[pid],session:{key:"sandbox"},services};
    const request=async(body:Record<string,unknown>)=>{
      let value="";
      const res={writeHead:(status:number)=>expect(status).toBe(200),end:(v:string)=>{value=v;}};
      await route.handle({...context,body:{...body,sessionId:"new"},res} as unknown as RouteContext);
      return (JSON.parse(value) as {data:unknown}).data;
    };
    expect(await request({action:"save",text:draft,assignment:true})).toEqual({state:"saved"});
    const release=holdSubmission(project.session as unknown as LiveProject["session"]);
    try{
      expect(await request({action:"save",text:note})).toEqual({state:"saved"});
      expect(await request({action:"load"})).toEqual({state:"empty"});
    }finally{release();}
    expect(await request({action:"load"})).toEqual({state:"restored",text:note,assignment:draft});
    expect(await read({...access,root,scope:"chat:other"})).toEqual({state:"empty"});
    expect(await read({...access,root,scope:"chat:other",assignment:true})).toEqual({state:"empty"});
    expect(await afterAcceptance(context as unknown as RouteContext,project as unknown as LiveProject,"new",assignment?draft:note,assignment)).toBe(false);
    expect(await request({action:"load"})).toEqual(assignment?{state:"restored",text:note}:{state:"restored",text:"",assignment:draft});
    for(const slot of [true,false]){
      expect(await read({...access,root,scope:"opening",assignment:slot})).toEqual({state:"empty"});
    }
    await request({action:"forget",...(!assignment?{assignment:true}:{})});
    expect(await request({action:"load"})).toEqual({state:"empty"});
  });
  it("guards linked files and the key without modifying either target",async()=>{
    await save(draft);
    const target=await t.writeOutside("not-ours","safe");
    const record=await file();
    await unlink(record);
    await link(target,record);
    expect(await save("different")).toEqual({state:"memory"});
    await unlink(record);
    await symlink(target,record);
    expect(await save("different")).toEqual({state:"memory"});
    await unlink(record);
    await unlink(join(folder,"local.key"));
    await symlink(target,join(folder,"local.key"));
    expect(await save("different")).toEqual({state:"memory"});
    expect(await readFile(target,"utf8")).toBe("safe");
  });
  it("refuses a linked profile subdirectory, stale authorization and malformed scope",async()=>{
    await symlink(t.outside,folder,"dir");
    expect(await save(draft)).toEqual({state:"memory"});
    expect(await readdir(t.outside)).toEqual([]);
    await unlink(folder);
    expect(await save(draft,{...access,scope:"chat:../other"})).toEqual({state:"memory"});
    expect(await save(draft,{...access,live:()=>false})).toEqual({state:"memory"});
  });
  it("expires after seven days and redacts any subsequently known secret",async()=>{
    await save(draft);
    expect(await read({...access,redact:()=>"[redacted]"})).toEqual({state:"empty"});
    await save(draft);
    vi.spyOn(Date,"now").mockReturnValue(Date.now()+7*86400000+10);
    expect(await read()).toEqual({state:"empty"});
    expect(await readdir(folder)).toEqual(["local.key"]);
  });
  it("requires the live desktop session, trusted root, matching writer and no extra flags",async()=>{
    const pid=pidOf(t.root);
    let id="A",live=true;
    const project={pid,root:t.root,openingId:"A",chatOnly:false,session:{
      sessionId:()=>id,redact:access.redact,resumed:()=>false,transcript:()=>[],
    }};
    const services={desktopDrafts:true,redact:access.redact,auth:{hasLiveSession:()=>live},hub:{live:(p:string)=>p===pid?project:undefined}};
    const route=DRAFT_ROUTES[0];
    if(!route)throw Error("Missing draft route");
    expect(route.access).toBe("session");expect(route.method).toBe("POST");
    const call=async(body:unknown)=>{
      let payload="";
      const res={writeHead:(status:number)=>expect(status).toBe(200),end:(v:string)=>{payload=v;}};
      await route.handle({body,params:[pid],session:{key:"sandbox"},services,res} as unknown as RouteContext);
      return (JSON.parse(payload) as {data:unknown}).data;
    };
    const load={action:"load",sessionId:"A"},write={action:"save",sessionId:"A",text:draft};
    expect(await call(write)).toEqual({state:"memory"});
    await trustProject(t.root);
    expect(await call({...write,assignment:true})).toEqual({state:"memory"});
    expect(await call(write)).toEqual({state:"saved"});
    const release=holdSubmission(project.session as unknown as LiveProject["session"]);
    // A renderer reload during account lookup cannot offer the sent text again.
    try{expect(await call(load)).toEqual({state:"empty"});}finally{release();}
    // A rejected request has no user frame and must still recover the full text.
    expect(await call(load)).toEqual({state:"restored",text:draft});
    expect(await call({...load,sessionId:"B"})).toEqual({state:"memory"});
    await expect(call({...write,grant:"never",agent:"codex"})).rejects.toThrow();
    id="B";
    expect(await call({...load,sessionId:"B"})).toEqual({state:"empty"});
    project.openingId="B"; // new process, same empty initial folder
    expect(await call({...load,sessionId:"B"})).toEqual({state:"restored",text:draft});
    id="A";project.openingId="A";live=false;
    expect(await call(load)).toEqual({state:"memory"});
    live=true;services.desktopDrafts=false;
    expect(await call(load)).toEqual({state:"memory"});
    services.desktopDrafts=true;project.chatOnly=true;
    expect(await call(load)).toEqual({state:"memory"});
    project.chatOnly=false;
    await updateAppState(s=>({...s,trustedFolders:{}}));
    expect(await call(load)).toEqual({state:"memory"});
  });
});
