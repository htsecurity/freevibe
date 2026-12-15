import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,it,expect,vi} from "vitest";
import {claudeWindow,acpWindow,codexWindow,packetEstimate,weeklyOf} from "../src/direct/turn-meter.js";
import {codexBalances,claudeEvent} from "../src/direct/limits.js";
import {saveWork,previousWork} from "../src/direct/work-store.js";
import type {WorkBoard} from "../src/direct/work-types.js";
import {contextFace,weeklyFace,contextNow} from "../web/project/meter-text.js";
import {weekOf,workOf} from "../web/project/work-model.js";
import type {ProjectModel} from "../web/project/model.js";

const at=1_780_000_000_000;
const week={used:21.5,minutes:10080,at,reset:at+86400000};
const board:WorkBoard={owner:"claude",model:"sonnet",context:{source:"window",limit:2000,tokens:620},week,at,files:1,requests:1,nodes:[],state:"done"};
describe("in-chat readings",()=>{
  it("takes one Claude input, adding only caches from the same message",()=>{
    const row={type:"assistant",message:{usage:{input_tokens:40,cache_read_input_tokens:100,cache_creation_input_tokens:10,output_tokens:90}}};
    const input=claudeWindow(row);
    expect(input).toEqual({source:"input",tokens:150});
    expect(claudeWindow({type:"stream_event",event:{type:"message_start",message:row.message}})).toEqual(input);
    expect(claudeWindow({...row,parent_tool_use_id:"child"})).toBeUndefined();
    expect(claudeWindow({...row,agent_id:"child"})).toBeUndefined();
    expect(claudeWindow({type:"result",usage:{input_tokens:900000}},input)).toBeUndefined();
    const completion={type:"result",subtype:"success"};
    expect(claudeWindow({...completion,modelUsage:{a:{contextWindow:256},b:{contextWindow:512}}},input)).toBeUndefined();
    expect(claudeWindow({...completion,modelUsage:{a:{contextWindow:256}}},input)).toEqual({...input,limit:256});
    expect(claudeWindow({context_window:{context_window_size:1000,used_percentage:0,current_usage:{input_tokens:0},total_input_tokens:5000}}))
      .toEqual({source:"window",tokens:0,limit:1000,percent:0});
  });
  it("separates the matching Codex thread or ACP window from aggregate usage",()=>{
    const event={method:"thread/tokenUsage/updated",params:{threadId:"only",tokenUsage:{last:{totalTokens:700},total:{totalTokens:95000},modelContextWindow:2048}}};
    expect(codexWindow(event,"only")).toEqual({source:"window",tokens:700,limit:2048});
    expect(codexWindow(event,"other")).toBeUndefined();
    expect(codexWindow(event)).toBeUndefined();
    expect(codexWindow({type:"turn.completed",usage:{input_tokens:350}},"only")).toBeUndefined();
    expect(acpWindow({sessionUpdate:"usage_update",size:2000,used:0})).toEqual({source:"window",tokens:0,limit:2000});
    for(const used of [-1,0.5,Infinity,"9",4097])expect(acpWindow({sessionUpdate:"usage_update",size:4096,used})).toBeUndefined();
    expect(acpWindow({sessionUpdate:"plan",used:1,size:6})).toBeUndefined();
    expect(packetEstimate(0)).toBeUndefined();
    expect(contextFace(packetEstimate(1024),true)).toMatchObject({value:expect.stringMatching(/^≈.+tok$/u)});
  });
  it("does not promote 5-hour, per-model, API or ambiguous quotas to a weekly allowance",()=>{
    expect(codexBalances({rateLimits:{primary:{usedPercent:84,windowDurationMins:300}}},at)?.week).toBeUndefined();
    expect(codexBalances({rateLimits:{secondary:{usedPercent:0,windowDurationMins:10080}}},at)?.week?.used).toBe(0);
    expect(claudeEvent({type:"rate_limit_event",rate_limit_info:{rateLimitType:"seven_day",status:"allowed",utilization:.25}},at)?.week?.used).toBe(25);
    expect(claudeEvent({type:"rate_limit_event",rate_limit_info:{rateLimitType:"five_hour",status:"allowed",utilization:.84}},at)?.week).toBeUndefined();
    const group={group:"Gemini",period:"week" as const,left:78.5,reset:week.reset};
    const report={status:"ready" as const,limits:[group,{...group,group:"Claude",left:10}],at};
    expect(weeklyOf("agy",report,"gemini-3.1-pro")).toEqual(week);
    expect(weeklyOf("agy",report)).toBeUndefined();
    expect(weeklyOf("agy",{...report,limits:[group,group]},"gemini")).toBeUndefined();
    for(const who of ["agy","grok","muse"] as const){
      expect(weeklyOf(who,{...report,status:"api"},"gemini")).toBeUndefined();
      expect(weeklyOf(who,{...report,limits:[{...group,period:"five"}]},"gemini")).toBeUndefined();
      expect(weeklyOf(who,{...report,limits:[{...group,left:undefined,count:9}]},"gemini")).toBeUndefined();
    }
    expect(weeklyOf("opencode",{...report,limits:[group]})).toBeUndefined();
    expect(weeklyFace(undefined,"codex",true,false)).toMatchObject({value:"—"});
    expect(weeklyFace({...week,used:0},"codex",false,false)).toMatchObject({value:"0%"});
    expect(weeklyFace(week,"claude",true,false).detail).toContain("78,5%");
  });
  it("never applies the gateway window to a different account or model",()=>{
    const chat={turnActive:false,work:board,status:{context:{estimate:125,limit:4000}}} as ProjectModel;
    expect(contextNow(chat,"claude","sonnet")).toEqual(board.context);
    expect(contextNow(chat,"claude","vendor/sonnet:free")).toEqual(board.context);
    expect(contextNow(chat,"claude")).toEqual({source:"estimate",tokens:125});
    expect(contextNow(chat,"claude","opus")).toEqual({source:"estimate",tokens:125});
    expect(contextNow(chat,"codex")).toEqual({source:"estimate",tokens:125});
    expect(contextNow({...chat,turnActive:true},"claude","sonnet")).toEqual({source:"estimate",tokens:125});
    expect(contextNow(chat,"freevibe")).toEqual({source:"estimate",tokens:125,limit:4000});
    expect(contextFace(board.context,true).value).toBe("31%");
    expect(contextFace(undefined,false).meaning).toBe("Unavailable");
    expect(workOf(board)).toBeTruthy();
    expect(workOf({...board,context:{source:"window",percent:107}})).toBeUndefined();
    expect(weekOf({...week,minutes:300})).toBe(false);
    expect(weekOf({...week,used:-1})).toBe(false);
  });
  it("retains the work record across restarts without restoring stale personal counters",async()=>{
    const root=await mkdtemp(join(tmpdir(),"fv-meter-"));
    try{
      vi.stubEnv("FREEVIBE_HOME",root);
      await saveWork(root,"check",board);
      const old=await previousWork(root,"check");
      expect(old).toMatchObject({files:1,requests:1,state:"done"});
      expect(old).not.toHaveProperty("week");
      expect(old).not.toHaveProperty("context");
      expect(board.week).toEqual(week);
      expect(await previousWork(root,"another")).toBeUndefined();
    } finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  });
});
