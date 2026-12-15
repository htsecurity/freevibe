/** Current text is opt-in. The client can only request a server-issued row for this
 * instance of a resumed conversation. Never search by basename, trust a browser path,
 * reconstruct a historic diff, or fall back from a sandbox to the host directory. */
import { randomBytes } from "node:crypto";
import type { LiveProject } from "../live-project.js";
import type { ChangedFileWire } from "../protocol.js";
import { permittedName, textAt } from "./parallel-files.js";

const saved = new WeakMap<LiveProject,{session:string; rows:ChangedFileWire[]}>();
export function savedEntries(project:LiveProject):readonly ChangedFileWire[]{
  const session=project.session.sessionId();
  if(!session||project.chatOnly||!project.session.resumed()||project.session.service.sandbox.current()){
    saved.delete(project);return [];
  }
  const active=new Set(project.session.service.changedFiles().map(f=>f.path));
  const names=[...new Set(project.session.restoredPaths?.()??[])].slice(-12)
    .filter(p=>permittedName(p)&&project.session.redact(p)===p&&!active.has(p)).reverse();
  const prior=saved.get(project);
  if(prior?.session===session&&prior.rows.length===names.length&&prior.rows.every((row,i)=>row.path===names[i]))return prior.rows;
  const rows=names.map((path,i)=>({
    index:900_000_000+i, current:randomBytes(32).toString("base64url"), path, added:0,removed:0,
  }));
  saved.set(project,{session,rows});
  return rows;
}

export async function savedText(project:LiveProject,index:number,ticket:string):Promise<string|undefined>{
  const row=saved.get(project)?.rows.find(r=>r.index===index&&r.current===ticket);
  if(!row)return;
  const live=()=>project.idle()&&savedEntries(project).includes(row);
  if(!live())return;
  try {
    const file=await textAt(project.root,row.path,{redact:project.session.redactFile??project.session.redact,live});
    if(file&&live())return file.bytes.toString("utf8");
  } catch { /* Missing, ignored, private, stale and oversize entries are all unavailable. */ }
  return;
}
