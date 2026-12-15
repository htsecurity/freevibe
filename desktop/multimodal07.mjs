import {expect} from "@playwright/test";
import {join} from "node:path";
import {writeFile,mkdir,readFile,unlink} from "node:fs/promises";
import {illustrations,isolated,setupEditor,sha} from "./editor07-fixture.mjs";

const script=String.raw`
const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2);
const emit=data=>process.stdout.write(JSON.stringify(data)+"\n");
if(args.includes("whoami")){emit({isAuthenticated:true});process.exit(0);}
if(!args.includes("agent")||!args.includes("stdio")||args[args.indexOf("--permission-mode")+1]!=="default")process.exit(9);
const fixture=p=>path.join(process.env.HOME,p);
const sessionId="isolated-multimodal-client";
const info={sessionId,configOptions:[
 {id:"model",type:"select",category:"model",currentValue:"grok-4.7",options:[{value:"grok-4.7",name:"Grok 4.7"}]},
 {id:"mode",type:"select",currentValue:"default",options:[{value:"default",name:"Default"}]},
]};
const rpc=packet=>emit({jsonrpc:"2.0",...packet}),done=(id,result)=>rpc({id,result});
const update=(sid,data)=>rpc({method:"session/update",params:{sessionId:sid,update:data}});
const image=!fs.existsSync(fixture("no-vision"));
require("node:readline").createInterface({input:process.stdin}).on("line",async line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==="initialize")return done(id,{protocolVersion:1,agentCapabilities:{promptCapabilities:{image}}});
 if(method==="session/new")return done(id,info);
 if(method==="session/cancel")return process.exit(0);
 if(method!=="session/prompt")return;
 fs.appendFileSync(fixture("prompt-count"),"1");
 if(!image||params.sessionId!==sessionId||!params.prompt[0]?.text?.includes("Calendario"))process.exit(10);
 const parts=params.prompt.filter(it=>it.type==="image");
 const hashes=parts.map(p=>({mime:p.mimeType,sha:require("node:crypto").createHash("sha256").update(Buffer.from(p.data,"base64")).digest("hex")}));
 fs.writeFileSync(fixture("grok.json"),JSON.stringify({hashes,cwd:process.cwd()}));
 update(sessionId,{sessionUpdate:"usage_update",size:50000,used:9500});
 update("other-chat",{sessionUpdate:"usage_update",size:3000,used:3000});
 const until=Date.now()+14000;
 while(!fs.existsSync(fixture("continue"))&&Date.now()<until)await new Promise(r=>setTimeout(r,80));
 update(sessionId,{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"He recibido el calendario y las dos referencias."}});
 return done(id,{stopReason:"end_turn",usage:{inputTokens:260000,outputTokens:20}});
});
`;
export default async function multimodal(qa){
 const {home,page,status,capture}=qa;
 if(!isolated(home))throw Error("New QA profile required");
 const bin=join(home,".local","bin");
 await mkdir(bin,{recursive:true});
 await writeFile(join(bin,"grok"),"#!/usr/bin/env node\n"+script,{mode:0o700,flag:"wx"});
 const {loc,root,find,post,editor,transfer,done}=await setupEditor(qa);
 const images=loc(".attachment-image");
 const note=loc("#attachment-status");
 const [png,jpeg]=await illustrations(page);
 await loc("#agent-trigger").click();await loc("#proj-agent-grok").click();
 await expect(loc('[data-client-model="grok-4.7"]')).toHaveAttribute("aria-pressed","true");
 await loc("#agent-acp-use").click();
 await expect(loc("#proj-composer")).toHaveAttribute("data-agent","grok");
 await editor.fill("Calendario de reservas. Cuéntame qué cambia.");
 await transfer([png,jpeg]);
 await expect(images).toHaveCount(2);
 await expect(note).toContainText("Grok Build");
 expect(post).toEqual([]);
 const count=async()=>readFile(join(home,"prompt-count"),"utf8").catch(()=>"");
 await writeFile(join(home,"no-vision"),"1");
 const refused=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/input-rich"));
 await editor.press("Enter");
 expect((await refused).status()).toBe(409);
 await expect(editor).toHaveValue(/Calendario de reservas/);
 await expect(images).toHaveCount(2);
 expect(await count()).toBe("");
 await capture("30-Cambio-de-capacidad");
 await unlink(join(home,"no-vision"));
 await loc("#proj-send").click();
 const got=await find("grok");
 expect(got.hashes).toEqual([png,jpeg].map(p=>({mime:p.mimeType,sha:sha(Buffer.from(p.data64,"base64"))})));
 expect(got.cwd).toEqual(root);
 const context=loc("#live-meters b").first();
 await expect(context).toHaveText("19%");
 await expect(loc("#proj-work")).toHaveAttribute("data-status","running");
 await capture("31-Contexto-ACP");
 await writeFile(join(home,"continue"),"1");
 await done();
 await expect(context).toHaveText("19%");
 await expect(images).toHaveCount(0);
 expect(await count()).toBe("1");
 status.checks.push({simulation:true,client:"Grok (ACP)",revokedImageCapabilityBeforeStart:true,retainedOnRejection:true,received:got.hashes,context:19,otherSessionIgnored:true});
}
