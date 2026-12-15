import {describe,expect,it} from "vitest";
import {join} from "node:path";
import {mkdir,mkdtemp,realpath,writeFile,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {workTracker} from "../src/direct/work.js";
import {workflowRows,workflowJournal} from "../src/direct/workflow-journal.js";
import {workOf} from "../web/project/work-model.js";
import {collectNativeChanges} from "../src/direct/native-changes.js";
import {snapshot} from "../src/guardian/snapshot.js";
import type {AgentEvent} from "../src/agent/types.js";

const sid="fbb928f7-356a-43a7-b190-dacb27e278bf";
const run="wf_0123abcd-012";
const altered=(s:string)=>s.replace("HIDDEN","***");
const make=(owner:"claude"|"codex"|"grok"|"agy"|"freevibe"="claude")=>workTracker(owner,altered,()=>{});
const start={type:"system",subtype:"task_started",task_type:"local_workflow",task_id:"x",session_id:sid,workflow_name:"Dos consultas",prompt:"NEVER_INCLUDE"};
const checkNever=(value:unknown)=>expect(JSON.stringify(value)).not.toMatch(/HIDDEN|NEVER_INCLUDE|workflowProgress|fbb928f7|agentId|wf_0123abcd|password|token[:=]/iu);

describe("execution facts",()=>{
  it("counts children only on events, not selection, prose, tool names or workflows",()=>{
    const t=make();
    t.cli({type:"confirmed-mode",mode:"ultracode"});
    t.cli({type:"assistant",message:{content:"started 12 agents"}});
    t.cli({type:"assistant",content:{type:"tool_use",name:"Agent"}});
    t.cli(start);
    t.cli({type:"system",subtype:"task_progress",task_id:"x",summary:"NEVER_INCLUDE",usage:{tool_uses:0,total_tokens:22}});
    expect(t.snapshot().nodes.map(n=>n.kind)).toEqual(["workflow"]);
    t.cli({type:"system",subtype:"task_started",task_id:"y",task_type:"local_agent",description:"Revisar el horario"});
    t.cli({type:"system",subtype:"task_notification",task_id:"y",status:"completed",summary:"HIDDEN",usage:{tool_uses:1,total_tokens:15}});
    const board=t.close(false,"done");
    expect(board.nodes[0]?.state).toBe("unconfirmed");
    expect(board.nodes[1]).toMatchObject({kind:"agent",title:"Revisar el horario",tokens:15,calls:1,state:"done"});
    expect(workOf(board)).toEqual(board);
    expect(workOf({...board,nodes:[{...board.nodes[0],state:"not valid"}]})).toBeUndefined();
    checkNever(board);
  });
  it("only accepts matched journal starts and completions, ignoring replays, prompt previews and secrets",()=>{
    const t=make();
    const consume=workflowRows(t.cli);
    const rows=[{type:"started",agentId:"abc",label:"Horario"},{type:"started",agentId:"def",label:"HIDDEN"},
      {type:"result",agentId:"bad",result:"made up",sessionId:sid},
      {type:"result",agentId:"abc",result:"incorrect",sessionId:"different"},
      {type:"result",agentId:"abc",result:"18:00",sessionId:sid},
      {type:"result",agentId:"def",result:"password=NEVER_INCLUDE",sessionId:sid}];
    consume("../not-a-run",sid,rows);
    expect(t.snapshot().nodes).toHaveLength(0);
    consume(run,sid,rows.slice(0,4));expect(t.snapshot().nodes.every(n=>n.state==="running")).toBe(true);
    consume(run,sid,rows);
    consume(run,sid,rows,{runId:run,workflowProgress:[{type:"workflow_agent",agentId:"abc",state:"done",
      promptPreview:"NEVER_INCLUDE",durationMs:260,tokens:8,toolCalls:1}]});
    const board=t.close(false,"done");
    expect(board.nodes).toHaveLength(2);
    expect(board.nodes[0]).toMatchObject({title:"Horario",result:"18:00",duration:260,tokens:8,calls:1});
    expect(board.nodes[1]?.title).toBeUndefined();
    expect(board.nodes[1]?.result).toBeUndefined();
    checkNever(board);
  });
  it("watches only an ephemeral, witnessed session and ignores linked journals",async()=>{
    const home=await realpath(await mkdtemp(join(tmpdir(),"fv-journal-")));
    const cwd=join(home,"fv-direct-e32FT5"),slug=cwd.replace(/[^A-Za-z0-9]/gu,"-");
    try{
      const path=join(home,".claude","projects",slug,sid,"subagents","workflows",run);
      await mkdir(path,{recursive:true});
      const file=join(path,"journal.jsonl");
      const source=[{type:"launched"},{type:"started",agentId:"one",label:"Horario"},{type:"result",agentId:"one",result:"18:00",sessionId:sid}].map(r=>JSON.stringify(r)).join("\n");
      await writeFile(file,source);
      const replay=async (dir=cwd,session=sid)=>{
        const t=make();
        const observer=workflowJournal(t.cli,home);
        observer.cwd(dir);observer.event({...start,session_id:session});await observer.close();
        return t.snapshot().nodes;
      };
      expect(await replay()).toMatchObject([{state:"done",result:"18:00"}]);
      expect(await replay(home)).toEqual([]);
      expect(await replay(cwd,"../../wrong")).toEqual([]);
      if(process.platform!=="win32"){
        await rm(file);
        await writeFile(join(home,"outside"),source);
        await symlink(join(home,"outside"),file);
        expect(await replay()).toEqual([]);
      }
    }finally{await rm(home,{recursive:true,force:true});}
  });
  it("stops a running branch and ignores late completions",()=>{
    const t=make();t.cli(start);
    const cancelled=t.close(true,"done");
    t.cli({type:"system",subtype:"task_notification",task_id:"x",status:"completed",summary:"NEVER_INCLUDE"});
    expect(t.snapshot()).toEqual(cancelled);expect(cancelled.state).toBe("cancelled");
    expect(cancelled.nodes[0]?.state).toBe("cancelled");
    expect(make().close(false,"error").state).toBe("error");
  });
  it("keeps live tools for single agents and hides all arguments and private thought chunks",()=>{
    const t=make("grok");
    t.cli({sessionUpdate:"agent_thought_chunk",content:{text:"NEVER_INCLUDE"}});
    t.cli({sessionUpdate:"tool_call",toolCallId:"a",kind:"edit",locations:[{path:"/Users/HIDDEN/horario.html"}],rawInput:{secret:"NEVER_INCLUDE"}});
    t.cli({sessionUpdate:"tool_call_update",toolCallId:"a",status:"completed"});
    t.observed(["horario.html"]);
    const done=t.close(false,"done");
    expect(done.files).toBe(1);expect(done.nodes).toMatchObject([{kind:"write",state:"done",title:"horario.html"}]);
    checkNever(done);
  });
  it("reads public Codex and agent-tool lifecycle fields only",()=>{
    const t=make("codex");
    t.cli({type:"item.completed",item:{type:"collab_tool_call",id:"a",tool:"spawn_agent",receiver_thread_ids:["c"]}});
    t.cli({type:"item.completed",item:{type:"collab_tool_call",id:"b",tool:"wait",agents_states:{c:{status:"completed",message:"HIDDEN"}}}});
    t.observe({type:"tool-start",name:"read_file",call:{id:"t",args:'{"path":"foo.html"}'}} as AgentEvent);
    t.observe({type:"tool-end",callId:"t",declined:true,result:{ok:false}} as AgentEvent);
    expect(t.snapshot().nodes).toMatchObject([{kind:"agent",state:"done"},{kind:"read",state:"denied",title:"foo.html"}]);
    checkNever(t.snapshot());
  });
  it("only compares eligible text files in the original project and obscures sensitive lines",async()=>{
    const root=await mkdtemp(join(tmpdir(),"fv-changes-"));
    try{
      await writeFile(join(root,"same.txt"),"untouched");
      const base=await snapshot(root);
      await writeFile(join(root,"notes.html"),"<p>HIDDEN</p>");
      await writeFile(join(root,".env"),"HIDDEN");
      await writeFile(join(root,"credentials.json"),"HIDDEN");
      if(process.platform!=="win32")await symlink(join(root,".env"),join(root,"link.html"));
      const actual=await collectNativeChanges(base,altered);
      expect(actual.records).toHaveLength(1);
      expect(actual.records[0]).toMatchObject({path:"notes.html",isNewFile:true,added:1});
      checkNever(actual);
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
