import { randomUUID } from "node:crypto";
import type { TurnInstruction } from "../../agent/types.js";
import type { ClientRef } from "../../agent/service/prompt-broker.js";
import type { AcpPlan } from "../../direct/acp-session.js";
import type { AcpSelection } from "../../direct/acp-types.js";
import type { Delivery, SendDuringTurn } from "../../direct/grok-steering.js";
import type { WorkBoard } from "../../direct/work-types.js";
import { stripTerminal } from "../../lib/sanitize.js";

export interface SteerRequest {
  sessionId:string;
  turn:string;
  clientMsgId:string;
  acp:AcpSelection;
  text?:string;
  itemId?:string;
}
interface Item { text:string; by:ClientRef; plan:AcpPlan }
interface Ports {
  plan:AcpPlan;
  owner:ClientRef;
  available:(session:string)=>boolean;
  queued:(id:string)=>Item|undefined;
  remove:(id:string)=>boolean;
  offer:(offer:WorkBoard["steer"])=>void;
  clean:(text:string)=>string;
  latestStep:()=>number;
  accepted:(text:string,id:string,status:"sent"|"received",after:number)=>void;
  held:(text:string,reason:"refused"|"unknown")=>void;
}
const matches=(a:AcpSelection|undefined,b:AcpSelection|undefined)=>!!a&&!!b
  && a.who==="grok"&&a.who===b.who&&a.grant===b.grant&&a.model===b.model&&a.level===b.level;
const same=(a:ClientRef,b:ClientRef)=>a.kind==="web"&&b.kind==="web"&&a.id!==""&&a.id===b.id;
const plain=(text:string)=>!!text.trim()&&text.length<=8000&&!/^[!/]/u.test(text.trimStart())
  && !/(?:^|\s)@\S/u.test(text) && stripTerminal(text)===text;

export type TurnSteering = ReturnType<typeof turnSteering>;

/** This object lives for just one run. A second click cannot spawn another
 * run. A different chat, agent, account grant, or pending permission can't
 * acquire its sender. The original queue item never comes from the browser. */
export function turnSteering(p:Ports) {
  const turn=randomUUID();
  const selection=p.plan.selection;
  const messages:TurnInstruction[]=[];
  let send: SendDuringTurn|undefined;
  let flight:Promise<Delivery>|undefined;
  const receipts=new Map<string,{key:string;result:Promise<Delivery>}>();
  const candidate=(id:string)=>{
    const row=p.queued(id);
    return row && same(row.by,p.owner) && matches(selection,row.plan.selection) && !row.plan.images?.length
      && plain(row.text) ? row : undefined;
  };
  function offer(next:SendDuringTurn|undefined) {
    send=next;
    const visible=next&&selection?.who==="grok"&&receipts.size<32;
    p.offer(visible?{id:turn,model:selection.model,level:selection.level}:undefined);
  }

  async function submit(by:ClientRef, input:SteerRequest):Promise<Delivery|"stale"> {
    if(input.turn!==turn || !same(p.owner,by) || !matches(selection,input.acp)
      || (input.itemId===undefined)===(input.text===undefined))return "stale";
    const {itemId}=input;
    const key=JSON.stringify([input.sessionId,input.text,itemId]);
    const old=receipts.get(input.clientMsgId);
    if(old)return key===old.key ? old.result : "stale";
    if(!send || flight || receipts.size>=32 || !p.available(input.sessionId))return "stale";
    const queued=itemId ? candidate(itemId):undefined;
    const value=queued?.text??input.text;
    const queuedBy=queued?.by;
    const queuedPlan=queued?.plan;
    if(!value||!plain(value))return "stale";
    // Install the idempotency record before the asynchronous checks. Even two
    // calls arriving in the same tick share the exact same invocation.
    const handler=send;
    const attempt=async ():Promise<Delivery>=>{
      if(!await p.plan.enabled().catch(()=>false) || (queued&&!await queued.plan.enabled().catch(()=>false))
        || send!==handler || !p.available(input.sessionId))return "refused";
      const text=p.clean(value);
      if(!plain(text))return "refused";
      if(queued && itemId){
        const current=candidate(itemId);
        if(!current || current.by!==queuedBy || current.plan!==queuedPlan || current.text!==value)return "refused";
      }
      // Nothing awaits between claiming this exact item and writing to the
      // already-running peer. Auto-drain and Edit cannot also consume it.
      if(itemId && !p.remove(itemId))return "refused";
      let delivery:Delivery;
      try {delivery=await handler(text);} catch {delivery="unknown";}
      if(delivery==="sent"||delivery==="received"){
        const after=p.latestStep();
        messages.push({text,during:delivery,after});
        p.accepted(text,input.clientMsgId,delivery,after);
      }else if(queued)p.held(value,delivery);
      return delivery;
    };
    flight=attempt().finally(()=>{flight=undefined;});
    receipts.set(input.clientMsgId,{key,result:flight});
    if(receipts.size===32)p.offer(undefined);
    return flight;
  }
  return {
    offer,submit,
    eligible:(id:string)=>!!send&&!!candidate(id),
    // Close first. Pending RPCs are settled by peer.close or the short RPC
    // deadline before committing the turn and draining ordinary messages.
    async finish() {
      if(send)offer(undefined);
      await flight;
      return messages.splice(0);
    },
  };
}
