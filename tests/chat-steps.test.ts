import {describe,expect,it} from "vitest";
import {answers} from "../src/direct/events.js";
import {workTracker} from "../src/direct/work.js";
import type {WorkBoard,WorkNode} from "../src/direct/work-types.js";
import {toWireMessages} from "../src/agent/history.js";
import {transcriptFromHistory} from "../src/agent/service/transcript.js";
import {historyEntrySchema} from "../src/agent/session-store.js";
import {chatSteps,traceWork} from "../web/project/chat-steps.js";
import {applyFrame,storedItems,type ProjectModel} from "../web/project/model.js";
import {liveTarget,simpleText} from "../web/project/steer.js";
import type {AcpSelection} from "../src/direct/acp-types.js";

const start:ProjectModel={items:[],pending:[],queue:[],seen:0,turnActive:true,needsReset:false,sessionId:"p1"};
const row=(id:number,afterText?:number):WorkNode=>({id,source:"acp",title:"app.js",kind:"read",state:"done",afterText});
const board=(nodes:WorkNode[]=[],at=41):WorkBoard=>({owner:"grok",state:"running",at,requests:1,files:0,nodes});
const add=(m:ProjectModel,e:{type:string}&Record<string,unknown>)=>applyFrame(m,{e,at:0,seq:m.seen+1});
const user=(m:ProjectModel,text:string)=>add(m,{type:"user-message",text});
const text=(m:ProjectModel,text:string)=>add(m,{type:"text",text});
const flat=(m:ProjectModel)=>chatSteps(m).map(r=>r.kind==="steps"?r.nodes.map(n=>n.id):"text" in r?r.text:r.kind);

describe("step-by-step project transcript",()=>{
 it("interleaves complete public messages with real operations, late events, a mid-turn correction and the final reply",()=>{
   const a="Reviso el botón. 🧪",b="Encontré el problema.",c="Hecho.";
   let m=user(start,"corrige la reserva");
   m=traceWork(m,board([row(1,a.length),row(2,a.length)]));
   m=text(m,a.slice(0,5));
   expect(flat(m).filter(x=>typeof x==="string")).toEqual(["corrige la reserva","Revis"]);
   m=text(m,a.slice(5));
   const boundary=a.length+2+b.length;
   m=text(m,"\n\n"+b);
   m=traceWork(m,board([row(2,a.length),row(1,a.length),row(3,boundary)]));
   m=add(m,{type:"user-message",clientMsgId:"one",text:"mantén el diseño",during:"received",after:3});
   m=add(m,{type:"user-message",clientMsgId:"one",text:"mantén el diseño",during:"received",after:3});
   m=traceWork(m,board([row(2,a.length),row(3,boundary),row(4,boundary),row(1,a.length)]));
   m=text(m,"\n\n"+c);
   expect(flat(m)).toEqual(["corrige la reserva",a,[1,2],b,[3],"mantén el diseño",[4],c]);
   expect(m.items.filter(i=>i.kind==="assistant").map(i=>i.text)).toEqual([[a,b,c].join("\n\n")]);
   expect(m.items.filter(i=>i.kind==="steps")).toEqual([]);
 });
 it("does not split a Unicode pair or blindly cut a stale offset on resume",()=>{
   const str="hola 🔴 hola";
   const m=traceWork(text(user(start,"Start"),str),board([row(1,6),row(2,9999)]));
   expect(flat(m)).toEqual(["Start",[1,2],str]);
 });
 it("keeps an omitted range explicit and never synthesizes hidden steps from a count",()=>{
   const m=traceWork(user(start,"Start"),{...board([row(71),row(80)]),omitted:78});
   expect(chatSteps(m)).toMatchObject([{kind:"user"},{kind:"steps",omitted:78,nodes:[{id:71},{id:80}]}]);
 });
 it("omits duplicated managed cards, keeps separate turns and caps live public snapshots",()=>{
   let m=start;
   for(let id=1;id<=16;id++){
     m=user(m,"turn "+id);
     m=traceWork(m,board([{...row(id+100),source:"freevibe"},row(id)],id));
     m=text(m,"answer "+id);
   }
   expect(m.traces).toHaveLength(12);
   expect(flat(m).filter(x=>Array.isArray(x))).toEqual(Array.from({length:12},(_,i)=>[i+5]));
   expect(flat(m).filter(x=>typeof x==="string")).toHaveLength(32);
 });
 it("keeps the original and the accepted instruction in order across persisted history and sends no display metadata to a model",()=>{
   const history=[{role:"user",text:"Start"},{role:"user",text:"Update",during:"received",after:1},
      {role:"assistant",text:"Done",toolCalls:[],origin:{provider:"grok",model:"grok-4.7"}}].map(r=>historyEntrySchema.parse(r));
   expect(toWireMessages(history)).toEqual([{role:"user",content:"Start"},{role:"user",content:"Update"},{role:"assistant",content:"Done",freevibe_origin:"grok"}]);
   const items=storedItems(transcriptFromHistory(history,{redact:v=>v}));
   const m=traceWork({...start,items},board([row(1),row(2)]));
   expect(flat(m)).toEqual(["Start",[1],"Update",[2],"Done"]);
 });
 it("only offers steer in the matching running, unrestricted, idle-permission project",()=>{
   const selection:AcpSelection={who:"grok",grant:"SEPARATE",model:"grok-4.7",level:"high"};
   const offer={id:"turn",model:selection.model,level:selection.level};
   const m={...start,work:{...board(),steer:offer}};
   expect(liveTarget(m,selection)).toEqual({sessionId:"p1",turn:"turn",acp:selection});
   for(const partial of [{turnActive:false},{parallel:true},{pending:[{}]},{status:{mode:"plan"}},{status:{sandbox:true}},
     {work:{...m.work,state:"error"}},{work:{...m.work,owner:"agy"}},{sessionId:undefined}])
     expect(liveTarget({...m,...partial} as ProjectModel,selection)).toBeUndefined();
   for(const partial of [{model:"changed"},{who:"opencode" as const},{level:"medium"}])
     expect(liveTarget(m,{...selection,...partial})).toBeUndefined();
   for(const s of ["","/command","!shell","@file","hello @code", "a".repeat(8001)])expect(simpleText(s)).toBe(false);
   expect(simpleText("Hello!")).toBe(true);
 });
});

