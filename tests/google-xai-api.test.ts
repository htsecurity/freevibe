import { describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { gatewayFreeCheck } from "../src/agent/session-setup.js";
import { consentFor } from "../src/agent/service/consent.js";
import { canonicalCalls, toWireMessage } from "../src/agent/history.js";
import { signatureOf } from "../src/agent/client/tool-continuation.js";
import type { ChatEvent, ChatRequest, Transport, WireMessage } from "../src/agent/types.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import { userConfigSchema } from "../src/lib/config.js";
import { discoverAllReadyModels, clearLiveCatalogCache } from "../src/providers/live-catalog.js";
import { knownModelPrice, clearLiveModelPrices } from "../src/agent/orchestrator/pricing.js";

const catalog = await loadCatalogFrom(bundledCatalogDir());
const providers = [
  ["gemini", "gemini-4-hydrogen", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "GEMINI_API_KEY"],
  ["xai", "grok-4.7", "https://api.x.ai/v1/chat/completions", "XAI_API_KEY"],
] as const;
const user = { role:"user", content:"¿Está libre la pista Norte a las seis?" } as const;
const tool = {type:"function",function:{name:"horario", description:"Comprueba una hora",parameters:{type:"object",properties:{hora:{type:"string"}}}}} as const;
const packet = (id: string, delta: unknown, finish: string | null = null) =>
  "data: " + JSON.stringify({ model:id,choices:[{index:0,delta,finish_reason:finish}] }) + "\n\n";
const counts = 'data: {"choices":[],"usage":{"prompt_tokens":140,"completion_tokens":12,"total_tokens":152}}\n\ndata: [DONE]\n\n';
const opaque = "example_temporary_continuation=";
const config = userConfigSchema.parse({token:"fv-local-api-mock-0123456789",maxAttempts:1,disabledProviders:catalog.providers.filter(p=>p.id!=="gemini"&&p.id!=="xai").map(p=>p.id)});
const keys = Object.fromEntries(providers.map(([provider,,,key])=>[key,{value:"synthetic-"+provider,source:"env" as const}]));
const runtime = {catalog,config,keys};
async function exchange(transport:Transport, request:ChatRequest){
  const events:ChatEvent[]=[];
  for await (const event of transport.send(request,AbortSignal.timeout(6000))) events.push(event);
  return events;
}
describe.each(providers)("Direct API with upstream replaced locally · %s", (provider,model,url) => {
  const ref = provider+"/"+model;
  it("streams a tool call, keeps private continuation data on the original connection and reports tokens",async()=>{
    let n=0;
    const outgoing:unknown[]=[];
    const addresses:string[]=[];
    const auth:string[]=[];
    const fetchImpl:FetchLike=async (input,init)=>{
      addresses.push(input);
      auth.push(new Headers(init.headers).get("authorization")??"");
      const body=JSON.parse(String(init.body)) as Record<string,unknown>;
      outgoing.push(body);
      const id=String(body.model);
      const bytes=++n===1
        ? packet(id,{role:"assistant",tool_calls:[{index:0,id:"native-id",type:"function",
            function:{name:"horario",arguments:'{"hora":"18'},extra_content:{google:{thought_signature:opaque},unrelated:"discard-me"}}]})
          +packet(id,{tool_calls:[{index:0,function:{arguments:':00"}'}}]},"tool_calls")+counts
        : packet(id,{role:"assistant",content:"Pista "})+packet(id,{content:"ocupada."},"stop")+counts;
      return new Response(bytes,{headers:{"content-type":"text/event-stream"}});
    };
    const gateway=await startEmbeddedGateway({load:async()=>runtime,fetchImpl,usagePath:false});
    try{
      const events=await exchange(gateway.transport,{model:ref,messages:[user],stream:true,tools:[tool]});
      expect(events).toContainEqual(expect.objectContaining({type:"served",provider,model}));
      const result=events.find(e=>e.type==="finish");
      expect(result).toMatchObject({reason:"tool_calls",toolCalls:[{name:"horario",args:'{"hora":"18:00"}'}]});
      if(!result)throw new Error("Missing tool result");
      const calls=canonicalCalls(result.toolCalls,[]);
      expect(JSON.stringify({events,calls})).not.toMatch(/discard-me|example_temporary|synthetic-/u);
      const messages:WireMessage[]=[user,toWireMessage({role:"assistant",text:"",toolCalls:calls,origin:{provider,model}}),
        {role:"tool",tool_call_id:calls[0]?.id??"",content:'{"libre":false}'}];
      const follow=await exchange(gateway.transport,{model:ref,messages,stream:true,tools:[tool]});
      expect(follow.filter(e=>e.type==="text").map(e=>e.text).join("")).toBe("Pista ocupada.");
      expect(follow).toContainEqual(expect.objectContaining({type:"finish",usage:expect.objectContaining({prompt:140,completion:12})}));
      expect(outgoing[0]).toMatchObject({model,tools:[tool],stream:true});
      expect(addresses).toEqual([url,url]);
      expect(auth).toEqual(["Bearer synthetic-"+provider,"Bearer synthetic-"+provider]);
      const replay=JSON.stringify(outgoing[1]);
      expect(replay).not.toMatch(/discard-me|freevibe_origin|native-id/u);
      expect(replay.includes(opaque)).toBe(provider==="gemini");
      const [other,otherModel]=providers[provider==="xai"?0:1];
      await exchange(gateway.transport,{model:other+"/"+otherModel,messages,stream:true});
      expect(outgoing[2]).toMatchObject({model:otherModel,stream:true});
      expect(JSON.stringify(outgoing[2])).not.toMatch(/example_temporary|discard-me|freevibe_origin|synthetic-/u);
    }finally{await gateway.close()}
  });

  it.each([401,429])("surfaces %i without provider fallback, raw secrets or misleading success",async(status)=>{
    const seen:string[]=[];
    const gateway=await startEmbeddedGateway({load:async()=>runtime,usagePath:false,fetchImpl:async input=>{
      seen.push(input);
      return Response.json({error:{message:status===401?"Unauthorized":"Rate limit reached"}},{status,headers:{"retry-after":"1"}});
    }});
    try{
      const events=await exchange(gateway.transport,{model:ref,stream:true,messages:[user]});
      expect(seen).toEqual([url]);
      expect(events.at(-1)?.type).toBe("error");
      expect(JSON.stringify(events)).not.toMatch(/synthetic-|api_key|Bearer/iu);
    }finally{await gateway.close()}
  });
});

it("separates free-tier candidates, metered Google and xAI APIs from subscriptions",async()=>{
  clearLiveCatalogCache();clearLiveModelPrices();
  const fetchImpl:FetchLike=async input=>{
    const ids=input.includes("googleapis.com")?["gemini-4-hydrogen","gemini-4-neon","gemini-4-carbon","gemini-999-unknown"]:["grok-4.7"];
    return Response.json({data:ids.map(id=>({id,supported_parameters:["tools"]}))});
  };
  try{
    const live=await discoverAllReadyModels(runtime,{fetchImpl});
    const gateway={runtime:()=>runtime,localWindow:()=>undefined,localInfo:()=>undefined};
    const price=gatewayFreeCheck(gateway,()=>live);
    for(const [provider,id,usd] of [["xai","grok-4.7",8],["gemini","gemini-4-neon",18],["gemini","gemini-4-carbon",24]] as const) {
      const ref=provider+"/"+id;
      expect(live.find(m=>m.ref===ref)?.isFree).toBe(false);
      expect(consentFor(ref,live,runtime).kind).toBe("paid");
      expect(price.costOf({provider,model:id,promptTokens:1_000_000,completionTokens:1_000_000,cachedTokens:0})).toBe(usd);
    }
    expect(live.find(m=>m.ref==="gemini/gemini-999-unknown")?.isFree).toBe(false);
    expect(knownModelPrice("gemini/gemini-4-hydrogen")?.isFree).toBe(true);
    expect(signatureOf({google:{thought_signature:"not an opaque payload"}})).toBeUndefined();
    expect(signatureOf({google:{thought_signature:"x".repeat(65537)}})).toBeUndefined();
  }finally{clearLiveCatalogCache();clearLiveModelPrices()}
});
