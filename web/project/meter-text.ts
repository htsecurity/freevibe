import type { ContextReading, WeekReading, WorkBoard } from "../../src/direct/work-types.js";
import type { ProjectModel } from "./model.js";
import { owner } from "./work-model.js";

export type MeterOwner=WorkBoard["owner"];
export interface MeterFace { value:string; meaning:string; detail:string; percent?:number }
type Translate=(es:string,en:string)=>string;
const locale=(es:boolean)=>es?"es-ES":"en-GB";
const number=(n:number,es:boolean)=>n.toLocaleString(locale(es),{maximumFractionDigits:1,useGrouping:true});
const pct=(n:number,es:boolean)=>(n>0&&n<1?"<1":n>99&&n<100?">99":number(Math.round(n),es))+"%";
const choose=(es:boolean):Translate=>(a,b)=>es?a:b;
function blank(tr:Translate,detail:string):MeterFace {
  return {value:"—",meaning:tr("Sin datos","Unavailable"),detail};
}
export function contextNow(chat:ProjectModel,who:MeterOwner,modelId?:string):ContextReading|undefined {
  const b=chat.work;
  const label=modelId?.split("/").at(-1)?.replace(/:(?:free|extended)$/u,"");
  if(who!=="freevibe"&&b?.owner===who&&b.context&&b.model===label&&
    (b.state==="running"||b.state==="done"&&!chat.turnActive))return b.context;
  const c=chat.status?.context;
  if(!c||!c.estimate)return;
  // The gateway's capacity does not apply to a connected account.
  const limit=who==="freevibe"&&!chat.status?.noModel&&c.limit?c.limit:undefined;
  return {source:"estimate",tokens:c.estimate,...(limit?{limit}:{})};
}
export function contextFace(c:ContextReading|undefined,es:boolean):MeterFace {
  const tr=choose(es);
  if(!c)return blank(tr,tr("Aún no hay una lectura de este chat.","No reading for this chat yet."));
  const percent=c.percent??(c.limit&&c.tokens!==undefined?c.tokens*100/c.limit:undefined);
  const estimated=c.source==="estimate";
  const mark=estimated?"≈":"";
  const tokens=c.tokens;
  const short=tokens===undefined?"":tokens>=1e6?number(tokens/1e6,es)+" M":tokens>=1000?number(tokens/1000,es)+" k":number(tokens,es);
  const count=tokens!==undefined?number(tokens,es)+(c.limit?tr(" de "," of ")+number(c.limit,es):"")+" tokens":c.limit?tr("Ventana de ","Window of ")+number(c.limit,es)+" tokens":"";
  const source=estimated?tr("Estimación solo del texto. No incluye imágenes ni datos internos del cliente.","Text estimate only. Excludes images and internal client data."):
    c.source==="input"?tr("Entrada de la última petición al modelo.","Input of the last model request."):tr("Última lectura de la ventana del agente.","Latest window reported by the agent.");
  const value=mark+(percent!==undefined?pct(percent,es):short+" tok");
  return {value,percent,meaning:(estimated?tr("Estimación de uso, ","Estimated usage, "):"")+
    (percent!==undefined?pct(percent,es)+tr(" usado"," used"):count),
    detail:[count?count+".":"",source,percent===undefined?tr("No se conoce la capacidad total.","Total capacity unknown."):""].filter(Boolean).join(" ")};
}
export function weeklyFace(r:WeekReading|undefined,who:MeterOwner,es:boolean,busy:boolean):MeterFace {
  const tr=choose(es);
  if(!r){
    if(busy)return {value:"…",meaning:tr("Consultando","Checking"),detail:tr("Consultando el cupo de ","Checking weekly usage for ")+owner[who]+"…"};
    const fallback=who==="freevibe"?tr("Esta ruta no comunica un cupo semanal de cuenta. El coste por API se muestra aparte.","This route has no account quota reading. API costs are shown separately."):
      who==="claude"?tr("Aparecerá si Claude comunica la semana durante la tarea. También puedes consultar /usage.","Shown when Claude reports the week while working. You can also request /usage."):
      tr("El cliente no ha confirmado un porcentaje semanal para esta cuenta y modelo.","The client has not confirmed a weekly percentage for this account and model.");
    return blank(tr,fallback);
  }
  const time=(ts:number,date=false)=>new Date(ts).toLocaleString(locale(es),{...(date?{day:"numeric",month:"short"}:{}),hour:"2-digit",minute:"2-digit"});
  const used=number(r.used,es)+"%"+tr(" usado"," used");
  const reset=r.reset?tr("Se renueva el ","Resets ")+time(r.reset,true)+". ":"";
  return {value:pct(r.used,es),meaning:used,percent:r.used,
    detail:tr("Queda un ","Remaining ")+number(100-r.used,es)+"%. "+reset+tr("Lectura de las ","Checked at ")+time(r.at)+"."};
}
