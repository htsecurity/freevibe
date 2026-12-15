import {describe,expect,it} from "vitest";
import type {ChatRequest} from "../src/agent/types.js";
import {projectPacket,projectReply,projectTransport} from "../src/direct/project-agent.js";

const request:ChatRequest={model:"account/claude",stream:true,sessionId:"PRIVATE_SESSION",
  tools:[{type:"function",function:{name:"read_file",description:"read",parameters:{}}}],
  messages:[{role:"system",content:"safe"},{role:"user",content:"read SECRET"},
    {role:"assistant",content:null,reasoning_details:"PRIVATE_THOUGHT",extra_content:"PRIVATE_METADATA",freevibe_origin:"PRIVATE_ORIGIN",
      tool_calls:[{id:"t1",type:"function",function:{name:"read_file",arguments:JSON.stringify({path:"SECRET"})}}]},
    {role:"tool",tool_call_id:"t1",content:"SECRET"}]};
describe("project account boundary",()=>{
  it("keeps tool results and strips model-specific private fields and secrets",()=>{
    const packet=projectPacket(request,v=>v.replaceAll("SECRET","[hidden]"));
    expect(packet).not.toMatch(/PRIVATE|SECRET/u);
    expect(packet).toContain('"tool_call_id":"t1"');
    expect(packet.match(/\[hidden\]/gu)).toHaveLength(3);
  });
  it("allows only an explicit public update with a valid tool, separate from the answer and tool input",()=>{
    const command={tool:"read_file",args:{path:"lista.ts"},update:"Voy a revisar la lista."};
    const result=projectReply(JSON.stringify(command),request);
    expect(result).toMatchObject({publicUpdate:command.update,text:"",reason:"tool_calls"});
    const call=result?.toolCalls[0];
    if(!call)throw Error("Expected a tool call alongside the public update");
    expect(JSON.parse(call.args)).toEqual(command.args);
    for(const bad of [{...command,thinking:"hidden"},{...command,update:"a".repeat(601)},{...command,tool:"unknown"},
      {update:"empty"},{answer:"Done",update:"A"}])expect(projectReply(JSON.stringify(bad),request)).toBeUndefined();
  });
  it("can request exactly one registered tool or a final answer",()=>{
    const parsed=projectReply('```json\n{"tool":"read_file","args":{"path":"a.txt"}}\n```',request);
    expect(parsed?.reason).toBe("tool_calls");
    expect(parsed?.toolCalls).toMatchObject([{name:"read_file",args:'{"path":"a.txt"}'}]);
    expect(projectReply('{"answer":"Hecho"}',request)?.text).toBe("Hecho");
    for(const text of ['{"tool":"run_command","args":{}}','{"tool":"read_file","args":[]}',
      '{"answer":"OK","tool":"read_file","args":{}}','{"answer":""}','{"answer":"x"}{}','bad output']){
      expect(projectReply(text,request)).toBeUndefined();
    }
  });
  it("does not start a disabled, cancelled or oversized account request",async()=>{
    for(const [cancel,huge] of [[false,false],[true,false],[false,true]] as const){
      let checks=0;
      const client=projectTransport({who:"codex",enabled:async()=>{checks++;return false;}},".",x=>x,true);
      const events=[];
      for await(const e of client.send(huge?{...request,messages:[{role:"user",content:"x".repeat(250000)}]}:request,cancel?AbortSignal.abort():new AbortController().signal))events.push(e);
      expect(checks).toBe(cancel||huge?0:1);
      expect(events).toMatchObject([{type:"error",error:{kind:cancel?"aborted":"http"}}]);
    }
  });
});

import {grantNative,hasNativeGrant,nativeArgs} from "../src/direct/project-permissions.js";
import {nativePacket} from "../src/direct/project-agent.js";
import {agentAccessSchema,inputBodySchema} from "../src/web/schemas.js";
import {answers} from "../src/direct/events.js";

