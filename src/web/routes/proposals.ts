import { randomBytes } from "node:crypto";
import { z } from "zod";
import { eligibleText, inspectSolution, selectable, taskPacket, type Clean, type Solution } from "../../guardian/proposals.js";
import { snapshot, type Snapshot } from "../../guardian/snapshot.js";
import { reviewerPath, reviewSnapshot, type Reviewer } from "../../guardian/reviewer.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { projectPath } from "../schemas.js";
import { liveProject } from "./project-access.js";
import { verifyPlan } from "./review-plan.js";
import type { RouteContext, RouteSpec } from "./types.js";

const token=z.string().regex(/^[0-9a-f]{32}$/u);
const body=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("files")}),
  z.strictObject({action:z.literal("prepare"),path:z.string().min(1).max(256),task:z.string().trim().min(1).max(360),lang:z.enum(["es","en"])}),
  z.strictObject({action:z.literal("run"),ticket:token,confirm:z.literal(true),planOnly:z.boolean().default(true)}),
  z.strictObject({action:z.enum(["poll","cancel"]),ticket:token}),
  z.strictObject({action:z.literal("take"),ticket:token,who:z.enum(["codex","claude"])}),
]);
const both=["codex","claude"] as const;
type Phase="working"|"invalid"|"failed"|"ready";
type Lane={phase:Phase;solution?:Solution};
interface Job {
  owner:string;ticket:string;path:string;identity:string;source:string;packet:string;
  expires?:NodeJS.Timeout;until:number;controller:AbortController;
  lanes?:Record<Reviewer,Lane>;
}
const jobs=new WeakMap<LiveProject,Job>();
const preparing=new WeakSet<LiveProject>();
const subscribed=new WeakSet<LiveProject>();
const expired=()=>new PlaneError(409,"refused",{es:"La comparación ha caducado o se ha cerrado. Vuelve a prepararla.",en:"This comparison expired or was closed. Prepare it again."});
const changed=()=>new PlaneError(409,"refused",{es:"Ha cambiado el archivo o ya no es apto. Prepara otra comparación con la versión actual.",en:"The file changed or is no longer eligible. Start over with the current version."});
const busy=()=>new PlaneError(409,"busy",{es:"Ya hay una comparación en marcha en esta carpeta.",en:"A comparison is already in progress in this folder."});
const missing=()=>new PlaneError(409,"refused",{es:"Necesitas Codex y Claude Code disponibles en la terminal y habilitados en Freevibe.",en:"Codex and Claude Code must both be available in the terminal and enabled in Freevibe."});

function dispose(p:LiveProject,j:Job):void {
  if(jobs.get(p)!==j) return;
  clearTimeout(j.expires);
  j.controller.abort();
  jobs.delete(p);
}
function expiry(p:LiveProject,j:Job,ttl:number):void {
  clearTimeout(j.expires);
  j.until=Date.now()+ttl;
  j.expires=setTimeout(()=>dispose(p,j),ttl);
  j.expires.unref();
}
function subscribe(project:LiveProject):void {
  if(subscribed.has(project)) return;
  subscribed.add(project);
  void project.ended().then(()=>{
    const job=jobs.get(project);
    if(job) dispose(project,job);
    subscribed.delete(project);
  });
}
async function sourceFor(p:LiveProject):Promise<Snapshot> {
  try {return await snapshot(p.root,undefined,"code");} catch {throw changed();}
}
async function enabled(services:RouteContext["services"],root:string):Promise<Reviewer[]> {
  const available: Reviewer[]=[];
  if ((await services.features()).webShell) {
    for(const who of both) if(await reviewerPath(who,root)) available.push(who);
  }
  return available;
}

function status(job:Job) {
  function card(who:Reviewer) {
    const lane=job.lanes?.[who];
    const solution=lane?.solution;
    return solution ? {who,phase:"ready",summary:solution.summary,report:solution.report,text:solution.text} :
      {who,phase:lane?.phase ?? "working"};
  }
  return {ticket:job.ticket,lanes:both.map(card)};
}

/** Separate read-only processes. One malformed or slow reply cannot hide the other answer. */
async function propose(project:LiveProject, job:Job, who:Reviewer, redact:Clean):Promise<void> {
  const lane=job.lanes?.[who];
  if(!lane) return;
  try {
    const text=await reviewSnapshot(who,project.root,job.packet,job.controller.signal);
    if(job.controller.signal.aborted) return;
    const result=await inspectSolution(job.path,job.source,text,redact);
    if(job.controller.signal.aborted) return;
    lane.solution=result;
    lane.phase=result?"ready":"invalid";
  } catch {lane.phase="failed";}
}

