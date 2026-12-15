import {reportOf} from "../project/guard-wire.js";
import {isRecord} from "../project/wire-check.js";
import type {Report, ReviewerName} from "../guardian/protocol.js";

export type Who=ReviewerName;
export type Mode="ask"|"app"|"change";
const access=["ready","signed-out","api","missing","disabled","unknown"] as const;
export type Access=typeof access[number];
export type Accounts=Record<Who,Access>;
export interface Output {
  text:string;
  unusable?:boolean;
  artifact?:{file:string;contents:string;patch?:string;report:Report};
}
export interface Job {
  who:Who;
  ticket:string;
  phase:"draft"|"working"|"done"|"failed"|"changed";
  chars:number;
  access?:Access;
  response?:Output;
  stats?:{input:number;output:number;cached?:number};
}

const valid=(s:unknown):s is Access=>access.some(x=>x===s);
const token=(s:unknown):s is string=>typeof s==="string" && /^[0-9a-f]{32}$/u.test(s);
const int=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
export function statusOf(d:unknown):Accounts|undefined {
  if(isRecord(d) && valid(d.codex) && valid(d.claude))return {codex:d.codex,claude:d.claude};
}
export function filesOf(d:unknown):{files:string[];partial:boolean}|undefined{
  if(isRecord(d)&&typeof d.partial==="boolean"&&Array.isArray(d.files)&&d.files.length<=3000&&
     d.files.every((x:unknown)=>typeof x==="string"&&x.length<=256))return {files:d.files,partial:d.partial};
}
export function previewOf(d:unknown):{ticket:string;packet:string}|undefined{
  if(isRecord(d)&&token(d.ticket)&&typeof d.packet==="string"&&d.packet.length<=58_000)return {ticket:d.ticket,packet:d.packet};
}
export function jobOf(d:unknown):Job|undefined{
  if(!isRecord(d)||!token(d.ticket)||(d.who!=="codex"&&d.who!=="claude")||!int(d.chars)||
      !(["draft","working","done","failed","changed"] as unknown[]).includes(d.phase)||
      (d.access!==undefined&&!valid(d.access)))return;
  const stats=d.stats;
  if(stats!==undefined && (!isRecord(stats)||!int(stats.input)||!int(stats.output)||(stats.cached!==undefined&&!int(stats.cached))))return;
  if(d.response!==undefined){
    const r=d.response;
    if(d.phase!=="done" || !isRecord(r)||typeof r.text!=="string"||r.text.length>64_000||(r.unusable!==undefined&&r.unusable!==true))return;
    if(r.artifact!==undefined){
      const a=r.artifact;
      if(!isRecord(a)||typeof a.file!=="string" || a.file.length>256 ||
        typeof a.contents!=="string"|| a.contents.length>32_000 || !reportOf(a.report) ||
        (a.patch!==undefined&&(typeof a.patch!=="string" || a.patch.length>35_000)))return;
    }
  }
  return d as unknown as Job;
}
