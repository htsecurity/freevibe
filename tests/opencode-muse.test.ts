import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentHost, ChatEvent, PermissionRequest } from "../src/agent/types.js";
import { acpAccess, acpLogin, acpPath, authResult } from "../src/direct/acp-client.js";
import { catalog, configureAcp } from "../src/direct/acp-models.js";
import { acpTurn } from "../src/direct/acp-session.js";
import { acpTransport } from "../src/direct/acp-transport.js";
import type { AcpOptions } from "../src/direct/acp-types.js";
import { parseAcpUsage, readAcpUsage } from "../src/direct/acp-usage.js";
import { clientFolders, museReleaseName } from "../src/direct/installed.js";
import { museAcpDisabled, museReading } from "../src/direct/muse.js";
import { collectNativeChanges } from "../src/direct/native-changes.js";
import { openCodeProfile } from "../src/direct/opencode.js";
import { activity, recordClient } from "../src/direct/usage.js";
import { workTracker } from "../src/direct/work.js";
import { snapshot } from "../src/guardian/snapshot.js";
import { freevibePaths } from "../src/lib/paths.js";
import type { LiveProject } from "../src/web/live-project.js";
import { acpAction, acpPlan } from "../src/web/routes/acp.js";
import type { RouteContext } from "../src/web/routes/types.js";
import { inputBodySchema } from "../src/web/schemas.js";

type Client = "muse" | "opencode";
const models = { opencode: "opencode/test-free", muse: "muse-spark-1.2" };
const enabled = async () => true;
const clean = (s:string) => s.replaceAll("PRIVATE", "…");
const actions = { ask: async () => ({kind:"deny" as const}), redact:clean, emit:() => undefined };

