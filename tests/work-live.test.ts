import {describe,expect,it,vi} from "vitest";
import {workTracker} from "../src/direct/work.js";
import type {WorkBoard} from "../src/direct/work-types.js";
import {workOf} from "../web/project/work-model.js";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {followNativeEdits} from "../src/direct/native-changes.js";
import {snapshot} from "../src/guardian/snapshot.js";

const start=()=>{
 const frames:WorkBoard[]=[];
 const t=workTracker("grok",v=>v.replace(/private/giu,"…"),data=>frames.push(data),"grok-4.7");
 t.begin();
 return {t,frames};
};
describe("Project activity",()=>{
 it("a public signal is independent of newlines, quiet periods and bounced private events",()=>{
  vi.useFakeTimers();
  try{
   const {t,frames}=start();
   t.cli({type:"request-start"});
   vi.advanceTimersByTime(15900);
   t.cli({sessionUpdate:"agent_thought_chunk",content:{text:"hidden"}});
   t.observe({type:"reasoning",text:"hidden",chars:5});
   expect(frames).toHaveLength(2);
   expect(t.snapshot().lastSignal).toBe(frames[0]?.at);
   t.cli({type:"message"});
   for(let i=0;i<200;i++)t.cli({type:"message"});
   expect(frames).toHaveLength(3);
   expect(frames.at(-1)?.lastSignal).toBe(Date.now());
   t.cli({type:"permission"});expect(t.snapshot().signal).toBe("permission");
   t.cli({type:"declined"});expect(t.snapshot().signal).toBe("declined");
   t.cli({type:"lost"});t.close(false,"error");
   expect(frames.at(-1)).toMatchObject({state:"error",signal:"lost",files:0});
   expect(JSON.stringify(frames)).not.toContain("hidden");
  }finally{vi.useRealTimers();}
 });
 it("shows tentative tools, enriches updates, recognises tests, never exposes hidden commands, paths or private content",()=>{
  const {t,frames}=start();
  const update={sessionUpdate:"tool_call_update",toolCallId:"hide-this-identifier"};
  t.cli({...update,sessionUpdate:"tool_call",title:"private do not show",status:"pending"});
  expect(t.snapshot().nodes[0]?.queued).toBe(true);
  t.cli({...update,status:"in_progress",kind:"edit",rawInput:{file_path:"C:\\Users\\private\\app.html",token:"not for UI"}});
  expect(t.snapshot().nodes[0]).toMatchObject({kind:"write",state:"running",title:"app.html"});
  expect(t.snapshot().nodes[0]?.queued).toBeUndefined();
  t.cli({...update,status:"completed",content:[{text:"not for UI"}]});
  expect(t.snapshot().files).toBe(0);
  t.cli({...update,toolCallId:"second",status:"in_progress",kind:"execute",rawInput:{command:"npm run test --token=abc"}});
  t.cli({...update,toolCallId:"second",status:"completed"});
  t.cli({...update,toolCallId:"third",status:"failed",kind:"read",locations:[{path:"/Users/private/credentials.json"}]});
  expect(t.snapshot().nodes[1]).toMatchObject({kind:"check",state:"done",title:"npm run test"});
  expect(t.snapshot().nodes[2]?.title).toBeUndefined();
  t.verified(["app.html","private-token.json"]);
  expect(t.snapshot().recentFiles).toEqual(["app.html"]);
  const board=t.close(false,"done");
  expect(workOf(board)).toEqual(board);
  expect(workOf({...board,signal:"untrusted"})).toBeUndefined();
  expect(workOf({...board,nodes:[{...board.nodes[0],started:-1}]})).toBeUndefined();
  expect(JSON.stringify(frames)).not.toMatch(/hide-this|not for UI|private|token|credentials|Users/iu);
 });
 it("retains recent events past 64 actions, avoids replaying completed ones",()=>{
  const {t}=start();
  for(let i=0;i<82;i++)t.cli({sessionUpdate:"tool_call",toolCallId:String(i),kind:"read",status:"completed"});
  t.cli({sessionUpdate:"tool_call_update",toolCallId:"1",status:"completed"});
  expect(t.snapshot().nodes.at(-1)?.id).toBe(82);
  expect(t.snapshot().nodes).toHaveLength(64);
  expect(t.snapshot().omitted).toBe(18);
 });
 it("only credits verified native edits during a turn",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"fv-working-"));
  const {t}=start();
  try{
   const check=followNativeEdits(await snapshot(dir),x=>x,t.verified);
   await writeFile(join(dir,"pistas.html"),"texto nuevo");
   t.cli({sessionUpdate:"tool_call",toolCallId:"edit",kind:"edit",status:"in_progress"});
   check.onBoard(t.snapshot());expect(t.snapshot().files).toBe(0);
   t.cli({sessionUpdate:"tool_call_update",toolCallId:"edit",status:"completed"});
   check.onBoard(t.snapshot());
   await vi.waitFor(()=>expect(t.snapshot().files).toBe(1));
   await check.stop();
   expect(t.snapshot()).toMatchObject({state:"running",recentFiles:["pistas.html"]});
   expect(JSON.stringify(t.snapshot())).not.toContain("texto nuevo");
  }finally{await rm(dir,{recursive:true,force:true});}
 });
});

