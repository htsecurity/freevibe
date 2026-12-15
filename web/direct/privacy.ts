import {sessionGet,sessionSet} from "../storage.js";
const key="freevibe.usageHidden";
let hidden=sessionGet(key)==="1";
const observers=new Set<()=>void>();
export const usageHidden=()=>hidden;
export function setUsageHidden(value:boolean):void {
  hidden=value;
  sessionSet(key,value?"1":"0");
  for(const notify of observers)notify();
}
export function onUsagePrivacy(listener:()=>void):void { observers.add(listener); }
