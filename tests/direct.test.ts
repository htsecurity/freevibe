import {describe,expect,it,vi} from "vitest";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdir,mkdtemp,readdir,readFile,realpath,rm,writeFile} from "node:fs/promises";
import {activity} from "../src/direct/usage.js";
import {fakeReview} from "./e2e/reviewer-events.js";
import {accessFrom,answers} from "../src/direct/events.js";
import {account,chatArgs,loginArgs,statusArgs} from "../src/direct/client.js";
import {clientEnv,reviewerPath,reviewSnapshot} from "../src/guardian/reviewer.js";
import {prepare,result,type Input} from "../src/direct/brief.js";
import {parseHash,routeHash} from "../web/route-parse.js";
import {jobOf,statusOf} from "../web/direct/wire.js";

const input:Input={lang:"es",text:"Crea una función",mode:"ask",context:[]};
const plain=(s:string)=>s;
const redact=(s:string)=>s.replaceAll("PRIVATE_KEY_HERE","[redacted]");
const ready=JSON.stringify({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty",email:"hidden@example.test"});
const sample={path:"prices.js",source:"const free = price => price >= 50 ? 0 : 4.99;\n",identity:"abc"};

describe("review counts without access to chat history",()=>{
  it.skipIf(process.platform==="win32")("returns only final text and saves just a usage record per successful review",async()=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),"fv reviewer ")));
    try {
      const project=join(root,"project");
      const bin=join(root,".local","bin");
      const home=join(root,"profile");
      await mkdir(project);
      await mkdir(bin,{recursive:true});
      const script=["#!/bin/sh","set -eu",'test -z "$(ls -A)"','name=$(basename "$0")',
        'test "$(cat)" = "PRIVATE_PAYLOAD"',fakeReview].join("\n");
      vi.stubEnv("HOME",root);
      vi.stubEnv("FREEVIBE_HOME",home);
      for(const who of ["codex","claude"] as const){
        const path=join(bin,who);
        await writeFile(path,script,{mode:0o700});
        expect(await reviewerPath(who,project)).toEqual(path);
        expect(await reviewSnapshot(who,project,"PRIVATE_PAYLOAD")).toBe("Revisión simulada de "+who+" <b>OK</b>");
        await expect(reviewSnapshot(who,project,"ignored",AbortSignal.abort())).rejects.toThrow();
        await writeFile(path,"#!/bin/sh\necho 'PRIVATE_INVALID_REPLY'\n");
        await expect(reviewSnapshot(who,project,"PRIVATE_PAYLOAD")).rejects.toThrow();
      }
      const totals=await activity(1);
      expect(totals.data.codex.guardian).toEqual({reports:1,tokens:76,usd:0,priced:0});
      expect(totals.data.claude.guardian).toEqual({reports:1,tokens:76,usd:.017,priced:1});
      const usage=join(home,"usage");
      for(const name of await readdir(usage)){
        const line=await readFile(join(usage,name),"utf8");
        expect(line).not.toMatch(/PRIVATE|PAYLOAD|simulada|<b>|project/u);
      }
    } finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  });
});

