import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile, rm, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach,afterEach,describe,expect,it,vi } from "vitest";
import { eligiblePath,eligibleText,inspectSolution,patchFor,solve } from "../src/guardian/proposals.js";
import { account } from "../src/direct/client.js";
import { reviewSnapshot } from "../src/guardian/reviewer.js";
import { PROPOSAL_ROUTES } from "../src/web/routes/proposals.js";
import type { RouteContext } from "../src/web/routes/types.js";

vi.mock("../src/direct/client.js",()=>({account:vi.fn(async()=>"ready")}));
vi.mock("../src/guardian/reviewer.js",()=>({
  reviewerPath:vi.fn(async()=>"/test/cli"),
  reviewSnapshot:vi.fn(),
}));
const clean=(s:string)=>s.replaceAll("private-marker","[redacted]");
const answer=(find:string,replace:string)=>JSON.stringify({summary:"Verificar el límite",edits:[{find,replace}]});
const before="export const fee = n => n >= 50 ? 0 : 4.99;\n";
const valid=answer(">= 50","> 50");
let dir:string;
let end:()=>void;
let ended:Promise<void>;
let enabled=true;
const project={get root(){return dir;},session:{redact:clean},ended:()=>ended,pid:"pid",chatOnly:false};
const services={auth:{hasLiveSession:(key:string)=>key==="owner"},hub:{live:()=>project},redact:clean,features:async()=>({webShell:enabled})};
type Output={ticket:string;files:string[];reviewers:string[];packet:string;patch:string;lanes:Array<{phase:string;text:string}>};

async function request(body:unknown,key="owner"):Promise<Output>{
  const route=PROPOSAL_ROUTES[0];
  if(!route) throw new Error("Missing proposal route");
  let text="";
  const res=Object.assign(new EventEmitter(),{writeHead:(s:number)=>expect(s).toBe(200),end:(v:string)=>{text=v;}});
  await route.handle({params:["pid"],body,session:{key},res,services} as unknown as RouteContext);
  return (JSON.parse(text) as {data:Output}).data;
}
const preview=()=>request({action:"prepare",path:"envío.js",task:"Conservar la tarifa.",lang:"es"});
const launch=(ticket:string)=>request({action:"run",ticket,confirm:true});
beforeEach(async()=>{
  enabled=true;
  vi.mocked(account).mockReset().mockResolvedValue("ready");
  project.chatOnly=false;
  ended=new Promise<void>(resolve=>{end=resolve;});
  dir=await mkdtemp(join(tmpdir(),"fv-proposals-"));
  await writeFile(join(dir,"envío.js"),before);
  vi.mocked(reviewSnapshot).mockReset().mockResolvedValue(valid);
});
afterEach(async()=>{
  end();await Promise.resolve();
  vi.useRealTimers();
  await rm(dir,{recursive:true,force:true});
});

