import type { AcpSelection } from "../../src/direct/acp-types.js";
import type { ProjectModel } from "./model.js";
import { isRecord } from "./wire-check.js";

export type Confirmation={delivery:"sent"|"received"|"refused"|"unknown";draftPending?:boolean};
export function confirmation(value:unknown):Confirmation|undefined{
  if(!isRecord(value) || !["sent","received","refused","unknown"].includes(String(value.delivery))
    || typeof value.delivery!=="string" || (value.draftPending!==undefined && typeof value.draftPending!=="boolean"))return;
  return {delivery:value.delivery as Confirmation["delivery"],draftPending:value.draftPending===true};
}
export function liveTarget(model:ProjectModel|undefined,selection:AcpSelection|undefined){
  const work=model?.work;
  const offer=work?.steer;
  if(!model?.turnActive || !model.sessionId || model.pending.length || !offer || work?.state!=="running"
    || work.owner!=="grok" || work.problem || selection?.who!=="grok"
    || offer.model!==selection.model || offer.level!==selection.level || model.status?.sandbox
    || model.status?.mode==="plan" || model.parallel) return;
  return {turn:offer.id,sessionId:model.sessionId,acp:selection};
}
export const simpleText=(text:string)=>!!text && text.length<=8000 && !/^[!/]/u.test(text)
  && !/(?:^|\s)@\S/u.test(text);
export const steerCopy=(language:string)=>{
  const es=language==="es";
  return {
    now:es?"Enviar ahora":"Send now",
    tip:es?"Enviar a la tarea en curso. Grok decide en qué paso puede aplicarlo.":"Send to the current task. Grok decides when it can apply the update.",
    queue:es?"Poner en cola para después · Intro":"Queue for later · Enter",
    refused:es?"Grok no aceptó el mensaje. Revisa el borrador y la cola.":"Grok declined the update. Check your draft and queue.",
    unknown:es?"Envío sin confirmar. Revisa el chat y la cola antes de repetirlo.":"Delivery unconfirmed. Check the chat and queue before sending again.",
    sent:es?"Enviado a Grok durante la tarea":"Sent to Grok during the task",
    received:es?"Recibido por Grok durante la tarea":"Received by Grok during the task",
  };
};