describe("only a positive subscription status can start a direct request",()=>{
  it("recognizes CLI sign-in and never returns raw auth status",()=>{
    expect(accessFrom("codex",0,"","Logged in using ChatGPT\n")).toBe("ready");
    expect(accessFrom("codex",1,"","Not logged in")).toBe("signed-out");
    expect(accessFrom("codex",0,"Logged in using an API key - sk-test","")).toBe("api");
    expect(accessFrom("codex",0,"Logged in with ChatGPT\nusing API key","")).toBe("api");
    expect(accessFrom("codex",0,"some other login","")).toBe("unknown");
    expect(accessFrom("codex",1,"Logged in with ChatGPT","")).toBe("unknown");
    expect(accessFrom("codex",0,"Logged in using ChatGPT\nsecond line","")).toBe("unknown");
    expect(accessFrom("claude",0,ready,"")).toBe("ready");
    expect(accessFrom("claude",1,'{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}',"")).toBe("signed-out");
  });
  it("rejects ambiguous funding, API and gateway logins",()=>{
    for(const override of [{authMethod:"apiKey"},{apiKeySource:"environment"},{authMethod:"console"},
      {apiProvider:"bedrock"},{apiProvider:"vertex"},{apiProvider:"gateway"}]){
      expect(accessFrom("claude",0,JSON.stringify({...JSON.parse(ready),...override}),"")).toBe("api");
    }
    for(const body of ["",ready+"extra", '{"loggedIn":true}',"[]", "true",ready.replace("claude.ai","other")])
      expect(accessFrom("claude",0,body,"")).toBe("unknown");
    expect(accessFrom("claude",1,ready,"")).not.toBe("ready");
    expect(accessFrom("claude",null,ready,"")).toBe("unknown");
  });
  it("does not pass through arbitrary executables, account or model configuration, or the user's environment",()=>{
    expect(typeof account).toBe("function");
    const keys=Object.keys(clientEnv("/usr/bin/codex"));
    expect(keys.filter(k=>!/^(HOME|USERPROFILE|LANG|NO_COLOR|PATH|SystemRoot|LOCALAPPDATA|APPDATA|TEMP|TMP|CLAUDE_CODE_DISABLE_WORKFLOWS)$/u.test(k))).toEqual([]);
    expect(statusArgs("claude")).toEqual(["--safe-mode","auth","status","--json"]);
    expect(loginArgs("claude")).toEqual(["--safe-mode","auth","login","--claudeai"]);
    expect(loginArgs("codex")).toEqual(["login"]);
    expect(chatArgs("codex")).toEqual(expect.arrayContaining(["--json","--ephemeral","--ignore-user-config","read-only","agents.enabled=false","view_image","hooks","-"]));
    expect(chatArgs("claude")).toEqual(expect.arrayContaining(["--safe-mode","--tools","","--strict-mcp-config","--no-session-persistence","stream-json"]));
  });
});

describe("public output events",()=>{
  it("skips reasoning and streams only counts, accepting split JSON lines",()=>{
    const lengths:number[]=[];
    const parser=answers("codex",n=>lengths.push(n));
    const data=[{type:"thread.started",thread_id:"hidden"},
      {type:"item.completed",item:{type:"reasoning",text:"hidden"}},
      {type:"item.completed",item:{type:"agent_message",phase:"commentary",text:"hidden"}},
      {type:"item.completed",item:{type:"agent_message",text:"Aquí."}},
      {type:"turn.completed",usage:{input_tokens:4,cached_input_tokens:1,output_tokens:2}}].map(e=>JSON.stringify(e)).join("\n");
    for(const ch of data)expect(parser.add(ch)).toBe(true);
    expect(parser.finish()).toEqual({text:"Aquí.",stats:{input:4,cached:1,output:2}});
    expect(lengths).toEqual([5]);
  });
  it("accepts only a final, successful Claude reply",()=>{
    const lengths:number[]=[];
    const parser=answers("claude",n=>lengths.push(n));
    for(const type of ["thinking_delta","text_delta"])
      parser.add(JSON.stringify({type:"stream_event",event:{type:"content_block_delta",delta:{type,text:"partial"}}})+"\n");
    parser.add(JSON.stringify({type:"result",subtype:"success",result:"OK",session_id:"hidden",usage:{input_tokens:74,output_tokens:12}}));
    expect(parser.finish()).toEqual({text:"OK",stats:{input:74,output:12}});
    expect(lengths).toEqual([7]);
    for(const entry of [{subtype:"success",is_error:true},{subtype:"error"},{subtype:"error_max_turns"}]){
      const failure=answers("claude",()=>{});
      failure.add(JSON.stringify({type:"result",result:"unexpected",...entry}));
      expect(failure.finish()).toBeUndefined();
    }
  });
  it("doesn't mistake malformed, failed or unfinished lines for success",()=>{
    for(const entry of ["bad",JSON.stringify({type:"error"}),JSON.stringify({type:"item.completed",item:{type:"file_change"}}),""]){
      const parser=answers("codex",()=>{});
      parser.add('{"type":"item.completed","item":{"type":"agent_message","text":"no"}}\n'+entry+"\n");
      if(entry)parser.add('{"type":"turn.completed"}');
      expect(parser.finish()).toBeUndefined();
    }
    expect(answers("codex",()=>{}).add("f".repeat(640001))).toBe(false);
  });
});

