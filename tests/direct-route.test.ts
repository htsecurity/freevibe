import {EventEmitter} from "node:events";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {account,directTurn,beginLogin,type ClientResult} from "../src/direct/client.js";
import {DIRECT_ROUTES} from "../src/web/routes/direct.js";
import type {RouteContext} from "../src/web/routes/types.js";

vi.mock("../src/direct/client.js",()=>({account:vi.fn(),directTurn:vi.fn(),beginLogin:vi.fn()}));

type Frame={phase:string;ticket:string;packet:string;response?:{text:string};access?:string};
const pid="f".repeat(16);
const draft={action:"prepare",text:"Revisar el total",who:"codex",mode:"ask",lang:"es",context:[]};
const fresh=()=>({access:"ready",answer:{text:"Resuelto"}} as const);

describe("one-use, owner-bound direct turns",()=>{
  let project:{pid:string;root:string;session:{redact:(v:string)=>string};chatOnly:boolean};
  let session=true;
  let shell=true;
  let open=true;
  let root:string;
  let services:unknown;
  const redact=(s:string)=>s.replaceAll("PRIVATE-DEMO","[redacted]");
  async function post(data:unknown,owner="first"):Promise<Frame>{
    let out="";
    const res=Object.assign(new EventEmitter(),{writeHead:(s:number)=>expect(s).toBe(200),end:(v:string)=>{out=v;}});
    const route=DIRECT_ROUTES[0];
    if(!route)throw Error("Missing route");
    await route.handle({body:data,session:owner?{key:owner}:undefined,services,res,params:[]} as unknown as RouteContext);
    return (JSON.parse(out) as {data:Frame}).data;
  }
  const send=(ticket:string,owner?:string)=>post({action:"send",ticket,confirm:true},owner);
  const poll=(ticket:string,owner?:string)=>post({action:"poll",ticket},owner);
  beforeEach(async()=>{
    session=true;shell=true;open=true;
    vi.resetAllMocks();
    root=await mkdtemp(join(tmpdir(),"fv-direct-test-"));
    await writeFile(join(root,"fee.js"),"const price=10;\n");
    project={pid,root,session:{redact},chatOnly:false};
    services={redact,hub:{live:(id:string)=>open && pid===id?project:undefined},features:async()=>({webShell:shell}),auth:{hasLiveSession:()=>session}};
    vi.mocked(account).mockResolvedValue("ready");
    vi.mocked(beginLogin).mockResolvedValue("ready");
    vi.mocked(directTurn).mockResolvedValue(fresh());
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","setInterval","clearInterval","Date"]});
  });
  afterEach(async()=>{
    vi.clearAllTimers();
    vi.useRealTimers();
    await rm(root,{recursive:true,force:true});
  });
  it("authenticates reads, rejects arbitrary commands and requires a distinct consent",async()=>{
    expect(DIRECT_ROUTES[0]?.access).toBe("session");
    await expect(post({action:"status"},"")).rejects.toThrow();
    for(const bad of [{...draft,who:"shell"},{...draft,apiKey:"no"},{...draft,pid,command:"run"},{...draft,client:"/other"},
      {action:"signin",who:"claude"},{action:"signin",who:"codex",confirm:true,url:"https://invalid.test"},
      {...draft,context:[{question:"A",answer:"PRIVATE-DEMO"}]},{...draft,text:"secret = 42"},{...draft,file:"fee.js"},
      {...draft,pid,file:"../outer.js"},{...draft,mode:"change"},{...draft,text:"x".repeat(5001)}]){
      await expect(post(bad)).rejects.toThrow();
    }
    const {ticket}=await post(draft);
    for(const bad of [{action:"send",ticket},{action:"send",ticket,confirm:false},{action:"send",ticket,confirm:true,text:"changed"}])await expect(post(bad)).rejects.toThrow();
    expect(directTurn).not.toHaveBeenCalled();
    expect(beginLogin).not.toHaveBeenCalled();
    expect(account).not.toHaveBeenCalled();
  });
  it("does not allow another browser session to run, cancel or read an answer",async()=>{
    const {ticket,packet}=await post(draft);
    expect(packet).toBe(draft.text);
    await expect(send(ticket,"second")).rejects.toThrow();
    await expect(post({action:"cancel",ticket},"second")).rejects.toThrow();
    const attempts=await Promise.allSettled([send(ticket),send(ticket)]);
    expect(attempts.map(t=>t.status).sort()).toEqual(["fulfilled","rejected"]);
    expect(directTurn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(directTurn).mock.calls[0]?.[2]).toBe(packet);
    await expect(poll(ticket,"second")).rejects.toThrow();
    expect((await poll(ticket)).response?.text).toBe("Resuelto");
    session=false;
    await expect(poll(ticket)).rejects.toThrow();
  });
  it("keeps the previous draft private, expires tickets and detaches on close",async()=>{
    const old=await post(draft);
    const ready=await post({...draft,pid,file:"fee.js"});
    expect(ready.packet).toContain("price=10");
    await expect(send(old.ticket)).rejects.toThrow();
    vi.advanceTimersByTime(120_001);
    await expect(send(ready.ticket)).rejects.toThrow();
    const next=await post({...draft,pid});
    open=false;
    await expect(send(next.ticket)).rejects.toThrow();
    expect(directTurn).not.toHaveBeenCalled();
  });
  it("will not read a chat-only project or start a process when disabled",async()=>{
    project.chatOnly=true;
    await expect(post({action:"files",pid})).rejects.toThrow();
    await expect(post({...draft,pid})).rejects.toThrow();
    const {ticket}=await post(draft);
    shell=false;
    expect(await post({action:"status"})).toEqual({codex:"disabled",claude:"disabled"});
    await expect(send(ticket)).rejects.toThrow();
    await expect(post({action:"signin",who:"codex",confirm:true})).rejects.toThrow();
    expect(account).not.toHaveBeenCalled();
    expect(directTurn).not.toHaveBeenCalled();
    expect(beginLogin).not.toHaveBeenCalled();
  });
  it("cancels work on request, logout and idle timeout even without a poll",async()=>{
    const signals:AbortSignal[]=[];
    vi.mocked(directTurn).mockImplementation((_who,_root,_packet,signal)=>new Promise<ClientResult>(resolve=>{
      signals.push(signal);
      signal.addEventListener("abort",()=>resolve(fresh()),{once:true});
    }));
    for(const end of ["cancel","logout","idle"]){
      session=true;
      const {ticket}=await post(draft);
      await send(ticket);
      expect(signals.at(-1)?.aborted).toBe(false);
      if(end==="cancel")await post({action:"cancel",ticket});
      else if(end==="logout"){session=false;vi.advanceTimersByTime(2100);}
      else vi.advanceTimersByTime(205_001);
      expect(signals.at(-1)?.aborted).toBe(true);
      await expect(poll(ticket)).rejects.toThrow();
    }
  });
  it("does not fetch an alternate provider when the native login changed or the command fails",async()=>{
    vi.mocked(directTurn).mockResolvedValueOnce({access:"api"}).mockRejectedValueOnce(Error("PRIVATE-DEMO"));
    for(let i=0;i<2;i++){
      const {ticket}=await post(draft);
      await send(ticket);
      const frame=await poll(ticket);
      expect(frame.phase).toBe("failed");
      expect(JSON.stringify(frame)).not.toContain("PRIVATE-DEMO");
      expect(frame.response).toBeUndefined();
    }
    expect(directTurn).toHaveBeenCalledTimes(2);
    expect(vi.mocked(directTurn).mock.calls.every(([who])=>who==="codex")).toBe(true);
  });
  it("won't present a stale change as current when a source changes during the turn",async()=>{
    let publish:(reply:ClientResult)=>void=()=>{};
    vi.mocked(directTurn).mockImplementation(async(_who,_dir,_packet,_s,enabled)=>{
      expect(await enabled()).toBe(true);
      return new Promise<ClientResult>(resolve=>{publish=resolve;signals.push("working");});
    });
    const signals:string[]=[];
    const {ticket}=await post({...draft,pid,file:"fee.js"});
    await send(ticket);
    for(let i=0;i<200 && !signals.length;i++)await new Promise<void>(r=>setImmediate(r));
    expect(signals).toEqual(["working"]);
    await writeFile(join(root,"fee.js"),"const price=50;");
    publish(fresh());
    let phase="working";
    for(let i=0;i<200 && phase==="working";i++){
      await new Promise<void>(r=>setImmediate(r));
      phase=(await poll(ticket)).phase;
    }
    expect(phase).toBe("changed");
    expect((await poll(ticket)).response).toBeUndefined();
  });
});
