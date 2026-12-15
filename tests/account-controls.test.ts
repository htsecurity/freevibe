import {describe,it,expect,vi} from "vitest";
import {catalog,configureAcp} from "../src/direct/acp-models.js";
import {permission} from "../src/direct/acp-session.js";
import {parseAcpUsage} from "../src/direct/acp-usage.js";
import {claudeChoices,selectedModel} from "../src/direct/project-models.js";
import {withModel} from "../src/direct/model-types.js";
import {orchestrationReceipt} from "../src/direct/project-agent.js";
import {workTracker} from "../src/direct/work.js";
import {answers} from "../src/direct/events.js";
import {inputBodySchema} from "../src/web/schemas.js";
import type {Peer, Payload} from "../src/addons/stdio.js";
import {modelTitle,workOf} from "../web/project/work-model.js";

const signal=()=>AbortSignal.timeout(3000);
const select=(id:string,currentValue:string,...options:string[])=>({id,type:"select",currentValue,options:options.map(value=>({value,name:value}))});
const makePeer=(send:Peer["call"]):Peer=>({call:send,close(){},notify(){},alive:()=>true});
const google="gemini-4-neon",other="gemini-4-hydrogen";
const state=(model=google,level="low",mode="ask")=>({sessionId:"test",configOptions:[
 select("model",model,google,other),
 select("mode",mode,"ask","full-access"),
 select("thought_level",level,"low",model===google?"medium":"high"),
]});
const session={who:"agy" as const,enabled:async()=>true};
const open={kind:"allow_once",optionId:"111"},no={kind:"reject_once",optionId:"222"};
const request:Payload={toolCall:{title:"Guardar",rawInput:{Content:"Pista",Path:"horario.html"}},options:[no,open]};
const cancelled={outcome:{outcome:"cancelled"}};
const denied={outcome:{outcome:"selected",optionId:"222"}};
const allow={outcome:{outcome:"selected",optionId:"111"}};
const ask=vi.fn(async()=>({kind:"allow" as const}));
const actions={ask,redact:(v:string)=>v.replace("EXAMPLE_SECRET","***"),emit:vi.fn()};
describe("official client sessions",()=>{
 it("selects only the advertised model and level, then reduces permissions",async()=>{
  const keys:string[]=[];
  const mock=makePeer(async(m,p)=>{
    expect(m).toBe("session/set_config_option");
    expect(p.sessionId).toBe("test");
    keys.push(String(p.configId));
    return state(other,p.configId==="model"?"low":"high",p.configId==="mode"?"ask":"full-access");
  });
  const result=await configureAcp(mock,state(google,"low","full-access"),{model:other,level:"high"},signal());
  expect(keys).toEqual(["model","thought_level","mode"]);
  expect(result).toMatchObject({model:other,level:"high"});
  expect(JSON.stringify(result)).not.toMatch(/full-access|sessionId|ask/u);
 });
 it("refuses models that disappear, invalid effort and unconfirmed changes",async()=>{
   const p=makePeer(async()=>state());
   for(const picked of [{model:"--argument"},{model:other},{model:google,level:"high"}]){
    await expect(configureAcp(p,state(),picked,signal())).rejects.toMatchObject({problem:"model"});
   }
   await expect(configureAcp(makePeer(async()=>({})),state(google,"low","full-access"),{},signal())).rejects.toMatchObject({problem:"mode"});
   await expect(configureAcp(p,{sessionId:"id",configOptions:[select("mode","bypassPermissions","bypassPermissions")]},{},signal())).rejects.toMatchObject({problem:"mode"});
 });
 it("uses the current model from an older catalog, discarding opaque metadata and unsafe ids",()=>{
   const output=catalog({models:{currentModelId:"grok-4.7",availableModels:[{modelId:"grok-4.7",name:"Grok 4.7",account:"SECRET"},{modelId:"-c"},{modelId:"grok-4.7"}]}});
   expect(output).toEqual({model:"grok-4.7",models:[{id:"grok-4.7",name:"Grok 4.7"}],levels:[]});
 });
 it("forwards the exact arguments only to the scoped, one-time approval",async()=>{
  ask.mockClear();
  expect(await permission(session,request,actions,()=>true)).toEqual(allow);
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({protocol:"acp",kind:"mcp",arguments:JSON.stringify({Content:"Pista",Path:"horario.html"})}));
  expect(await permission(session,request,{...actions,ask:async()=>({kind:"allow-session"})},()=>true)).toEqual(denied);
  let live=true;
  const closed=await permission(session,request,{...actions,ask:async()=>{live=false;return {kind:"allow"};}},()=>live);
  expect(closed).toEqual(denied);
 });
 it("blocks opaque, ambiguous, expired, secret and overlong operations before showing a card",async()=>{
  ask.mockClear();
  for(const rawInput of [undefined,{},[],{a:"x".repeat(8193)},{token:"fixture"},{b:[{msg:"EXAMPLE_SECRET"}]}]){
   expect(await permission(session,{...request,toolCall:{title:"Guardar",rawInput}},actions,()=>true)).toEqual(denied);
  }
  for(const options of [[],[open,open,no],[no,{...open,kind:"allow_always"}],[open,{...no,optionId:open.optionId}]]){
    expect(await permission(session,{...request,options},actions,()=>true)).toEqual(cancelled);
  }
  expect(await permission(session,request,actions,()=>false)).toEqual(cancelled);
  expect(ask).not.toHaveBeenCalled();
 });
 it("consumes real provider fields only and retains true zero separately from no data",()=>{
  expect(parseAcpUsage("grok",{status:"ok",usedPercent:36.5,period:"weekly",account:"SECRET"})).toEqual([{period:"week",left:63.5,group:"Grok",reset:undefined}]);
  expect(parseAcpUsage("grok",{status:"ok",usedPercent:100})[0]?.left).toBe(0);
  for(const v of [-1,NaN,null,undefined,101,"50"])expect(parseAcpUsage("grok",{status:"ok",usedPercent:v})).toEqual([]);
  const google=parseAcpUsage("agy",{status:"SUCCESS",command:{name:"usage",data:{groups:[{name:"Gemini (private)",buckets:[{window:"5h",remaining_fraction:.75},{window:"weekly",remaining_count:20},{window:"day",remaining_fraction:5}]}]}}});
  expect(google).toEqual([{group:"Gemini",period:"five",left:75,reset:undefined},{group:"Gemini",period:"week",count:20,reset:undefined}]);
 });
});
const sonnet="claude-sonnet-5-5",opus="claude-opus-5-5";
const models=[sonnet,opus,"claude-fable-5-2"].map(value=>({value,supportedEffortLevels:["medium","xhigh"]}));
const detail={claude_code_version:"2.1.337",models,commands:[{name:"advisor"},{name:"workflow-authoring"}]};
describe("Claude Advisor and Ultracode",()=>{
 it("accepts only supported advisors also present in the account's live catalog",()=>{
   const list=claudeChoices(detail);
   const pick={id:sonnet,advisor:opus,effort:"medium" as const,ultracode:"session" as const};
   expect(selectedModel(list,pick,false)).toBe(list[0]);
   for(const catalog of [claudeChoices({...detail,commands:[]}),claudeChoices({...detail,models:models.slice(0,1)})])expect(selectedModel(catalog,pick,false)).toBeUndefined();
   for(const advisor of [sonnet,"claude-fable-5-2","--argument","opus"]){
     expect(selectedModel(list,{...pick,advisor},false)).toBeUndefined();
     expect(()=>withModel("claude",[],{...pick,advisor})).toThrow();
   }
   expect(()=>withModel("codex",["exec","-"],pick)).toThrow();
   expect(inputBodySchema.safeParse({text:"Hi",clientMsgId:"123",agent:"codex",model:{id:"codex",advisor:opus}}).success).toBe(false);
   const flags=withModel("claude",["--tools",""],pick);
   expect(flags.slice(flags.indexOf("--advisor"),flags.indexOf("--advisor")+2)).toEqual(["--advisor",opus]);
   expect(flags).toContain("Workflow");
   expect(flags).not.toContain("bypassPermissions");
 });
 it("distinguishes availability from use, never renders private blocks and handles typed encrypted results",()=>{
   const log=workTracker("claude",t=>t,()=>{},sonnet);
   log.cli({type:"confirmed-mode",mode:"advisor",id:opus});
   expect(log.snapshot().nodes).toHaveLength(0);
   const collector=answers("claude",()=>{},false,log.cli);
   const feed=(...content:unknown[])=>collector.add(JSON.stringify({type:"assistant",message:{content}})+"\n");
   feed({type:"text",text:"advisor"},{type:"thinking",thinking:"SECRET"});
   expect(log.snapshot().nodes).toHaveLength(0);
   feed({type:"server_tool_use",name:"advisor",id:"srvtoolu_123",input:{text:"SECRET"}});
   expect(log.snapshot().nodes[0]).toMatchObject({kind:"advisor",state:"running",title:"Opus 5.5"});
   feed({type:"advisor_tool_result",tool_use_id:"srvtoolu_123",content:{type:"advisor_redacted_result",encrypted_content:"SECRET"}});
   const closed=log.close(false,"done");
   expect(workOf(closed)?.nodes[0]?.state).toBe("done");
   expect(modelTitle(closed)).toBe("Claude Sonnet 5.5");
   expect(JSON.stringify(closed)).not.toMatch(/SECRET|srvtoolu_/u);
 });
 it("relays only confirmed orchestration counts across CLI invocations within the same turn",()=>{
  const work=workTracker("claude",t=>t,()=>{});
  work.cli({type:"confirmed-mode",mode:"ultracode"});
  expect(orchestrationReceipt(work.snapshot())).toBe("");
  work.cli({type:"system",subtype:"task_started",task_type:"local_workflow",task_id:"x"});
  work.cli({type:"workflow-record",key:"A",state:"running",label:"PRIVATE"});
  work.cli({type:"workflow-record",key:"B",state:"running",label:"HOURS"});
  work.cli({type:"workflow-record",key:"A",state:"done",result:"Ocupada"});
  work.cli({type:"workflow-record",key:"B",state:"error"});
  const receipt=orchestrationReceipt(work.snapshot());
  expect(receipt).toContain('"agentsStarted":2,"agentsCompleted":1');
  expect(receipt).not.toMatch(/PRIVATE|HOURS|Ocupada/u);
  expect(orchestrationReceipt(work.close(false,"done"))).toBe("");
 });
 it("keeps the previous CLI effort mapping separate from the current switch",()=>{
   const old=claudeChoices({...detail,claude_code_version:"2.1.203"});
   expect(old[0]?.workflow).toBe("xhigh");
   expect(selectedModel(old,{id:sonnet,effort:"medium",ultracode:"xhigh"},false)).toBeUndefined();
   expect(withModel("claude",[],{id:sonnet,effort:"xhigh",ultracode:"xhigh"})).toContain("ultracode");
   expect(claudeChoices({...detail,claude_code_version:"2.1.201"})[0]?.workflow).toBe("upgrade");
 });
});
