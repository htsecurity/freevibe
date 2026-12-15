/** Real plane, hub, isolated GW, storage and SSE. Only the two account clients are scripted.
 * A client's proposed write still has to pass Freevibe's permission and file tools. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateAppState, readAppState } from "../src/app/app-state.js";
import { account, directTurn } from "../src/direct/client.js";
import type * as projectModels from "../src/direct/project-models.js";
import type { ProjectState, ProjectSummary, WireFrame } from "../src/web/protocol.js";
import { jsonOf, type RawResponse } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { MODEL, scripted, until } from "./helpers/web-hub.js";

vi.mock("../src/direct/client.js", () => ({
  account: vi.fn(async () => "ready"),
  directTurn: vi.fn(),
}));
vi.mock("../src/direct/project-models.js", async original => {
  const actual = await original<typeof projectModels>();
  return { ...actual, accountModels: vi.fn(async (_project: unknown, agent: string) => [{
    id: agent + "-ejemplo", label: agent, levels: ["medium"], speeds: [], auto: false, recommended: true,
  }]) };
});

let app: ApiRig | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.clearAllMocks();
});

const url = (pid: string) => "/app/api/projects/" + pid;
const data = <T>(res:RawResponse):T => {
  expect(res.status,res.text.slice(0,200)).toBe(200);
  return jsonOf(res).data as T;
};
const ended = (frame:WireFrame) => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";
type Copy = { pid:string; parentPid:string; index:number; group:string; files:number; skipped:number };
type Review = { changes:{path:string;kind:string;token?:string;diff?:string;conflict:boolean}[] };

async function setup(count = 2) {
  const made = await apiRig();
  app = made;
  await updateAppState(state=>({...state,mode:"auto-edit"}));
  const pid=await made.openTrusted("proyectos/Club de pádel",{"base.html":"<p>Pista 1</p>",".env":"API_KEY=never-disclose-me"});
  const result=await made.send("POST",url(pid)+"/parallel",{count,confirm:true});
  const copies = data<{copies:Copy[]}>(result).copies;
  expect(copies).toHaveLength(count);
  const a=copies[0]?.pid,b=copies[1]?.pid;
  if(!a || !b) throw new Error("Missing copies");
  const file=async (id:string,name="vista.html") => {
    const root=await made.plane.plane.hub.rootOf(id);
    if (!root) throw new Error("Unknown root");
    return readFile(join(root,name),"utf8");
  };
  const state=async (id:string)=>data<ProjectState>(await made.get(url(id)+"/state"));
  const projects=async()=>data<ProjectSummary[]>(await made.get("/app/api/projects"));
  const events=async (id:string)=>made.stream(url(id)+"/events",(await state(id)).lastSeq);
  const send=async (id:string,agent:"codex"|"claude",text="Crea una página que muestre la pista libre")=>made.send("POST",url(id)+"/input",{
    text,clientMsgId:"msg-"+id,agent,permission:"ask",model:{id:agent+"-ejemplo",effort:"medium"},
  });
  const review=async (id:string)=>data<Review>(await made.send("POST",url(id)+"/parallel/review",{}));
  const accept=async (id:string,token?:string)=>made.send("POST",url(id)+"/parallel/apply",{confirm:true,token});
  return {made,pid,copies,a,b,file,state,projects,events,send,review,accept};
}

function scriptedClients() {
  vi.mocked(directTurn).mockImplementation(async (who, _root, packet) => {
    const previous=packet.includes('"role":"tool"');
    const text=JSON.stringify(previous?{answer:"Versión de "+who}:{tool:"write_file",args:{path:"vista.html",content:"<p>"+who+"</p>\n"}});
    return {access:"ready",answer:{text}};
  });
}

describe("parallel sessions over the loopback plane",()=>{
  it("parks the original for three concurrent chats and returns to it without displacing either pending permission",async()=>{
    scriptedClients();
    const {pid,a,b,copies,made,file,state,events,send,review,accept,projects}=await setup(3);
    const c=copies[2]?.pid;
    if(!c)throw new Error("Missing third copy");
    expect((await projects()).find(p=>p.pid===pid)?.live).toBe("parked");
    made.setReply(scripted([{name:"write_file",args:{path:"vista.html",content:"<p>19:00 libre</p>\n"}}]));
    expect(data(await made.send("PUT",url(c)+"/model",{ref:MODEL,pin:true}))).toMatchObject({status:"applied"});
    const [one,two,three]=await Promise.all([events(a),events(b),events(c)]);
    const starts=await Promise.all([send(a,"codex"),send(b,"claude"),made.send("POST",url(c)+"/input",{
      text:"Crea una página que muestre la pista libre",clientMsgId:"msg-3",
    })]);
    for (const start of starts)expect(start.status,start.text).toBe(202);
    await Promise.all([one,two,three].map(reader=>reader.next(frame=>frame.e.type==="prompt-open",3000)));
    expect((await projects()).filter(p=>p.pendingPrompt)).toHaveLength(3);
    const grant=(await state(c)).pending[0]?.id;
    await new Promise(resolve=>setTimeout(resolve,300));
    expect((await made.send("POST","/app/api/prompts/"+grant+"/answer",{value:"allow"})).status).toBe(200);
    await three.next(ended);
    expect(await file(c)).toContain("19:00 libre");
    const changes=await review(c);
    expect(data(await accept(c,changes.changes[0]?.token))).toMatchObject({applied:true,parentPid:pid});
    expect(await file(pid)).toContain("19:00 libre");
    expect((await projects()).filter(p=>p.pendingPrompt).map(p=>p.pid).sort()).toEqual([a,b].sort());
    for(const id of [a,b])expect(data(await made.send("POST",url(id)+"/abort",{}))).toMatchObject({aborted:true});
    await Promise.all([one.next(ended),two.next(ended)]);
    expect(made.agent.requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(made.agent.requests.map(req=>req.body))).not.toContain("never-disclose-me");
  });

  it("names the missing account in an active copy without inviting a permission change",async()=>{
    const {b,send,state}=await setup();
    vi.mocked(account).mockResolvedValueOnce("signed-out");
    const result=await send(b,"codex");
    expect(result.status).toBe(409);
    expect(result.text).toContain("Conecta Codex");
    expect(result.text).not.toMatch(/entorno aislado|Review Permissions/u);
    expect((await state(b)).transcript).toHaveLength(0);
    expect(directTurn).not.toHaveBeenCalled();
  });

  it.each(["ready","signed-out"] as const)("keeps B live when returning to the original during its %s account lookup",async(access)=>{

    scriptedClients();
    const {pid,a,b,copies,events,send,made,projects,state}=await setup(3);
    const c=copies[2]?.pid;
    if(!c)throw new Error("Missing third copy");
    const [one,three]=await Promise.all([events(a),events(c)]);
    for (const result of await Promise.all([send(a,"claude"),send(c,"claude")])) expect(result.status).toBe(202);
    await Promise.all([one,three].map(reader=>reader.next(frame=>frame.e.type==="prompt-open",3000)));
    let started=false;
    let resume=()=>{};
    const hold=new Promise<void>(resolve=>{resume=resolve;});
    const two=await events(b);
    const originalB=made.plane.plane.hub.live(b);
    vi.mocked(account).mockImplementationOnce(async()=>{started=true;await hold;return access;});
    const waiting=send(b,"codex","Ayúdame a ver la pista libre.");
    try {
      await until(()=>started);
      expect(originalB?.idle()).toBe(false);
      expect((await projects()).filter(p=>p.checkingAccount).map(p=>p.pid)).toEqual([b]);
      await state(pid);
      expect(made.plane.plane.hub.live(b)).toBe(originalB);
      expect((await projects()).filter(p=>p.live==="open")).toHaveLength(4);
      expect(directTurn).toHaveBeenCalledTimes(2);
    }finally{resume();}
    const result=await waiting;
    expect(result.text).not.toMatch(/Revisa Permisos|entorno aislado|Review Permissions|outside the sandbox/u);
    if(access==="ready"){
      expect(result.status,result.text).toBe(202);
      await two.next(frame=>frame.e.type==="prompt-open",3000);
    }else{
      expect(result.status).toBe(409);
      expect(result.text).toContain("Conecta Codex");
      expect(result.text).toContain("Revisa el borrador");
      expect(originalB?.idle()).toBe(true);
      expect((await state(b)).transcript).toHaveLength(0);
    }
    const ids=access==="ready"?[a,b,c]:[a,c];
    const latest=await projects();
    expect(latest.filter(p=>p.checkingAccount)).toHaveLength(0);
    expect(latest.find(p=>p.pid===b)?.live).toBe("open");
    expect(latest.filter(p=>p.pendingPrompt).map(p=>p.pid).sort()).toEqual(ids.sort());
    expect(vi.mocked(directTurn).mock.calls.map(call=>call[0])).toEqual(access==="ready"?["claude","claude","codex"]:["claude","claude"]);
    for (const id of ids) await made.send("POST",url(id)+"/abort",{});
    await Promise.all([one.next(ended),three.next(ended),...(access==="ready"?[two.next(ended)]:[])]);
    await made.openTrusted("otro proyecto",{"otro.txt":"otro"});
    expect((await projects()).filter(p=>p.live==="open")).toHaveLength(3);
  });

  it("uses disk evidence instead of treating a model saying done as a saved file",async()=>{
    vi.mocked(directTurn).mockResolvedValue({access:"ready",answer:{text:JSON.stringify({answer:"Listo. He guardado la página."})}});
    const {pid,a,state,file,events,send,review}=await setup();
    const stream=await events(a);
    expect((await send(a,"codex","Guarda la vista de reservas")).status).toBe(202);
    await stream.next(ended,4000);
    // The activity end frame precedes the final transcript flush.
    await until(async()=>JSON.stringify((await state(a)).transcript).includes("Listo"),1500);
    expect((await review(a)).changes).toHaveLength(0);
    await expect(file(pid)).rejects.toMatchObject({code:"ENOENT"});
    await expect(file(a)).rejects.toMatchObject({code:"ENOENT"});
  });

  it("runs two managed account turns, preserves separate permissions and abort, then reopens and applies a reviewed result",async()=>{
    scriptedClients();
    const {made,pid,copies,a,b,file,state,events,projects,send,review,accept}=await setup();
    expect(data(await made.get("/app/api/parallel"))).toEqual({copies});
    expect(made.agent.requests).toHaveLength(0);
    expect(directTurn).not.toHaveBeenCalled();
    expect((await state(a)).snapshot?.mode).toBe("ask");
    expect((await readAppState()).mode).toBe("auto-edit");
    const s1=await events(a),s2=await events(b);
    expect(await s1.status).toBe(200);
    expect(await s2.status).toBe(200);
    const starts=await Promise.all([send(a,"claude","Muestra las reservas por hora"),send(b,"codex","Muestra las reservas por pista")]);
    for(const start of starts)expect(start.status,start.text).toBe(202);
    await Promise.all([s1,s2].map(reader=>reader.next(frame=>frame.e.type==="prompt-open",3000)));
    const taskA=await state(a),taskB=await state(b);
    expect(taskA.pending[0]?.id).not.toEqual(taskB.pending[0]?.id);
    expect((await projects()).filter(p=>p.pendingPrompt&&p.running).map(p=>p.pid).sort()).toEqual([a,b].sort());
    expect((await made.send("POST",url(a)+"/parallel/review",{})).status).toBe(409);
    expect(data(await made.send("POST",url(b)+"/abort",{}))).toMatchObject({aborted:true});
    await s2.next(ended);
    expect((await state(a)).pending).toHaveLength(1);
    expect((await state(b)).pending).toHaveLength(0);
    await new Promise(resolve=>setTimeout(resolve,300));
    const reply=await made.send("POST","/app/api/prompts/"+taskA.pending[0]?.id+"/answer",{value:"allow"});
    expect(reply.status,reply.text).toBe(200);
    await s1.next(ended);
    expect(await file(a)).toBe("<p>claude</p>\n");
    await expect(file(b)).rejects.toMatchObject({code:"ENOENT"});
    await expect(file(pid)).rejects.toMatchObject({code:"ENOENT"});
    const calls=vi.mocked(directTurn).mock.calls;
    expect(calls.map(c=>[c[0],c[7]?.id,c[7]?.effort])).toEqual(expect.arrayContaining([
      ["claude","claude-ejemplo","medium"],["codex","codex-ejemplo","medium"],
    ]));
    expect(calls.every(c=>!c[6]&&!c[2].includes("never-disclose-me"))).toBe(true);
    expect(calls.find(c=>c[0]==="codex")?.[2]).not.toContain("reservas por hora");
    expect(calls.find(c=>c[0]==="claude")?.[2]).not.toContain("reservas por pista");
    const before=(await state(a)).session.id;
    expect((await made.send("DELETE",url(a))).status).toBe(200);
    expect((await made.send("POST",url(a)+"/parallel/open",{})).status).toBe(200);
    const resumed=await state(a);
    expect(resumed.session.id).toBe(before);
    expect(JSON.stringify(resumed.transcript)).toContain("Versión de claude");
    const changes=await review(a);
    expect(changes.changes[0]).toMatchObject({path:"vista.html",kind:"add",conflict:false});
    expect(changes.changes[0]?.diff).toContain("+ <p>claude</p>");
    const accepted=await accept(a,changes.changes[0]?.token);
    expect(data(accepted)).toMatchObject({applied:true,path:"vista.html",parentPid:pid});
    expect(await file(pid)).toBe("<p>claude</p>\n");
    expect(made.plane.plane.hub.live(pid)?.session.service.changes.writes()).toBeGreaterThan(0);
    expect((await review(a)).changes).toHaveLength(0);
    expect(made.agent.requests).toHaveLength(0);
    expect(made.recorded.join("\n")).not.toContain("never-disclose-me");
  });

  it("rejects native access, ACP grants and shell text, and confines real file tools to their own copy",async()=>{
    const {made,pid,a,b,state,file,events,send}=await setup();
    const sessionId=(await state(a)).session.id;
    const grant={agent:"codex",permission:"workspace",sessionId,confirm:true};
    expect((await made.send("POST",url(a)+"/agent-access",grant)).status).toBe(409);
    expect((await made.send("POST",url(a)+"/acp",{action:"use",who:"grok",sessionId,confirm:true})).status).toBe(409);
    expect((await made.send("POST",url(a)+"/input",{text:"!echo forbidden",clientMsgId:"no"})).status).toBe(409);
    expect(directTurn).not.toHaveBeenCalled();
    const access=made.plane.plane.hub;
    const attempts=[await access.rootOf(pid),await access.rootOf(b)];
    vi.mocked(directTurn).mockImplementation(async (_who,_root,packet)=>{
      const count=(packet.match(/"role":"tool"/gu)??[]).length;
      const target=attempts[count];
      return {access:"ready",answer:{text:JSON.stringify(target?
        {tool:"write_file",args:{path:join(target,"vista.html"),content:"outside"}}:{answer:"Sin cambios"})}};
    });
    const stream=await events(a);
    expect((await send(a,"codex")).status).toBe(202);
    await stream.next(ended,4000);
    await until(()=>access.live(a)?.idle());
    expect(stream.frames.some(frame=>frame.e.type==="prompt-open")).toBe(false);
    expect(vi.mocked(directTurn).mock.calls.length).toBeGreaterThan(1);
    await expect(file(pid)).rejects.toMatchObject({code:"ENOENT"});
    await expect(file(b)).rejects.toMatchObject({code:"ENOENT"});
    expect(await file(pid,"base.html")).toBe("<p>Pista 1</p>");
  });
});