describe("project permission isolation",()=>{
  it("only accepts matching permissions, client and consent",()=>{
    const body={agent:"claude",clientMsgId:"n",text:"change"};
    const grant="x".repeat(43);
    expect(inputBodySchema.safeParse({...body,permission:"full-access",grant}).success).toBe(true);
    expect(inputBodySchema.safeParse({...body,permission:"auto-edit"}).success).toBe(true);
    for (const bad of [{permission:"full-access"},{permission:"workspace",grant},{permission:"plan",grant},{grant},
      {agent:"codex",permission:"dont-ask",grant},{agent:undefined,permission:"auto-edit"},{permission:"--yolo"},{args:[]}]){
      expect(inputBodySchema.safeParse({...body,...bad}).success).toBe(false);
    }
    const consent={agent:"codex",permission:"full-access",sessionId:"s",confirm:true};
    expect(agentAccessSchema.safeParse(consent).success).toBe(true);
    expect(agentAccessSchema.safeParse({...consent,confirm:false}).success).toBe(false);
    expect(agentAccessSchema.safeParse({...consent,permission:"claude-auto"}).success).toBe(false);
  });
  it("a full grant never crosses agent, mode, project, conversation or browser session",()=>{
    const project={};
    const token=grantNative(project,"owner","chat","codex","full-access");
    expect(hasNativeGrant(project,"owner","chat","codex","full-access",token)).toBe(true);
    expect(hasNativeGrant({},"owner","chat","codex","full-access",token)).toBe(false);
    expect(hasNativeGrant(project,"other","chat","codex","full-access",token)).toBe(false);
    expect(hasNativeGrant(project,"owner","chat2","codex","full-access",token)).toBe(false);
    expect(hasNativeGrant(project,"owner","chat","claude","full-access",token)).toBe(false);
    expect(hasNativeGrant(project,"owner","chat","codex","workspace",token)).toBe(false);
    expect(hasNativeGrant(project,"owner","chat","codex","full-access","z".repeat(43))).toBe(false);
  });
  it("uses native flags only for explicit modes and never upgrades a restricted one",()=>{
    expect(nativeArgs("claude","full-access")).toContain("bypassPermissions");
    expect(nativeArgs("codex","full-access")).toEqual(expect.arrayContaining(["danger-full-access",'approval_policy="never"']));
    expect(nativeArgs("claude","claude-auto")).toContain("auto");
    expect(nativeArgs("claude","dont-ask")).toContain("dontAsk");
    expect(nativeArgs("codex","workspace")).toContain("workspace-write");
    expect(nativeArgs("codex","review")).toContain("--approve-for-me");
    for(const mode of ["workspace","review"] as const){
      expect(nativeArgs("codex",mode)).not.toContain("danger-full-access");
      expect(()=>nativeArgs("claude",mode)).toThrow();
    }
    for(const mode of ["claude-auto","dont-ask"] as const){
      expect(nativeArgs("claude",mode)).not.toContain("bypassPermissions");
      expect(()=>nativeArgs("codex",mode)).toThrow();
    }
  });
  it("native prompts drop tool output and system protocol, and redact history",()=>{
    const packet=nativePacket({...request,messages:[...request.messages,{role:"user",content:"my task"}]},s=>s.replaceAll("SECRET","***"));
    expect(packet).not.toMatch(/SECRET|PRIVATE|tool_call|read_file|safe/u);
    expect(packet).toContain('"task":"my task"');
    expect(packet).toContain("read ***");
  });
  it("native event parsing permits tool activity only on the separate native path",()=>{
    for(const native of [true,false]){
      const reader=answers("codex",()=>{},native);
      reader.add('{"type":"item.completed","item":{"type":"command_execution","aggregated_output":"PRIVATE"}}\n');
      reader.add('{"type":"item.completed","item":{"type":"agent_message","text":"Ready"}}\n{"type":"turn.completed"}\n');
      expect(reader.finish()?.text).toBe(native?"Ready":undefined);
    }
  });
});

import {parseModels,selectedModel} from "../src/direct/project-models.js";
import {withModel} from "../src/direct/model-types.js";

describe("project model selection",()=>{
  it("keeps public fields only and binds capabilities to a single model",()=>{
    const models=parseModels("codex",[{model:"gpt-test",displayName:"GPT Test",isDefault:true,metadata:"PRIVATE",
      supportedReasoningEfforts:[{reasoningEffort:"low"},{reasoningEffort:"persistent"},{reasoningEffort:"--flag"}],
      serviceTiers:[{id:"ultrafast"},{id:"priority"},{id:"unknown"}]},{model:"hidden",hidden:true},{model:"--config"},{model:"gpt-test"}]);
    expect(models).toEqual([{id:"gpt-test",label:"GPT Test",recommended:true,auto:true,levels:["low","persistent"],speeds:["priority","ultrafast"]}]);
    expect(selectedModel(models,{id:"gpt-test",effort:"persistent",speed:"priority"},false)).toBe(models[0]);
    expect(selectedModel(models,{id:"gpt-test",effort:"max"},false)).toBeUndefined();
    expect(selectedModel(models,{id:"hidden"},false)).toBeUndefined();
    expect(selectedModel(models,{id:"claude-fast"},false)).toBeUndefined();
  });
  it("resolves Claude aliases without adding unsupported settings or auto mode",()=>{
    const models=parseModels("claude",[{value:"default",resolvedModel:"claude-a"},{value:"opus",resolvedModel:"claude-a",supportsFastMode:true,
      supportedEffortLevels:["medium","high","high"]},{value:"old",supportsEffort:false,supportedEffortLevels:["low"]}]);
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({id:"claude-a",recommended:true,levels:["medium","high"],speeds:["priority"]});
    expect(models[1]).toMatchObject({levels:[],speeds:[]});
    expect(selectedModel(models,{id:"claude-a",effort:"high"},true)).toBeUndefined();
    expect(selectedModel(models,{id:"old",speed:"priority"},false)).toBeUndefined();
  });
  it("passes a validated model, effort and optional speed to the client without changing permissions",()=>{
    expect(withModel("codex",["exec","-"],{id:"gpt-test",effort:"persistent",speed:"priority"}))
      .toEqual(["exec","--model","gpt-test","-c",'model_reasoning_effort="persistent"',"-c",'service_tier="priority"',"-"]);
    expect(withModel("claude",["-p"],{id:"claude-a",effort:"max",speed:"priority"}))
      .toEqual(["-p","--model","claude-a","--effort","max","--settings",'{"fastMode":true}']);
    expect(withModel("codex",["exec","-"])).toEqual(["exec","-"]);
    expect(()=>withModel("claude",[],{id:"claude-a",speed:"ultrafast"})).toThrow();
    expect(()=>withModel("codex",[],{id:"--config"})).toThrow();
  });
  it("rejects arguments and settings injected through the task body",()=>{
    const body={agent:"codex",text:"test",clientMsgId:"n"};
    for(const model of [{id:"--settings"},{id:"a",effort:"extreme"},{id:"a",speed:"custom"},{id:"a",args:[]},{id:"a",settings:{}}]){
      expect(inputBodySchema.safeParse({...body,model}).success).toBe(false);
    }
    expect(inputBodySchema.safeParse({...body,agent:undefined,model:{id:"a"}}).success).toBe(false);
    expect(inputBodySchema.safeParse({...body,model:{id:"gpt-test",speed:"ultrafast",effort:"ultra"}}).success).toBe(true);
  });
});