describe("OpenCode and Muse Code native clients", () => {
  it("finds direct executables only, including versioned Windows installations and paths with spaces", () => {
    const home = "C:\\Users\\Ana Pérez";
    const local = home + "\\AppData\\Local", roaming = home + "\\AppData\\Roaming";
    const windows = {platform:"win32", arch:"x64", home, local, roaming} as const;
    expect(clientFolders("muse", windows)[0]).toBe(local + "\\Programs\\muse");
    const paths = clientFolders("opencode", windows);
    expect(paths[0]).toBe(home + "\\.opencode\\bin");
    expect(paths).toContain(roaming + "\\npm\\node_modules\\@opencode\\cli-windows-x64\\bin");
    expect(paths).toContain(local + "\\Programs\\ai.opencode.desktop\\resources");
    expect(paths).toContain(local + "\\Microsoft\\WinGet\\Links");
    expect(clientFolders("opencode",{platform:"darwin",arch:"arm64",home:"/Users/Test"}))
      .toContain("/Applications/OpenCode.app/Contents/Resources");
    expect(clientFolders("opencode",{...windows,arch:"arm64"}).join("|")).toContain("cli-windows-arm64");
    expect(clientFolders("muse",{...windows,local:"\\\\share\\bad"})).toEqual([home+"\\.local\\bin"]);
    expect(museReleaseName("1.4.23-R2501.1\r\n",true)).toBe("muse-bin-1.4.23-R2501.1.exe");
    expect(museReleaseName("1.4.23-R2501",false)).toBe("muse-bin-1.4.23-R2501");
    for (const bad of ["../muse", "1.4.1-R1.exe", "1.4.1-R1&run", "1.4.1-R1\n1.4.1-R2", "1".repeat(90)+".0.0-R1"])
      expect(museReleaseName(bad,true)).toBeUndefined();
  });

  it("distinguishes compatibility from login, respects gates and withholds unsafe modes", async () => {
    expect(authResult("opencode",0,"2.2.3\n")).toBe("ready");
    for(const bad of ["1.19.0","2.2.2","2.2.3-preview","3.0.0","2.5.1\nPRIVATE"])
      expect(authResult("opencode",0,bad)).toBe("unknown");
    expect(authResult("muse",0,'{"isAuthenticated":true}')).toBe("unknown");
    expect(museAcpDisabled({MUSE_EXPERIMENTAL_SDK_ENABLED:"off"})).toBe(true);
    expect(museAcpDisabled({MUSE_EXPERIMENTAL_ACP:"off"})).toBe(true);
    expect(museAcpDisabled({})).toBe(false);
    const profile=openCodeProfile();
    expect(profile.mode).not.toBe(openCodeProfile().mode);
    expect(profile.env.OPENCODE_CONFIG_CONTENT).not.toContain('"allow"');
    const peer={alive:()=>true,close(){},notify(){},call:vi.fn(async()=>({}))};
    for(const who of ["opencode","muse"] as const){
      for (const mode of ["build","full-access","allow-all","never","auto"]) {
        const info={sessionId:"A",configOptions:[{id:"mode",type:"select",currentValue:mode,options:[{value:mode}]}]};
        await expect(configureAcp(peer,info,{who},AbortSignal.timeout(1000),profile.mode)).rejects.toMatchObject({problem:"mode"});
      }
    }
    expect(peer.call).not.toHaveBeenCalled();
  });

  it("keeps all enabled models beyond the first provider and discards private metadata", () => {
    const options=Array.from({length:350},(_,i)=>({value:"example/test-"+i,name:"Example "+i,profile:"PRIVATE"}));
    const data=catalog({configOptions:[{id:"model",type:"select",currentValue:"example/test-349",options}]});
    expect(data.models).toHaveLength(350);
    expect(data.model).toBe("example/test-349");
    expect(JSON.stringify(data)).not.toContain("PRIVATE");
  });

  it("drops sensitive custom provider IDs and never echoes private display names", () => {
    const safe="provider/model@20261215";
    const options=[
      {value:safe,name:"Provider /Users/Private"},
      {value:"sk-"+"a".repeat(35)}, {value:"foo@example.com/model"},
      {value:"https://private/model"}, {value:"C:/Private/model"},
      {value:"provider/../folder"}, {value:"provider/model",name:"sk-"+"b".repeat(25)},
    ];
    const data=catalog({configOptions:[{id:"model",type:"select",currentValue:safe,options}]});
    expect(data.models).toEqual([{id:safe,name:safe},{id:"provider/model",name:"provider/model"}]);
  });

  it("uses only the official allowance shape, including true zero and independent reset windows", () => {
    const now=1_800_000_000_000;
    const allowance={asOfMs:now-5000,window:{usedPercent:100,windowDurationMins:300,resetsAtMs:now+10_000},
      weekly:{usedPercent:0},tier:"PRIVATE"};
    const data={schemaVersion:1,allowance,reason:null};
    expect(museReading(data,now)).toEqual({status:"ready",at:now-5000,limits:[
      {group:"Muse",period:"five",left:0,reset:now+10_000},{group:"Muse",period:"week",left:100},
    ]});
    expect(parseAcpUsage("opencode",data)).toEqual([]);
    expect(parseAcpUsage("muse",{...data,schemaVersion:9})).toEqual([]);
    expect(museReading({...data,reason:"api_key"})).toMatchObject({status:"api",limits:[]});
    for (const bucket of [{usedPercent:101},{usedPercent:-1},{usedPercent:"5"},{usedPercent:9,resetsAtMs:42},
      {usedPercent:10,windowDurationMins:0},{usedPercent:NaN}]) {
      expect(parseAcpUsage("muse",{...data,allowance:{window:bucket}})).toEqual([]);
    }
    expect(museReading({...data,allowance:null,reason:"server_sent_no_usage"})).toMatchObject({status:"unknown",limits:[]});
  });

  it("requires a model for these native clients and keeps the model, grant and mode inside the approved schema", () => {
    const body={text:"Adelante",clientMsgId:"one"};
    for(const who of ["opencode","muse"] as const) {
      const acp={who,grant:"a".repeat(43)};
      expect(inputBodySchema.safeParse({...body,acp}).success).toBe(false);
      const chosen={...acp,model:models[who],level:"high"};
      expect(inputBodySchema.safeParse({...body,acp:chosen}).success).toBe(true);
      for(const extra of [{model:"--override"},{mode:"allow-all"},{command:"other"},{token:"PRIVATE"}])
        expect(inputBodySchema.safeParse({...body,acp:{...chosen,...extra}}).success).toBe(false);
      expect(inputBodySchema.safeParse({...body,acp:chosen,agent:"codex"}).success).toBe(false);
    }
  });
});

// A disposable, executable ACP peer. No real provider, browser, network or project involved.
const double=readFileSync(new URL("./fixtures/local-acp-client.cjs",import.meta.url),"utf8");

