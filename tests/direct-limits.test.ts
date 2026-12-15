import {parseClaudePlan} from "../src/direct/claude-plan.js";
import {describe,it,expect} from "vitest";
import {mkdtemp,readFile,readdir,rm,stat,symlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {quotaStream} from "../src/direct/codex-limits.js";
import {bridgeCommand,readClaude,saveClaude} from "../src/direct/claude-limits.js";
import {claudeBalances,claudeEvent,codexBalances,localBalances,newer} from "../src/direct/limits.js";
import {activity,recordTurn} from "../src/direct/usage.js";
import {answers} from "../src/direct/events.js";
import {eventFileName} from "../src/usage/event-log.js";

const at=1_780_000_000_000;
const reset=at/1000+1200;
const session={used:100,minutes:300,reset:reset*1000,at};
const week={used:0,minutes:10080,reset:reset*1000,at};
const five={usedPercent:100,windowDurationMins:300,resetsAt:reset};
const seven={usedPercent:0,windowDurationMins:10080,resetsAt:reset};
const answer={rateLimits:{primary:seven,secondary:five}};
const fixture=async (check:(dir:string)=>Promise<void>)=>{
  const dir=await mkdtemp(join(tmpdir(),"fv-counters-"));
  try{await check(dir);}finally{await rm(dir,{recursive:true,force:true});}
};

describe("rate windows",()=>{
  it("uses the documented duration, even when weekly is primary or the only window",()=>{
    expect(codexBalances(answer,at)).toEqual({session,week});
    expect(codexBalances({rateLimits:{primary:seven}},at)).toEqual({week});
    expect(codexBalances({rateLimits:{primary:seven},rateLimitsByLimitId:{codex:{primary:five}}},at)).toEqual({session});
    expect(codexBalances({rateLimits:{limitId:"spark",primary:seven}},at)).toBeUndefined();
  });
  it("never substitutes zero for invalid, unavailable or unknown windows",()=>{
    for(const bad of [{usedPercent:null},{usedPercent:-1},{usedPercent:101},{usedPercent:"84"},{usedPercent:NaN},
      {windowDurationMins:0},{windowDurationMins:90_000},{windowDurationMins:1.5},{windowDurationMins:null}]){
      expect(codexBalances({rateLimits:{primary:{...five,...bad}}},at)).toBeUndefined();
    }
    expect(codexBalances({rateLimits:{primary:{...five,resetsAt:at}}},at)?.session?.reset).toBeUndefined();
    expect(claudeBalances({rate_limits:{five_hour:{used_percentage:"1"}}},at)).toBeUndefined();
  });
  it("filters stdout to a read-only JSON RPC exchange, including fragmented input and notifications",()=>{
    const sent:{method:string}[]=[];
    const values:unknown[]=[];
    const stream=quotaStream(s=>sent.push(JSON.parse(s)),v=>values.push(v));
    stream.open();stream.open();
    const packets=[{method:"account/updated",params:{unexpected:"PRIVATE"}},{id:1,result:{userAgent:"fake"}},{id:3,result:{}},{id:2,result:{...answer,email:"PRIVATE"}}];
    for(const ch of packets.map(x=>JSON.stringify(x)+"\r\n").join(""))stream.add(ch);
    expect(sent.map(v=>v.method)).toEqual(["initialize","initialized","account/rateLimits/read"]);
    expect(values).toHaveLength(1);
    expect(JSON.stringify(values)).not.toContain("PRIVATE");
    expect(values[0]).toMatchObject({session:{used:100},week:{used:0}});
  });
  it("drops malformed, rejected and oversized exchanges, with no retries",()=>{
    for(const frame of ["broken\n",JSON.stringify({id:1,error:{message:"secret"}})+"\n","X".repeat(1_048_577)]){
      const req:string[]=[],values:unknown[]=[];
      const s=quotaStream(v=>req.push(v),v=>values.push(v));
      s.open();s.add(frame);s.add('{"id":1,"result":{}}\n');
      expect(req).toHaveLength(1);expect(values).toEqual([undefined]);
    }
  });
  it("reads only explicit Claude window types and units and picks the latest per window",()=>{
    expect(claudeBalances({rate_limits:{five_hour:{used_percentage:100,resets_at:reset},seven_day:{used_percentage:0,resets_at:reset}}},at)).toEqual({session,week});
    const event={type:"rate_limit_event",rate_limit_info:{status:"allowed",utilization:.1573,resetsAt:reset}};
    expect(claudeEvent(event,at)).toBeUndefined();
    const typed={...event,rate_limit_info:{...event.rate_limit_info,rateLimitType:"seven_day"}};
    const update=claudeEvent(typed,at+1);
    expect(update?.week?.used).toBe(15.73);
    expect(claudeEvent({...typed,rate_limit_info:{...typed.rate_limit_info,utilization:42}},at)).toBeUndefined();
    expect(newer(update,{session,week})).toEqual({session,week:update?.week});
    expect(localBalances({session,week},at+9*86_400_000)).toBeUndefined();
    expect(localBalances({week:{...week,at:at+10_000}},at)).toBeUndefined();
  });
  it("counts cache reads once, retains only reference cost and numeric quota",()=>{
    const p=answers("claude",()=>{});
    p.add(JSON.stringify({type:"rate_limit_event",rate_limit_info:{status:"allowed",rateLimitType:"five_hour",utilization:.36}})+"\n");
    p.add(JSON.stringify({type:"result",subtype:"success",result:"OK",total_cost_usd:0.03,
      usage:{input_tokens:15,cache_read_input_tokens:10,cache_creation_input_tokens:3,output_tokens:8}}));
    expect(p.finish()).toMatchObject({text:"OK",stats:{input:28,cached:10,output:8,usd:.03},balances:{session:{used:36,minutes:300}}});
  });
  it("keeps local windows separate, ignores corrupt files and private fields",()=>fixture(async dir=>{
    await saveClaude({session:{...session,notes:"PRIVATE"} as typeof session},dir,at);
    await saveClaude({week},dir,at);
    expect(await readClaude(dir,at)).toEqual({session,week});
    for(const name of await readdir(dir)){
      const path=join(dir,name);
      if(process.platform!=="win32")expect((await stat(path)).mode&0o777).toBe(0o600);
      expect(await readFile(path,"utf8")).not.toContain("PRIVATE");
    }
    await writeFile(join(dir,"claude-week.json"),"X".repeat(600));
    expect(await readClaude(dir,at)).toEqual({session});
    expect(bridgeCommand("relative",dir)).toBeUndefined();
    expect(bridgeCommand("/some/claude","/home/x\ny")).toBeUndefined();
    if(process.platform!=="win32")expect(bridgeCommand("/some/claude","/home/a'b","/bin/node","/app/test.js")).toContain(" --settings ");
  }));
});

describe("aggregate statistics",()=>{
  it("keeps content out, normalizes rolling windows, prunes only its own old logs",()=>fixture(async dir=>{
    const d=86_400_000;
    await writeFile(join(dir,"direct-2001-01-01.jsonl"),"legacy");
    await writeFile(join(dir,"2001-01-01.jsonl"),"unrelated");
    await recordTurn("codex",{text:"PRIVATE",stats:{input:16,cached:9,output:2}},dir,at-d*2);
    await recordTurn("codex",{text:"PRIVATE",stats:{input:16,cached:9,output:1}},dir,at-d);
    await recordTurn("claude",{text:"PRIVATE",stats:{input:20,output:10,usd:.1}},dir,at);
    await recordTurn("claude",{text:"PRIVATE",stats:{input:32,cached:40,output:2}},dir,at);
    await recordTurn("codex",{text:"PRIVATE",stats:{input:10,output:0}},dir,at+600);
    const names=await readdir(dir);
    expect(names).toContain("2001-01-01.jsonl");
    expect(names).not.toContain("direct-2001-01-01.jsonl");
    for(const name of names)expect(await readFile(join(dir,name),"utf8")).not.toContain("PRIVATE");
    const a=await activity(1,dir,at);
    expect(a.partial).toBe(false);
    expect(a.data.codex.tokens.length).toBe(24);
    expect(a.data.codex.tokens[0]).toBe(17);
    expect(a.data.codex.priced).toBe(0);
    expect(a.data.claude.cost.at(-1)).toBe(.1);
    expect(a.data.claude.tokens.at(-1)).toBe(30);
    expect((await activity(7,dir,at)).data.codex.input).toBe(32);
    expect((await activity(30,dir,at)).data.codex.tokens.length).toBe(30);
  }));
  it("shows each tool’s review subset without adding the tokens twice or writing content",()=>fixture(async dir=>{
    await recordTurn("codex",{text:"PRIVATE_FILE",stats:{input:7,output:4},guardian:true},dir,at);
    await recordTurn("codex",{text:"PRIVATE_ANSWER",stats:{input:5,output:1}},dir,at);
    await recordTurn("claude",{text:"PRIVATE_FILE",stats:{input:10,output:2,usd:.03},guardian:true},dir,at);
    const result=await activity(7,dir,at);
    expect(result.data.codex).toMatchObject({reports:2,input:12,output:5,guardian:{reports:1,tokens:11,priced:0,usd:0}});
    expect(result.data.claude.guardian).toEqual({reports:1,tokens:12,priced:1,usd:.03});
    expect(result.data.gateway.guardian).toBeUndefined();
    for(const name of await readdir(dir))expect(await readFile(join(dir,name),"utf8")).not.toContain("PRIVATE");
  }));
  it("counts reports, not a second copy of requests, with no made-up cost for unknown models",()=>fixture(async dir=>{
    const common={t:at,v:1,p:"private-provider",m:"PRIVATE"};
    const lines=[{...common,k:"req",src:"app",o:"ok"},{...common,k:"tok",pt:2,ct:3},
      {...common,p:"openai",m:"gpt-5.2",k:"req",src:"daemon",o:"ok",pt:1000,ct:100},
      {...common,k:"tok",pt:4}];
    await writeFile(join(dir,eventFileName(at)),lines.map(v=>JSON.stringify(v)).join("\n")+"\n");
    const a=await activity(7,dir,at);
    expect(a.partial).toBe(true);
    expect(a.data.gateway).toMatchObject({reports:3,input:1006,output:103,priced:1});
    expect(a.data.gateway.usd).toBeGreaterThan(0);
    expect(JSON.stringify(a)).not.toContain("PRIVATE");
  }));
  it.skipIf(process.platform==="win32")("will not read or append through a symlink",()=>fixture(async dir=>{
    const other=join(dir,"test");
    await writeFile(other,"PRIVATE");
    await symlink(other,join(dir,"direct-"+eventFileName(at)));
    await recordTurn("codex",{text:"Answer",stats:{input:2,output:5}},dir,at);
    expect((await activity(1,dir,at)).partial).toBe(true);
    expect(await readFile(other,"utf8")).toBe("PRIVATE");
  }));
});

describe("subscription report",()=>{
  it("keeps plan and model weeks separate, including zero and a new year",()=>{
    const now=new Date(2026,11,30,10).getTime();
    const plan=parseClaudePlan("You are using your subscription\nCurrent week (all models): 7% used · day 1 of 7 · resets Jan 3 at 9am\nCurrent week (Fable): 0% used · resets Jan 3 at 9am\nTop projects\nCurrent session: 98% used",now);
    expect(plan).toEqual({report:true,week:{used:7,minutes:10080,at:now,reset:new Date(2027,0,3,9).getTime()},fable:{used:0,minutes:10080,at:now,reset:new Date(2027,0,3,9).getTime()}});
  });
  it("recognizes session percentages, remaining amounts and local midnight",()=>{
    const now=new Date(2026,11,14,23,10).getTime();
    const plan=parseClaudePlan("Current session: 89% left · resets 12:30am\nCurrent week (Sonnet only): 52.3% used · resets Dec 20 at 11am (Wrong/Zone)\nCurrent week (all models): 120% used",now);
    expect(plan).toEqual({report:true,session:{used:11,minutes:300,at:now,reset:new Date(2026,11,15,0,30).getTime()},sonnet:{used:52.3,minutes:10080,at:now}});
    expect(parseClaudePlan("Projects 35% · /private/path\nCurrent week (unknown): 90% used",now)).toBeUndefined();
  });
});
