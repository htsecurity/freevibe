// Read-only offline compatibility check. Uses the signed local app and an empty HOME.
// Run inside a loopback-only process. Does not select a provider, prompt or start login.
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
import {workspace} from "./sesion.mjs";
import {execFileSync} from "node:child_process";
export default async function trial(qa){
 const {home,context,page,capture,status}=qa;
 if(process.env.QA_HOME||!home.includes("Perfil de prueba ")||process.env.FV_CATALOG_OFFLINE!=="1")
   throw Error("Isolated catalog only");
 execFileSync("/usr/bin/codesign",["-R=anchor apple generic and certificate leaf[subject.OU] = \"5NZ4Q7NXJ4\"","--verify","--strict","/Applications/OpenCode.app/Contents/Resources/opencode-cli"],{stdio:"ignore"});
 // Restrict only the client. Nesting a second sandbox around Chromium would
 // suppress its renderer. The disposable shim passes the original arguments unchanged.
 const bin=join(home,".opencode","bin");
 await mkdir(bin,{recursive:true});
 await writeFile(join(bin,"opencode"),`#!/bin/sh
exec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' /Applications/OpenCode.app/Contents/Resources/opencode-cli "$@"
`,{mode:0o700,flag:"wx"});
 const cdp=await context.newCDPSession(page);
 await cdp.send("Emulation.setDeviceMetricsOverride",{width:1380,height:824,deviceScaleFactor:1,mobile:false});
 const loc=s=>page.locator(s);
 const actions=[];
 await page.route("**/app/api/**",async route=>{
   const r=route.request(),tail=new URL(r.url()).pathname.split("/").at(-1);
   if(tail==="input"){actions.push(tail);return route.abort();}
   if(tail==="acp"){
     const {action,who}=r.postDataJSON();
     actions.push(action);
     if(who!=="opencode"||!["status","models"].includes(action))return route.abort();
   }
   return route.continue();
 });
 await workspace(qa,"Mi club");
 await loc("#agent-trigger").click();
 await expect(loc("#proj-agent-opencode .choice-state")).toHaveAttribute("data-checked","installed",{timeout:19000});
 await loc("#proj-agent-opencode").click();
 const pane=loc("#agent-acp");
 await expect(pane).toContainText("Use balance",{timeout:39000});
 const models=loc("#agent-acp [data-client-model]");
 await expect(models.first()).toBeVisible();
 const n=await models.count();
 await expect(loc("#agent-acp-use")).toBeDisabled();
 const filter=loc("#agent-acp .agent-filter");
 const publicOnly=loc('#agent-acp [data-client-model^="opencode/"]');
 if(n>6)await filter.fill("opencode/");
 await expect(publicOnly.first()).toBeVisible();
 await publicOnly.first().click();
 await expect(publicOnly.first()).toHaveAttribute("aria-pressed","true",{timeout:42000});
 if(n>6)await filter.fill("opencode/");
 await expect(loc('#agent-acp [data-client-model]:visible:not([data-client-model^="opencode/"])')).toHaveCount(0);
 await expect(loc("#agent-acp-use")).toBeEnabled();
 await capture("opencode-catalogo");
 await page.keyboard.press("Escape");
 // A focused, non-empty <input type="search"> consumes Escape to clear its query.
 if(n>6 && await pane.isVisible()){
   await expect(filter).toBeFocused();
   await expect(filter).toHaveValue("");
   await page.keyboard.press("Escape");
 }
 await expect(pane).toBeHidden();
 await expect(loc("#proj-prompt")).toBeFocused();
 await expect(loc("#proj-prompt")).toHaveValue("");
 await expect(loc("#proj-acp-model")).toBeHidden();
 expect(actions).toEqual(["status","models","models"]);
 status.checks.push({signedClient:"OpenCode.app",models:n,actions,network:"loopback",fixtureHome:true,firstSelection:true,queries:0});
}
