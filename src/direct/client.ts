import type { InputImage } from "./image-format.js";
import { claudeMessage, withCodexImages } from "./input-images.js";
import type { WorkObserver } from "./work-types.js";
import { reviewerArgs, reviewerPath, type Reviewer } from "../guardian/reviewer.js";
import { accessFrom, type Access, type Answer } from "./events.js";
import { nativeArgs, type NativePermission } from "./project-permissions.js";
import { withModel, type ModelSelection } from "./model-types.js";
import { confirmOptions, WorkflowUnavailable } from "./ultracode.js";
import { exchange, run } from "./process.js";

export { reviewerArgs as chatArgs } from "../guardian/reviewer.js";

export const statusArgs=(who:Reviewer):string[]=>who==="codex"?["login","status"]:["--safe-mode","auth","status","--json"];
export const loginArgs=(who:Reviewer):string[]=>who==="codex"?["login"]:["--safe-mode","auth","login","--claudeai"];

async function probe(client:string,who:Reviewer,project:string|undefined,signal:AbortSignal):Promise<Access> {
  let out="",err="";
  const code=await run({client,project,signal,args:statusArgs(who),ms:9_000,
    out:chunk=>(out+=chunk).length<=12_000,err:chunk=>(err+=chunk).length<=8_000});
  return accessFrom(who,code,out,err);
}

export async function account(who:Reviewer,root?:string,signal=AbortSignal.timeout(10_000)):Promise<Access> {
  try {
    const client=await reviewerPath(who,root);
    return client?await probe(client,who,root,signal):"missing";
  } catch {return "unknown";}
}

export async function beginLogin(who:Reviewer,signal:AbortSignal):Promise<Access> {
  const client=await reviewerPath(who);
  if(!client)return "missing";
  const current=await probe(client,who,undefined,signal);
  if(current!=="signed-out" || signal.aborted)return current;
  // Do not store or forward browser sign-in URLs, codes, callback data, profiles or any CLI output.
  await run({client,signal,args:loginArgs(who),ms:180_000});
  return signal.aborted?"unknown":probe(client,who,undefined,signal);
}

export type ClientResult = {access:Access;answer?:Answer};
/** Every send rechecks the credential method immediately before the single direct invocation. */
export async function directTurn(who:Reviewer,project:string|undefined,packet:string,signal:AbortSignal,
  enabled:()=>Promise<boolean>,progress:(length:number)=>void, native?:NativePermission, model?: ModelSelection, work?:WorkObserver,images?:readonly InputImage[],say?:(text:string)=>void):Promise<ClientResult> {
  const client=await reviewerPath(who,project);
  if(!client)return {access:"missing"};
  const access=await probe(client,who,project,signal);
  if(access!=="ready")return {access};
  if(signal.aborted || !packet.trim() || !(await enabled()) || await reviewerPath(who,project)!==client)return {access:"disabled"};
  if(native!==undefined && !project)return {access:"disabled"};
  const persistent=who==="codex" && model?.effort==="persistent";
  const execution=native===undefined ? {args:reviewerArgs(who),ms:persistent?null:model?.ultracode?30*60_000:155_000}
    :{args:nativeArgs(who,native),nativeProject:project,ms:persistent?null:30*60_000};
  const args=withModel(who,execution.args,model);
  if(model?.ultracode || model?.advisor) {
    if(who!=="claude" || !project || !await confirmOptions(client,project,args,model,signal)) throw new WorkflowUnavailable();
    if(signal.aborted || !await enabled() || await reviewerPath(who,project)!==client)return {access:"disabled"};
  }
  if(model?.ultracode)work?.({type:"confirmed-mode",mode:"ultracode"});
  if(model?.advisor)work?.({type:"confirmed-mode",mode:"advisor",id:model.advisor});
  work?.({type:"request-start",chars:packet.length});
  const send=(argv:string[],input:string)=>exchange({client,project,...execution,args:argv,signal,input},who,progress,work,say);
  const answer=!images?.length?await send(args,packet)
    :who==="claude"?await send([...args,"--input-format","stream-json"],claudeMessage(packet,images))
    :await withCodexImages(project,images,signal,async flags=>{
      if(args.at(-1)!=="-"||!await enabled()||await reviewerPath(who,project)!==client)return;
      return send([...args.slice(0,-1),...flags,"-"],packet);
    });
  return {access,...(answer?{answer}:{})};
}
