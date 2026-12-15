import type { ProjectSummary,SessionActivity } from "../../src/web/protocol.js";
import { isRecord } from "./wire-check.js";

export type ParallelOwner="claude"|"codex"|"freevibe";
export interface CopyInfo {pid:string;parentPid:string;createdAt:number;index:number;group:string;files:number;skipped:number;unknownInitialCount?:boolean}
export interface CopyChoice {who:ParallelOwner;id:string;name:string}
/** Temporary delivery status only. The project event stream supersedes it.
 * Never keep the task text or a client grant in this list. */
export interface LaunchReport {
  state: "sending" | "accepted" | "refused" | "unknown";
  pick: CopyChoice;
  message?: string;
}
const deliveries = new Map<string, LaunchReport>();

export function recordDelivery(pid: string, value?: LaunchReport): void {
  if (value) deliveries.set(pid, value);
  else deliveries.delete(pid);
}
export function delivery(pid: string, project?: ProjectSummary): LaunchReport | undefined {
  const session = launches.get(pid)?.session;
  if (project && (projectStatus(project)!=="quiet" || project.live==="closed" ||
    session && project.currentSession && project.currentSession!==session)) deliveries.delete(pid);
  return deliveries.get(pid);
}
export function deliveryText(report: LaunchReport, es: boolean): string {
  switch(report.state) {
    case "sending": return es ? "Enviando…" : "Sending…";
    case "accepted": return es ? "Enviada" : "Sent";
    case "refused": return es ? "Sin enviar" : "Not sent";
    case "unknown": return es ? "Sin confirmación" : "Unconfirmed";
  }
}
export interface Comparison {original:string;proposal:string;saveAs?:{path:string;token:string}}
export interface Change {compare?:Comparison;kind:"add"|"edit"|"delete";path:string;conflict:boolean;diff?:string;token?:string}
interface Inspection {parentPid:string;changes:Change[];skipped:number}
const id=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{16}$/u.test(s);
const uint=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;

export function copyOf(raw:unknown):CopyInfo|undefined{
  if(!isRecord(raw)||!id(raw.pid)||!id(raw.parentPid)||raw.pid===raw.parentPid||!uint(raw.createdAt)||!uint(raw.files)||!uint(raw.skipped)||raw.unknownInitialCount!==undefined&&raw.unknownInitialCount!==true
    ||typeof raw.group!=="string"||!/^[a-f0-9]{24}$/u.test(raw.group)||!uint(raw.index)||raw.index<1||raw.index>3)return;
  return raw as unknown as CopyInfo;
}
export function copiesOf(v:unknown):CopyInfo[]|undefined {
  if(!isRecord(v)||!Array.isArray(v.copies)||v.copies.length>48)return;
  const seen=new Set<string>();
  const result=[];
  for(const item of v.copies){
    const copy=copyOf(item);
    if(!copy||seen.has(copy.pid))return;
    seen.add(copy.pid);result.push(copy);
  }
  return result.sort((a,b)=>b.createdAt-a.createdAt||a.index-b.index);
}
function isComparison(value:unknown,source:string){
  if(!isRecord(value)||typeof value.original!=="string"||typeof value.proposal!=="string"||
    value.original.length+value.proposal.length>320000)return false;
  const save=value.saveAs;
  if(save===undefined)return true;
  return isRecord(save)&&typeof save.path==="string"&&save.path!==source&&save.path.length<=200&&
    save.path.startsWith(source.slice(0,source.lastIndexOf("."))+"-")&&/^[ABC](?:-\d{1,2})?$/u.test(save.path.slice(source.lastIndexOf(".")+1,save.path.lastIndexOf(".")))&&
    save.path.slice(save.path.lastIndexOf("."))===source.slice(source.lastIndexOf("."))&&typeof save.token==="string"&&/^[A-Za-z0-9_-]{43}$/u.test(save.token);
}
export function reviewOf(v:unknown):Inspection|undefined{
  if(!isRecord(v)||!id(v.parentPid)||!Array.isArray(v.changes)||v.changes.length>600||!uint(v.skipped))return;
  for(const c of v.changes)if(!isRecord(c)||typeof c.path!=="string"||!c.path||c.path.length>200||
    !["add","edit","delete"].some(k=>k===c.kind)||typeof c.conflict!=="boolean"||
    c.compare!==undefined&&(!c.conflict||c.kind!=="add"||c.token!==undefined||c.diff!==undefined||!isComparison(c.compare,c.path))||
    c.diff!==undefined&&(typeof c.diff!=="string"||c.diff.length>320000)||
    c.token!==undefined&&(typeof c.token!=="string"||!/^[A-Za-z0-9_-]{43}$/u.test(c.token)||c.conflict||c.kind==="delete"||!c.diff))return;
  return v as unknown as Inspection;
}

let registry:CopyInfo[]=[];
const launches=new Map<string,CopyChoice & {session:string}>();
export const allCopies=()=>registry.slice();
export function registerCopies(copies:CopyInfo[]){
  registry=copies;
  const ids=new Set(copies.map(c=>c.pid));
  for (const map of [deliveries,launches]) for (const pid of map.keys()) if (!ids.has(pid)) map.delete(pid);
}
export function copyInfo(pid:string){return registry.find(c=>c.pid===pid);}
export function family(pid:string){return registry.filter(c=>c.parentPid===pid);}
export function rememberChoice(copy:CopyInfo,session:string,pick:CopyChoice){launches.set(copy.pid,{session,...pick});}
export function sentChoice(pid:string,session?:string){
  const found=launches.get(pid);
  return found?.session===session?found:undefined;
}
export const letter=(index:number)=>"ABC"[index-1]??"";
export const copyTitle=(index:number,es:boolean)=>(es?"Copia ":"Copy ")+letter(index);
export function displayName(project:Pick<ProjectSummary,"pid"|"name">,es:boolean){
  const found=copyInfo(project.pid);
  if(found)return copyTitle(found.index,es);
  const marker=/^Freevibe-([ABC])-[0-9a-f]{24}$/iu.exec(project.name);
  return marker?(es?"Copia ":"Copy ")+marker[1]:project.name;
}
export const isCopy=(pid:string,name?:string)=>!!copyInfo(pid)||!!name&&/^Freevibe-[ABC]-[0-9a-f]{24}$/iu.test(name);
export function projectStatus(p:ProjectSummary|undefined):SessionActivity["state"]|"waiting"|"quiet"{
  return p?.pendingPrompt?"waiting":p?.running?"running":p?.activity?.state??"quiet";
}