function capture(who:"claude"|"codex",native=true) {
 const tracker=workTracker(who,t=>t,()=>{});
 const publicText:string[]=[];
 const data=answers(who,()=>{},native,tracker.cli,s=>publicText.push(s));
 const write=(o:object)=>{const line=JSON.stringify(o)+"\n";data.add(line.slice(0,8));data.add(line.slice(8));};
 return {write,publicText,data,tracker};
}
describe("public native events",()=>{
 it("Claude emits only root, completed text before tool_use, never input, result, partial, thought or child",()=>{
    const s=capture("claude");
    const read={type:"tool_use",id:"t1",name:"Read",input:{file_path:"/Users/HIDDEN/app.js",content:"HIDDEN"}};
    const msg={type:"assistant",message:{content:[{type:"text",text:"Looking"},{type:"thinking",thinking:"HIDDEN"}]}};
    s.write({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text:"HIDDEN"}}});
    s.write({...msg,parent_tool_use_id:"child",message:{content:[{type:"text",text:"HIDDEN"},read]}});
    s.write(msg);
    expect(s.publicText).toEqual([]);
    s.write({type:"assistant",message:{content:[read]}});
    s.write({type:"user",message:{content:[{type:"tool_result",tool_use_id:"t1",content:"HIDDEN"}]}});
    s.write({type:"assistant",message:{content:[{type:"text",text:"Done"}]}});
    s.write({type:"result",subtype:"success",result:"Done"});
    expect(s.data.finish()?.text).toBe("Done");
    expect(s.publicText).toEqual(["Looking"]);
    expect(s.tracker.snapshot().nodes).toMatchObject([{title:"app.js",state:"done"}]);
    expect(JSON.stringify(s.tracker.snapshot())).not.toContain("HIDDEN");
 });
 it("Codex phases and older untagged public progress only, with narrow command labels",()=>{
    const s=capture("codex");
    s.write({type:"thread.started",thread_id:"main"});
    const msg=(text:string,phase?:string,thread_id="main")=>s.write({type:"item.completed",thread_id,item:{type:"agent_message",text,phase}});
    msg("HIDDEN","commentary","other");
    msg("Looking","commentary");
    msg("Reading");
    expect(s.publicText).toEqual(["Looking"]);
    const op=(id:string,command:string)=>s.write({type:"item.completed",item:{type:"command_execution",id,command,status:"completed",exit_code:0,aggregated_output:"HIDDEN"}});
    op("a","/bin/zsh -lc 'cat app.js'");
    op("b","cat .env");op("c","cat HIDDEN.txt && echo HIDDEN");op("d","npm test -- HIDDEN");
    s.write({type:"item.completed",item:{type:"reasoning",text:"HIDDEN"}});
    msg("Done","final_answer");s.write({type:"turn.completed"});
    expect(s.data.finish()?.text).toBe("Done");
    expect(s.publicText).toEqual(["Looking","Reading"]);
    expect(s.tracker.snapshot().nodes.map(n=>n.title)).toEqual(["app.js",undefined,undefined,"npm test"]);
    expect(JSON.stringify(s.tracker.snapshot())).not.toContain("HIDDEN");
 });
 it("a managed CLI can never turn an arbitrary commentary block into a native action",()=>{
    const s=capture("codex",false);
    s.write({type:"item.completed",item:{type:"agent_message",text:"HIDDEN",phase:"commentary"}});
    s.write({type:"item.completed",item:{type:"agent_message",text:'{"answer":"ok"}'}});
    s.write({type:"turn.completed"});
    expect(s.data.finish()?.text).toBe('{"answer":"ok"}');
    expect(s.publicText).toEqual([]);
 });
});
