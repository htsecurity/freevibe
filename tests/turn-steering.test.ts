import {describe,expect,it,vi} from "vitest";
import {grokCanSteer,grokSteering,type Delivery} from "../src/direct/grok-steering.js";
import {RpcFailure,type Peer,type Payload} from "../src/addons/stdio.js";
import type {AcpPlan} from "../src/direct/acp-session.js";
import type {AcpSelection} from "../src/direct/acp-types.js";
import type {WorkBoard} from "../src/direct/work-types.js";
import {turnSteering,type SteerRequest} from "../src/web/project/turn-steering.js";
import {steerBodySchema} from "../src/web/schemas.js";

const owner={id:"browser-a",kind:"web" as const};
const selection:AcpSelection={who:"grok",model:"grok-4.7",level:"high",grant:"g".repeat(43)};
function setup(){
  let current:WorkBoard["steer"];
  let busy=false;
  const accepted=vi.fn(),held=vi.fn();
  const enabled=vi.fn(async()=>true);
  const plan:AcpPlan={who:"grok",selection,enabled};
  const item={text:"update from queue",by:{...owner},plan};
  const items=new Map([["q".repeat(22),item]]);
  const send=vi.fn(async (text:string):Promise<Delivery>=>text?"sent":"refused");
  const live=turnSteering({plan,owner,latestStep:()=>6,queued:id=>items.get(id),remove:id=>items.delete(id),
    available:id=>id==="one"&&!busy,offer:offer=>{current=offer;},
    clean:v=>v.replaceAll("PRIVATE_KEY_PLACEHOLDER","[redacted]"),accepted,held});
  live.offer(send);
  if(!current)throw Error("Expected a steering offer for the fixture");
  const request:SteerRequest={sessionId:"one",turn:current.id,acp:selection,clientMsgId:"one",text:"hello"};
  const row={sessionId:"one",turn:request.turn,acp:selection,clientMsgId:"two",itemId:"q".repeat(22)} satisfies SteerRequest;
  return {live,request,row,accepted,held,send,items,item,enabled,offer:()=>current,wait:()=>{busy=true;}};
}
describe("send an instruction to an active Grok turn",()=>{
  it("only exposes a run nonce and public model/level, never the active grant",()=>{
    const s=setup();
    expect(s.offer()).toEqual({id:s.request.turn,model:"grok-4.7",level:"high"});
    expect(steerBodySchema.safeParse(s.request).success).toBe(true);
    expect(steerBodySchema.safeParse(s.row).success).toBe(true);
    for(const entry of [{...s.row,text:"replace"},{...s.request,itemId:"hi"},{...s.request,images:[]},{...s.request,skill:"id"},
      {...s.request,acp:{...selection,who:"agy"}},{...s.request,sessionId:""},{...s.request,turn:"old"},{...s.request,text:"a".repeat(8001)}])
      expect(steerBodySchema.safeParse(entry).success).toBe(false);
  });
  it("never treats a command or file mention as ordinary input",async()=>{
    const s=setup();
    for(const text of ["!shell"," /comando","  ","añade @index.js","@\"a b.txt\"","\x1b[2J","a".repeat(8001)])
      expect(await s.live.submit(owner,{...s.request,text})).toBe("stale");
    expect(s.send).not.toHaveBeenCalled();
  });
  it("scopes the operation to the exact account, turn, grant, model, effort and chat",async()=>{
    const a=setup(),b=setup();
    for(const req of [{...a.request,sessionId:"two"}, b.request,
      ...[{model:"other"},{level:"low"},{grant:"different"}].map(change=>({...a.request,acp:{...selection,...change}}))])
      expect(await a.live.submit(owner,req)).toBe("stale");
    expect(await a.live.submit({...owner,id:"other"},a.request)).toBe("stale");
    a.wait();
    expect(await a.live.submit(owner,a.request)).toBe("stale");
    expect(a.send).not.toHaveBeenCalled();expect(b.send).not.toHaveBeenCalled();
  });
  it("deduplicates clicks and persists only acknowledged, sanitized text",async()=>{
    const s=setup();
    const input={...s.request,text:"Use PRIVATE_KEY_PLACEHOLDER"};
    expect(await Promise.all([s.live.submit(owner,input),s.live.submit(owner,input)])).toEqual(["sent","sent"]);
    expect(await s.live.submit(owner,input)).toBe("sent");
    expect(await s.live.submit(owner,s.request)).toBe("stale");
    expect(s.send).toHaveBeenCalledExactlyOnceWith("Use [redacted]");
    expect(s.accepted).toHaveBeenCalledExactlyOnceWith("Use [redacted]","one","sent",6);
    expect(await s.live.finish()).toEqual([{text:"Use [redacted]",during:"sent",after:6}]);
    expect(await s.live.finish()).toEqual([]);
    expect(s.offer()).toBeUndefined();
  });
  it("rechecks the queued context after access, including withdrawal during the lookup",async()=>{
    for(const kind of ["close","permission","revoke","withdraw","replace","edit"]){
      const s=setup();
      const p=s.live.submit(owner,s.row);
      if(kind==="close")s.live.offer(undefined);
      if(kind==="permission")s.wait();
      if(kind==="revoke")s.enabled.mockResolvedValue(false);
      if(kind==="withdraw")s.items.clear();
      if(kind==="edit")s.item.text="different";
      if(kind==="replace")s.item.by={...owner};
      expect(await p).toBe("refused");
      expect(s.send).not.toHaveBeenCalled();
      expect(s.items.size).toBe(kind==="withdraw"?0:1);
    }
  });
  it("won't promote somebody else's queued message",async()=>{
    const s=setup();
    s.item.by.id="other";
    expect(s.live.eligible(s.row.itemId)).toBe(false);
    expect(await s.live.submit(owner,s.row)).toBe("stale");
    expect(s.items.size).toBe(1);
  });
  it("removes precisely the selected item before delivery; no retry or second prompt at end-of-turn",async()=>{
    for (const result of ["refused","unknown","sent","received"] as const){
      const s=setup();
      let resolve!:(r:Delivery)=>void;
      s.send.mockImplementation(async()=>new Promise<Delivery>(done=>{resolve=done;}));
      const delivery=s.live.submit(owner,s.row);
      await vi.waitFor(()=>expect(s.send).toHaveBeenCalledTimes(1));
      expect(s.items.size).toBe(0);
      expect(await s.live.submit(owner,s.request)).toBe("stale");
      const finish=s.live.finish();
      resolve(result);
      expect(await delivery).toBe(result);
      const accepted=result==="sent"||result==="received";
      expect(await finish).toEqual(accepted?[{text:"update from queue",during:result,after:6}]:[]);
      expect(s.held).toHaveBeenCalledTimes(accepted?0:1);
      expect(s.accepted).toHaveBeenCalledTimes(accepted?1:0);
      expect(await s.live.submit(owner,s.request)).toBe("stale");
    }
  });
});
function mockPeer(call:Peer["call"]):Peer{
  return {alive:()=>true,call,notify:()=>{},close:()=>{}};
}
describe("local Grok ACP extension",()=>{
  it("fails closed without positive capability evidence and probes without a prompt or session",async()=>{
    const signal=new AbortController().signal;
    for(const code of [undefined,-32601,-32602,-32000]){
      const call=vi.fn(async()=>{throw new RpcFailure(code);});
      const peer=mockPeer(call);
      const caps=(meta:Payload)=>({agentCapabilities:{_meta:meta}});
      expect(await grokCanSteer(peer,{},signal)).toBe(false);
      expect(await grokCanSteer(peer,caps({"x.ai/interject":false}),signal)).toBe(false);
      expect(await grokCanSteer(peer,caps({"x.ai/interject":true}),signal)).toBe(true);
      expect(call).not.toHaveBeenCalled();
      expect(await grokCanSteer(peer,caps({"x.ai/capabilities":{}}),signal)).toBe(code===-32602);
      expect(call).toHaveBeenCalledExactlyOnceWith("_x.ai/interject",{},expect.any(AbortSignal));
    }
  });
  it("matches an echo by both session and generated id and never treats other messages as acknowledgements",async()=>{
    for(const which of ["otherSession","otherId","echo","malformed","unsupported","closed"]){
      const peer:Peer=mockPeer(async(method,p)=>{
        expect(method).toBe("_x.ai/interject");expect(p.sessionId).toBe("active");
        if(which==="unsupported")throw new RpcFailure(-32601);
        if(which==="closed")throw new RpcFailure();
        if(which==="malformed")return {status:"ok"};
        bridge.notify("_x.ai/session/interjection",{...p,...(which==="otherSession"?{sessionId:"other"}:which==="otherId"?{interjectionId:"other"}:{})});
        return {status:"queued"};
      });
      const bridge=grokSteering(peer,"active",new AbortController().signal,()=>true);
      expect(await bridge.send("text")).toBe(({echo:"received",unsupported:"refused",closed:"unknown",malformed:"unknown"} as Record<string,string>)[which]??"sent");
    }
  });
});