async function proposals(context:RouteContext):Promise<void> {
  const input=requireValid(body,context.body);
  const project=liveProject(context);
  const {services,res}=context;
  const owner=context.session?.key;
  if(project.chatOnly || !owner) throw new PlaneError(403,"forbidden",{es:"Abre un proyecto con archivos.",en:"Open a project with files."});
  const redact:Clean=s=>services.redact(project.session.redact(s));
  const live=()=>services.auth.hasLiveSession(owner) && services.hub.live(project.pid)===project;
  const prior=jobs.get(project);
  if(input.action==="cancel") {
    if (prior?.owner===owner && prior.ticket===input.ticket) dispose(project,prior);
    sendOk(res,{closed:true});
    return;
  }
  if(input.action==="poll") {
    if(prior?.owner!==owner || prior.ticket!==input.ticket || !prior.lanes || Date.now()>=prior.until) throw expired();
    sendOk(res,status(prior));
    return;
  }
  if(preparing.has(project)) throw busy();
  preparing.add(project);
  try {
    if(input.action==="files") {
      const reviewers=await enabled(services,project.root);
      if(reviewers.length!==2) {sendOk(res,{reviewers,files:[],partial:false});return;}
      const files=await sourceFor(project);
      const names=Array.from(files.files.keys()).filter(path=>selectable(files,path,redact)!==undefined).sort();
      sendOk(res,{reviewers,files:names,partial:files.partial});
      return;
    }
    if(input.action==="prepare") {
      if(prior && services.auth.hasLiveSession(prior.owner) && (prior.owner!==owner || both.some(w=>prior.lanes?.[w].phase==="working"))) throw busy();
      if((await enabled(services,project.root)).length!==2) throw missing();
      const files=await sourceFor(project);
      const source=selectable(files,input.path,redact);
      if(!source || !eligibleText(input.task,redact)) throw new PlaneError(409,"refused",{
        es:"El archivo o la tarea no se pueden compartir completos. Comprueba el tamaño y quita cualquier dato privado.",
        en:"This file or task cannot be shared in full. Check its size and remove any private data.",
      });
      if(!live() || res.destroyed) throw expired();
      if(prior) dispose(project,prior);
      const packet=taskPacket(input.path,source,input.task,input.lang);
      const job:Job={owner,ticket:randomBytes(16).toString("hex"),identity:files.identity,path:input.path,source,packet,controller:new AbortController(),until:0};
      jobs.set(project,job);
      subscribe(project);
      expiry(project,job,120_000);
      sendOk(res,{ticket:job.ticket,packet});
      return;
    }
    if(!prior || prior.owner!==owner || prior.ticket!==input.ticket || Date.now()>=prior.until) throw expired();
    if(input.action==="run") {
      if(prior.lanes) throw expired();
      if(!(await services.features()).webShell) throw missing();
      // Verify BOTH first. If either account fails, neither receives the file or a billable request.
      try {
        for(const reviewer of both) {
          if(jobs.get(project)!==prior || !live() || res.destroyed || Date.now()>=prior.until) throw expired();
          await verifyPlan({reviewer,planOnly:input.planOnly},project.root);
        }
      } catch(error) {
        dispose(project,prior);
        throw error;
      }
    }
    const files=await sourceFor(project);
    if(files.identity!==prior.identity || selectable(files,prior.path,redact)!==prior.source || redact(prior.packet)!==prior.packet) {
      dispose(project,prior);
      throw changed();
    }
    if(input.action==="take") {
      const result=prior.lanes?.[input.who].solution;
      if(jobs.get(project)!==prior || !result || !live() || Date.now()>=prior.until || redact(result.patch)!==result.patch) throw expired();
      sendOk(res,{patch:result.patch});
      return;
    }
    if((await enabled(services,project.root)).length!==2) throw missing();
    if(jobs.get(project)!==prior || !live() || res.destroyed || Date.now()>=prior.until) throw expired();
    prior.lanes={codex:{phase:"working"},claude:{phase:"working"}};
    expiry(project,prior,10*60_000);
    for(const who of both) void propose(project,prior,who,redact);
    sendOk(res,status(prior));
  } finally {preparing.delete(project);}
}

export const PROPOSAL_ROUTES:readonly RouteSpec[]=[
  {method:"POST",path:projectPath("proposals"),access:"session",bodyLimit:WEB_SMALL_BODY_BYTES,handle:proposals},
];