import {grantNative,hasNativeGrant} from "../src/direct/project-permissions.js";
import {activityNow,failureText} from "../web/project/work-now.js";
describe("concurrent projects and late callbacks",()=>{
 it("tracks 80 simultaneous operations and can still close number 1 after the visible window moved on",()=>{
  const {t}=start();
  const update=(i:number,status:string)=>t.cli({sessionUpdate:status==="completed"?"tool_call_update":"tool_call",kind:"read",toolCallId:"c-"+i,status,rawInput:{path:"paso-"+i+".ts"}});
  for(let i=1;i<=80;i++)update(i,"in_progress");
  expect(t.snapshot()).toMatchObject({runningTotal:80,omitted:16});
  expect(t.snapshot().nodes.at(-1)).toMatchObject({state:"running",title:"paso-80.ts"});
  update(1,"completed");
  expect(t.snapshot().nodes.at(-1)).toMatchObject({state:"done",title:"paso-1.ts"});
  expect(t.snapshot().runningTotal).toBe(79);
  update(1,"completed");
  for(let i=80;i>=2;i--)update(i,"completed");
  const board=t.snapshot();
  expect(board.runningTotal).toBe(0);
  expect(board.omitted).toBe(16);
  expect(board.nodes).toHaveLength(64);
  expect(board.nodes.every(n=>n.state==="done")).toBe(true);
 });
 it("keeps overlapping chat callbacks, models and native grants bound to the right turn",()=>{
  const scope1={},scope2={};
  const a=workTracker("claude",x=>x,()=>{},"claude-sonnet-5-5");
  const b=workTracker("codex",x=>x,()=>{},"gpt-6.1-terra");
  const first=grantNative(scope1,"browser","chat-a","claude","claude-auto");
  const second=grantNative(scope2,"browser","chat-b","codex","workspace");
  a.cli({type:"request-start"});
  b.cli({type:"request-start"});
  a.cli({type:"system",subtype:"task_started",task_type:"local_agent",task_id:"x",description:"Reservas"});
  b.cli({type:"item.started",item:{type:"command_execution",id:"x",command:"npm test"}});
  const stopped=a.close(true);
  b.cli({type:"item.completed",item:{type:"command_execution",id:"x",exit_code:0}});
  a.cli({type:"system",subtype:"task_notification",task_id:"x",status:"completed"});
  a.cli({type:"confirmed-mode",mode:"ultracode"});
  expect(a.snapshot()).toEqual(stopped);
  expect(stopped).toMatchObject({owner:"claude",model:"claude-sonnet-5-5",nodes:[{state:"cancelled"}]});
  expect(b.close(false,"done")).toMatchObject({owner:"codex",model:"gpt-6.1-terra",nodes:[{kind:"check",state:"done"}]});
  expect(hasNativeGrant(scope1,"browser","chat-a","claude","claude-auto",first)).toBe(true);
  expect(hasNativeGrant(scope2,"browser","chat-b","codex","workspace",second)).toBe(true);
  expect(hasNativeGrant(scope2,"browser","chat-b","claude","claude-auto",first)).toBe(false);
  expect(hasNativeGrant(scope1,"browser","chat-a","codex","workspace",second)).toBe(false);
 });
 it("separates local link status, permission, silence, old reports and failure categories",()=>{
  const {t}=start();const es=(s:string)=>s;
  t.cli({type:"request-start"});const b=t.snapshot();
  const now=b.at+17000;
  expect(activityNow(b,false,false,now,es).hint).toContain("Sin novedades");
  expect(activityNow(b,true,false,now,es).tone).toBe("permission");
  expect(activityNow(b,false,true,now,es).tone).toBe("offline");
  t.cli({type:"lost"});t.cli({type:"problem",reason:"rpc"});
  const ended=t.close(false,"error");
  expect(failureText(ended,es)).toContain("conexión");
  expect(failureText({...ended,problem:undefined},es)).toContain("motivo verificable");
 });
});

import {collectNativeChanges} from "../src/direct/native-changes.js";
it("detects 11 HTML + text, marks ignored binary changes partial and keeps documents out of Guardian",async()=>{
 const root=await mkdtemp(join(tmpdir(),"fv-mixed-"));
 try{
  const before=await snapshot(root);
  for(let n=0;n<11;n++)await writeFile(join(root,"pista"+n+".html"),"A");
  await writeFile(join(root,"nota.txt"),"B");
  await writeFile(join(root,"credentials.txt"),"C");
  const mixed=await collectNativeChanges(before,x=>x);
  expect(mixed.records).toHaveLength(12);
  expect(mixed.records.map(r=>r.path)).toContain("nota.txt");
  expect(mixed.partial).toBe(false);
  expect((await snapshot(root,undefined,"code")).files.has("nota.txt")).toBe(false);
  await writeFile(join(root,"otro.bin"),Buffer.from([1,0,255]));
  expect((await collectNativeChanges(before,x=>x)).partial).toBe(true);
 }finally{await rm(root,{recursive:true,force:true});}
});