describe("direct requests and handoff",()=>{
  it("a simple prompt is the exact prompt, not project or service state",()=>{
    expect(prepare(input,undefined,plain)).toBe(input.text);
    expect(prepare({...input,review:"A previous answer"},undefined,plain)).toContain("A previous answer");
    expect(prepare({...input,mode:"change"},undefined,plain)).toBeUndefined();
    expect(prepare({...input,mode:"change"},sample,plain)).toContain("prices.js");
    expect(prepare({...input,review:"a"},sample,plain)).toBeUndefined();
  });
  it("never silently includes conversations or partial attachments",()=>{
    const message={question:"A",answer:"B"};
    expect(prepare({...input,context:[message]},undefined,plain)).toContain('"answer":"B"');
    expect(prepare({...input,context:[message,message,message]},undefined,plain)).toBeUndefined();
    for(const value of ["", "A".repeat(5001), "PRIVATE_KEY_HERE","a\u202eb","api_key = x","[redacted]"]){
      expect(prepare({...input,text:value},undefined,redact)).toBeUndefined();
      expect(prepare({...input,context:[{question:"A",answer:value}]},undefined,redact)).toBeUndefined();
    }
  });
  it("keeps downloads inert, detects incomplete files and redacts answers",async()=>{
    const code='<!doctype html><html lang="es"><body><script>window.neverExecuted=true</script></body></html>';
    expect((await result("app",undefined,code,plain))?.artifact?.contents).toBe(code);
    expect((await result("app",undefined,code.slice(0,-10),plain))?.unusable).toBe(true);
    expect((await result("ask",undefined,"PRIVATE_KEY_HERE",redact))?.text).toBe("[redacted]");
    expect(await result("app",undefined,code.replace("window","PRIVATE_KEY_HERE"),redact)).toBeUndefined();
    const solution=await result("change",sample,JSON.stringify({summary:"Check this",edits:[{find:">= 50",replace:"> 50"}]}),plain);
    expect(solution?.artifact?.patch).toContain("--- a/prices.js");
    expect(solution?.artifact?.report.findings.map(f=>f.rule)).toContain("boundary");
    expect(sample.source).toContain(">= 50");
  });
  it("keeps direct links distinct from launcher codes and project paths",()=>{
    for(const hash of ["#/cuentas","#/cuentas/0102030405060708"])expect(routeHash(parseHash(hash).route)).toBe(hash);
    for(const hash of ["#/cuentas/../../","./cuentas/invalid","#/cuentas/0102030405060708/request"])expect(parseHash(hash).route.name).toBe("home");
  });
  it("rejects malformed or mixed messages at the browser boundary",()=>{
    expect(statusOf({codex:"ready",claude:"unverified"})).toBeUndefined();
    expect(statusOf({codex:"ready",claude:"api",extra:"private"})).toEqual({codex:"ready",claude:"api"});
    const d={who:"codex",ticket:"1".repeat(32),phase:"done",chars:0,response:{text:"Hello"}};
    expect(jobOf(d)).toEqual(d);
    for(const bad of [{phase:"working"},{ticket:"42"},{chars:-1},{who:"shell"},{stats:{input:"n/a"}},
      {response:{text:"Hello",artifact:{contents:"x"}}}])expect(jobOf({...d,...bad})).toBeUndefined();
  });
});
