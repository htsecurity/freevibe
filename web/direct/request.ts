import {planePost} from "../api.js";
import {isRecord} from "../project/wire-check.js";

export const direct=<T>(body:unknown,read:(v:unknown)=>T|undefined,closing=false)=>planePost("/app/api/direct",body,read,closing);

export function forget(ticket:string):void {
  void direct({action:"cancel",ticket},v=>isRecord(v)&&v.cancelled===true?true:undefined,true);
}
