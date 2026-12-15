import {randomBytes} from "node:crypto";
import type {Reviewer} from "../guardian/reviewer.js";

import type { ProjectPermission } from "./permission-types.js";
export { projectPermissions, type ProjectPermission } from "./permission-types.js";
export type NativePermission=Exclude<ProjectPermission,"ask"|"plan"|"auto-edit">;
export function isNativeMode(mode:ProjectPermission):mode is NativePermission {
  return mode!=="ask" && mode!=="plan" && mode!=="auto-edit";
}
export function validPermission(who:Reviewer,mode:ProjectPermission):boolean {
  if(mode==="claude-auto" || mode==="dont-ask")return who==="claude";
  if(mode==="workspace" || mode==="review")return who==="codex";
  return true;
}

/** A consent belongs to the requesting tab, the live project and its current conversation.
 * Nothing is written to app settings, the transcript, browser storage or a CLI profile. */
const grants=new WeakMap<object,Map<string,{owner:string;session:string;who:Reviewer;mode:NativePermission}>>();
export function grantNative(project:object,owner:string,session:string,who:Reviewer,mode:NativePermission):string {
  if(!validPermission(who,mode)||!owner||!session)throw new Error("Unbound permission");
  const tokens=grants.get(project)??new Map();
  const token=randomBytes(32).toString("base64url");
  const first=tokens.keys().next();
  if(tokens.size>=128 && !first.done)tokens.delete(first.value);
  tokens.set(token,{owner,session,who,mode});grants.set(project,tokens);
  return token;
}
export function hasNativeGrant(project:object,owner:string|undefined,session:string|undefined,who:Reviewer,mode:NativePermission,token?:string):boolean {
  const grant=token?grants.get(project)?.get(token):undefined;
  return !!grant && grant.owner===owner && grant.session===session && grant.who===who && grant.mode===mode;
}

/** These args are fixed here. A browser cannot provide flags, an executable, or a working directory. */
export function nativeArgs(who:Reviewer,mode:NativePermission):string[] {
  if(!isNativeMode(mode)||!validPermission(who,mode))throw new Error("Incompatible project permission");
  if(who==="claude"){
    const permission=mode==="full-access"?"bypassPermissions":mode==="claude-auto"?"auto":"dontAsk";
    return ["-p","--safe-mode","--strict-mcp-config","--no-session-persistence","--permission-mode",permission,
      "--permission-prompts","none","--output-format","stream-json","--verbose"];
  }
  return ["exec","--ephemeral","--ignore-user-config","--skip-git-repo-check",
    ...(mode==="review"?["--approve-for-me"]:["--sandbox",mode==="full-access"?"danger-full-access":"workspace-write","-c",'approval_policy="never"']),
    "--disable","plugins","--disable","apps","--disable","hooks","-c","agents.enabled=false","-c","analytics.enabled=false","--color","never","--json","-"];
}