describe.skipIf(process.platform==="win32")("native CLI doubles in isolated homes",()=>{
  let home:string,root:string;
  const setScenario=(value:string)=>writeFile(join(home,"scenario"),value);
  const calls=()=>readFile(join(home,"calls"),"utf8");
  beforeEach(async()=>{
    home=await realpath(await mkdtemp(join(tmpdir(),"freevibe clientes ")));
    root=join(home,"Mi pista");
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    vi.stubEnv("FREEVIBE_HOME",join(home,"fv"));
    vi.stubEnv("MUSE_EXPERIMENTAL_SDK_ENABLED",undefined);
    vi.stubEnv("MUSE_EXPERIMENTAL_ACP",undefined);
    for(const key of ["META_API_KEY","OPENAI_API_KEY","OPENCODE_CONFIG"])vi.stubEnv(key,"PRIVATE");
    await mkdir(root);
    await writeFile(join(home,"calls"),"");
    await setScenario("ok");
    for (const who of ["opencode","muse"] as const) {
      const dir=join(home,who==="muse"?".local":".opencode","bin");
      await mkdir(dir,{recursive:true});
      const file=join(dir,who==="muse"?"muse-bin-1.4.23-R2501.1":"opencode");
      if(who==="muse")await writeFile(join(dir,".muse-version"),"1.4.23-R2501.1\n");
      await writeFile(file,double,{mode:0o700});
      // Refuse to run if detection unexpectedly found a real client on the host.
      expect(await acpPath(who,root)).toBe(file);
    }
  });
  afterEach(async()=>{
    vi.unstubAllEnvs();
    if(home)await rm(home,{recursive:true,force:true});
  });
  const selected=(who:Client)=>({who,model:models[who],level:"high"});

  it("only probes on demand and never opens hidden login, even if a separate API key takes precedence",async()=>{
    for(const who of ["muse","opencode"] as const){
      expect((await readAcpUsage(who,enabled,true)).limits).toEqual([]);
      expect((await readAcpUsage(who,async()=>false)).status).toBe("disabled");
      expect(await acpLogin(who,root)).toBe("unknown");
    }
    expect(await calls()).toBe("");
    expect((await readAcpUsage("muse",enabled)).limits).toEqual([
      {period:"five",group:"Muse",left:65},{period:"week",group:"Muse",left:46},
    ]);
    await setScenario("signed-out");
    expect(await acpAccess("muse",root)).toBe("signed-out");
    await setScenario("api");
    expect(await acpAccess("muse",root)).toBe("api");
    await expect(acpTurn({...selected("muse"),enabled},root,"test",AbortSignal.timeout(3000),actions)).rejects.toMatchObject({problem:"access"});
    await setScenario("legacy");
    expect(await acpAccess("opencode",root)).toBe("unknown");
    expect(await calls()).not.toMatch(/project|prompt|catalog/u);
  });

  it("ignores either client symlinked into the project or an untrusted version marker",async()=>{
    const launch=join(home,".opencode","bin","opencode");
    const fake=join(root,"fake");
    await writeFile(fake,double,{mode:0o700});
    await rm(launch);
    await symlink(fake,launch);
    expect(await acpPath("opencode",root)).not.toBe(fake);
    await writeFile(join(home,".local","bin",".muse-version"),"../../fake");
    expect(await acpPath("muse",root)).not.toBe(fake);
    expect(await calls()).toBe("");
  });

  function routes() {
    const pid="a".repeat(16);
    const project={pid,root,chatOnly:false,session:{sessionId:()=>"chat",service:{
      sandbox:{current:()=>undefined},snapshot:()=>({mode:"ask"})}}};
    const services={
      auth:{hasLiveSession:()=>true},features:async()=>({webShell:true}),
      hub:{live:()=>project,project:async()=>project},
    };
    const context=(key="owner")=>({services,params:[pid],session:{key}} as unknown as RouteContext);
    const post=async<T>(body:unknown,owner="owner")=>{
      let output="";
      const res=Object.assign(new EventEmitter(),{writeHead:()=>undefined,end:(s:string)=>{output=s;}});
      await acpAction({...context(owner),body,res} as unknown as RouteContext);
      return (JSON.parse(output) as {data:T}).data;
    };
    return {project,live:project as unknown as LiveProject,post,context};
  }

  it("binds grants to owner, chat and live context, even when disconnect arrives after a switch",async()=>{
    const {post,context,live,project}=routes();
    const choice=selected("opencode");
    const use=(id:string)=>({action:"use",confirm:true,sessionId:id,...choice});
    const leave={action:"leave",who:choice.who};
    let active="first";
    project.session.sessionId=()=>active;
    const first={...choice,...await post<{grant:string}>(use(active))};
    const a=await acpPlan(context(),live,first);
    active="second";
    expect(await a.enabled()).toBe(false);
    await expect(post(use("first"))).rejects.toThrow();
    await expect(acpPlan(context(),live,first)).rejects.toThrow();
    const second={...choice,...await post<{grant:string}>(use(active))};
    const b=await acpPlan(context(),live,second);
    active="first";
    expect(await a.enabled()).toBe(true);
    await post({...leave,sessionId:"second"});
    expect(await a.enabled()).toBe(true);
    const replacement={...choice,...await post<{grant:string}>(use(active))};
    const current=await acpPlan(context(),live,replacement);
    await post({...leave,sessionId:active,grant:first.grant});
    expect(await a.enabled()).toBe(false);
    expect(await current.enabled()).toBe(true);
    active="second";
    await post({...leave,sessionId:"first",grant:replacement.grant},"other");
    active="first";
    expect(await current.enabled()).toBe(true);
    active="second";
    await post({...leave,sessionId:"first",grant:replacement.grant});
    expect(await b.enabled()).toBe(true);
    active="first";
    expect(await current.enabled()).toBe(false);
    active="second";
    project.session={...project.session};
    expect(await b.enabled()).toBe(false);
    await expect(acpPlan(context(),live,second)).rejects.toThrow();
    expect(await calls()).toBe("");
  });

  it("explains an absent Muse allowance without replaying login, sending work or exposing account hints",async()=>{
    const {post}=routes();
    const check=()=>post({action:"status",who:"muse"});
    for (const reason of ["no_allowance","server_sent_no_usage"]) {
      await setScenario(reason);
      const report=await readAcpUsage("muse",enabled);
      expect(report).toMatchObject({status:"unknown",issue:reason,limits:[]});
      expect(JSON.stringify(report)).not.toContain("PRIVATE");
      await expect(check()).rejects.toMatchObject({text:{en:expect.stringMatching(/allowance/u)}});
    }
    vi.stubEnv("MUSE_EXPERIMENTAL_ACP","off");
    await expect(check()).rejects.toMatchObject({text:{en:expect.stringMatching(/disabled/u)}});
    expect(await calls()).toBe("usage\n".repeat(4));
  });

  it("counts a permitted Muse workspace write only after a disk check, never from a claim in the answer",async()=>{
    const ask=vi.fn(actions.ask);
    for (const scenario of ["claim-only","native-write"]) {
      await setScenario(scenario);
      const before=await snapshot(root);
      const events:string[]=[];
      const tracker=workTracker("muse",clean,v=>events.push(JSON.stringify(v)),models.muse);
      const answer=await acpTurn({...selected("muse"),enabled,work:tracker.cli},root,"test",
        AbortSignal.timeout(5000),{...actions,ask});
      expect(answer.text).toContain("Guardado");
      expect(answer.usage).toBeUndefined();
      expect(tracker.snapshot().files).toBe(0);
      const {records,partial}=await collectNativeChanges(before,clean);
      tracker.observed(records.map(record=>record.path),partial);
      const result=tracker.close(false,"done");
      expect(result.files).toBe(scenario==="native-write"?1:0);
      if (scenario==="native-write") {
        expect(result.recentFiles).toEqual(["pista.txt"]);
        expect(result.nodes).toMatchObject([{state:"done",kind:"write",source:"acp",title:"pista.txt"}]);
      }
      expect(events.join("")).not.toMatch(/PRIVATE|permission|allowed|declined/u);
    }
    expect(ask).not.toHaveBeenCalled();
  });

  for(const who of ["opencode","muse"] as const) {
    it(who+" checks the catalog in isolation, binds consent to one chat and streams only the approved task",async()=>{
      const {post,context,live,project}=routes();
      const choice=selected(who);
      const use={action:"use",confirm:true,sessionId:"chat",...choice};
      expect(await post({action:"status",who})).toEqual({status:"ready"});
      await expect(post({action:"login",who,confirm:true})).rejects.toThrow();
      const listing=await post<AcpOptions>({action:"models",who,model:choice.model});
      expect(listing.model).toBe(choice.model);
      expect(listing.levels.map(l=>l.id)).toEqual(["default","high"]);
      expect(JSON.stringify(listing)).not.toContain("PRIVATE");
      await expect(post({...use,model:undefined,level:undefined})).rejects.toThrow();
      await expect(post({...use,confirm:false})).rejects.toThrow();
      await expect(post({...use,mode:"allow-all"})).rejects.toThrow();
      const {grant}=await post<{grant:string}>(use);
      expect(await calls()).toContain("catalog");
      expect((await calls()).includes("closed-unused")).toBe(who==="opencode");
      expect(await calls()).not.toContain("prompt");
      const selection={...choice,grant};
      const plan=await acpPlan(context(),live,selection);
      await expect(acpPlan(context("other"),live,selection)).rejects.toThrow();
      await expect(acpPlan(context(),live,{...selection,level:"low"})).rejects.toThrow();
      const work:Record<string,unknown>[]=[];
      const permissions:PermissionRequest[]=[];
      const host={askPermission:async (req:PermissionRequest)=>{permissions.push(req);return {kind:"allow"};}} as unknown as AgentHost;
      const transport=acpTransport({...plan,work:event=>work.push(event)},root,clean,true,host);
      const events:ChatEvent[]=[];
      const message={role:"user" as const,content:"Guarda la primera pista libre"};
      const request={model:choice.model,messages:[message],stream:true};
      for await(const e of transport.send(request,AbortSignal.timeout(6000)))events.push(e);
      expect(events.at(-1)).toMatchObject({type:"finish",reason:"stop",text:"Consultando.\nGuardado",usage:{prompt:123,completion:24}});
      expect(permissions).toHaveLength(1);
      expect(permissions[0]).toMatchObject({protocol:"acp",requestedBy:{provider:who,model:choice.model},
        arguments:JSON.stringify({path:"pista.txt",content:"19:00 libre"})});
      expect(work.map(e=>e.type)).toEqual(["request-start","message","acp-tool","permission","allowed","acp-tool","message"]);
      expect(JSON.stringify({work,events,permissions})).not.toMatch(/PRIVATE|agent_thought/u);
      expect(await readFile(join(root,"pista.txt"),"utf8")).toBe("19:00 libre");
      const usageDir=freevibePaths().usageDir;
      await recordClient(who,undefined,usageDir);
      const current=await activity(1,usageDir);
      expect(current.data[who]).toMatchObject({reports:1,unmetered:1,input:123,output:24,priced:0});
      expect(current.data.gateway.reports).toBe(0);
      expect(await calls()).toMatch(/project\nprompt\nonce\n$/u);
      project.root=join(home,"Freevibe-A-"+"a".repeat(24));
      await expect(post(use)).rejects.toThrow();
      await expect(acpPlan(context(),live,selection)).rejects.toThrow();
      expect(await plan.enabled()).toBe(false);
      project.root=root;
      await post({action:"leave",who});
      expect(await plan.enabled()).toBe(false);
      expect((await calls()).split("prompt").length).toBe(2);
    });

    it(who+" stops on unsafe modes, wrong model, unsupported effort or unconfirmed model switch",async()=>{
      const plan={...selected(who),enabled};
      const send=(change:Partial<typeof plan>={})=>acpTurn({...plan,...change},root,"test",AbortSignal.timeout(5000),actions);
      await expect(send({model:undefined})).rejects.toMatchObject({problem:"model"});
      await expect(send({model:"missing"})).rejects.toMatchObject({problem:"model"});
      await expect(send({level:"impossible"})).rejects.toMatchObject({problem:"model"});
      await setScenario("ignored");
      await expect(send()).rejects.toMatchObject({problem:"model"});
      await setScenario("unsafe");
      await expect(send()).rejects.toMatchObject({problem:"mode"});
      expect(await calls()).not.toContain("prompt");
      if(who==="opencode")expect((await calls()).match(/closed-unused/gu)).toHaveLength(4);
    });

    it(who+" denies a permission, cancels while waiting and reports expired access without retrying",async()=>{
      const plan={...selected(who),enabled};
      const abort=new AbortController();
      const send=(next=actions)=>acpTurn(plan,root,"test",abort.signal,next);
      expect((await send()).text).toContain("Denegado");
      await setScenario("expired");
      await expect(send()).rejects.toMatchObject({problem:"access"});
      await setScenario("ok");
      await expect(send({...actions,ask:async()=>{abort.abort();return {kind:"deny" as const};}})).rejects.toThrow();
      await expect(readFile(join(root,"pista.txt"))).rejects.toMatchObject({code:"ENOENT"});
      expect((await calls()).match(/prompt/gu)).toHaveLength(3);
      expect(await calls()).not.toContain("once");
    });
  }
});