describe("two independent proposals for one version",()=>{
  it("only lists small, complete, ordinary source files and forbids unapproved parameters",async()=>{
    for(const [name,text] of Object.entries({"passwords.js":"const a = 1;","key.js":"const api_key = 'private'","masked.ts":"private-marker","bom.js":"\ufefflet i;","long.js":"x".repeat(361),"file.ts":"a\n".repeat(201),".env":"private"})) await writeFile(join(dir,name),text);
    if(process.platform!=="win32") await symlink("envío.js",join(dir,"alias.js"));
    expect((await request({action:"files"})).files).toEqual(["envío.js"]);
    for(const path of ["../envío.js","/etc/file","alias.js","key.js","long.js","masked.ts"]) {
      await expect(request({action:"prepare",path,task:"test",lang:"en"})).rejects.toThrow();
    }
    await expect(request({action:"prepare",path:"envío.js",task:"private-marker",lang:"es"})).rejects.toThrow();
    const {ticket,packet}=await preview();
    expect(packet).toContain("Conservar la tarifa.");
    expect(packet).not.toContain(dir);
    await expect(request({action:"run",ticket,confirm:true},"other")).rejects.toThrow();
    await expect(request({action:"run",ticket,confirm:false})).rejects.toThrow();
    await expect(request({action:"run",ticket,confirm:true,cmd:"ignored"})).rejects.toThrow();
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("sends neither request when the second plan fails, even when the first is ready",async()=>{
    const {ticket}=await preview();
    expect(account).not.toHaveBeenCalled();
    vi.mocked(account).mockResolvedValueOnce("ready").mockResolvedValueOnce("api");
    await expect(launch(ticket)).rejects.toMatchObject({status:409});
    expect(vi.mocked(account).mock.calls).toEqual([["codex",dir],["claude",dir]]);
    await expect(request({action:"run",ticket,confirm:true,planOnly:false})).rejects.toThrow();
    expect(reviewSnapshot).not.toHaveBeenCalled();
    const other=await preview();
    await expect(request({action:"run",ticket:other.ticket,confirm:true,planOnly:"false"})).rejects.toMatchObject({status:400});
    await request({action:"run",ticket:other.ticket,confirm:true,planOnly:false});
    expect(account).toHaveBeenCalledTimes(2);
    expect(reviewSnapshot).toHaveBeenCalledTimes(2);
  });

  it("rechecks the exact file after validating the second subscription",async()=>{
    const packet=await preview();
    vi.mocked(account).mockResolvedValueOnce("ready").mockImplementationOnce(async()=>{
      await writeFile(join(dir,"envío.js"),before+"// intervening change");
      return "ready";
    });
    await expect(launch(packet.ticket)).rejects.toMatchObject({status:409});
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("reserves each preview once, runs both without waiting, tolerates failed peers and rechecks the input at handoff",async()=>{
    let release!:(s:string)=>void;
    vi.mocked(reviewSnapshot).mockImplementationOnce(()=>new Promise<string>(resolve=>{release=resolve;})).mockRejectedValueOnce(new Error("CLI failed"));
    const {ticket,packet}=await preview();
    const batch=await launch(ticket);
    expect(batch.lanes.map(l=>l.phase)).toEqual(["working","working"]);
    expect(vi.mocked(reviewSnapshot).mock.calls.map(c=>[c[0],c[2]])).toEqual([["codex",packet],["claude",packet]]);
    await expect(launch(ticket)).rejects.toThrow();
    await expect(preview()).rejects.toThrow();
    expect((await request({action:"poll",ticket})).lanes[1]?.phase).toBe("failed");
    release(valid);
    await vi.waitFor(async()=>expect((await request({action:"poll",ticket})).lanes[0]?.phase).toBe("ready"));
    const take={action:"take",ticket,who:"codex"};
    const choice=await request(take);
    expect(choice.patch).toContain("> 50");
    await expect(request(take,"other")).rejects.toThrow();
    expect(await readFile(join(dir,"envío.js"),"utf8")).toBe(before);
    await writeFile(join(dir,"envío.js"),before+"// meanwhile\n");
    await expect(request(take)).rejects.toThrow();
    expect(reviewSnapshot).toHaveBeenCalledTimes(2);
  });

  it("stops on changes before approval, disabled CLI, expiry and chat-only mode",async()=>{
    let {ticket}=await preview();
    await writeFile(join(dir,"envío.js"),before+"// changed\n");
    await expect(launch(ticket)).rejects.toThrow();
    ticket=(await preview()).ticket;
    enabled=false;
    await expect(launch(ticket)).rejects.toThrow();
    expect((await request({action:"files"})).files).toEqual([]);
    enabled=true;
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(Date.now()+122_000);
    await expect(launch(ticket)).rejects.toThrow();
    project.chatOnly=true;
    await expect(request({action:"files"})).rejects.toThrow();
    expect(reviewSnapshot).not.toHaveBeenCalled();
  });

  it("cancels both commands when the user stops the task",async()=>{
    vi.mocked(reviewSnapshot).mockImplementation(async(_who,_root,_text,signal)=>new Promise<string>((_,reject)=>{
      signal?.addEventListener("abort",()=>reject(new Error("cancelled")));
    }));
    const {ticket}=await preview();
    await launch(ticket);
    await request({action:"cancel",ticket},"other");
    expect(vi.mocked(reviewSnapshot).mock.calls.every(c=>!c[3]?.aborted)).toBe(true);
    await request({action:"cancel",ticket});
    expect(vi.mocked(reviewSnapshot).mock.calls.every(c=>c[3]?.aborted)).toBe(true);
    await expect(request({action:"poll",ticket})).rejects.toThrow();
  });
});

describe("deterministic edit reconstruction",()=>{
  it("requires non-overlapping unique literal replacements in the original",async()=>{
    expect(solve("aaaa",answer("aa","b"))).toBeUndefined();
    expect(solve("abc",answer("x","y"))).toBeUndefined();
    expect(solve("abc",answer("b","$&"))?.after).toBe("a$&c");
    expect(solve("abc",JSON.stringify({summary:"s",edits:[{find:"ab",replace:"xx"},{find:"bc",replace:"yy"}]}))).toBeUndefined();
    expect(solve(before,"not json")).toBeUndefined();
    expect(solve(before,JSON.stringify({...JSON.parse(valid),path:"unrelated"}))).toBeUndefined();
    expect(await inspectSolution("envío.js",before,answer("50","private-marker"),clean)).toBeUndefined();
    expect((await inspectSolution("envío.js",before,valid,clean))?.report.findings[0]?.proof?.limit).toBe(50);
    expect(eligiblePath("foo/../x")).toBe(false);
    expect(eligibleText("a\r\nb\n",clean)).toBe(false);
  });

  it.each(["\r\n","\n",""])("exports an applicable full-context patch with exact endings %j",async(endline)=>{
    const file="envío de paquetes.js";
    const original="uno"+(endline||"\n")+"dos"+endline;
    const updated=original.replace("dos","dos más");
    await writeFile(join(dir,file),original);
    const patch=patchFor(file,original,updated);
    // Exercise only synthetic data in the test's own directory, never a developer's worktree.
    execFileSync("git",["apply","--no-index","--whitespace=nowarn","-"],{input:patch,cwd:dir,env:{PATH:process.env.PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:"1",GIT_CEILING_DIRECTORIES:dir}});
    expect(await readFile(join(dir,file),"utf8")).toBe(updated);
  });
});
