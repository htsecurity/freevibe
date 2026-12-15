// A low-memory Mac preview of a subset of modules on a clean clone of the last tested build.
// Final distribution always uses the complete TypeScript build and archive.mjs.
import { existsSync, readFileSync as read, writeFileSync as write, mkdtempSync, realpathSync, copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { stripTypeScriptTypes, createRequire } from "node:module";
import { execFileSync as run } from "node:child_process";
import { createHash } from "node:crypto";
import {brandURI} from "../scripts/brand.mjs";
import {workspace,cache} from "./prepare.mjs";
const get=p=>JSON.parse(read(p,"utf8"));
const source=get(join(workspace,"packages","darwin-arm64.json"));
const base=mkdtempSync(join(workspace,"packages","Preview-"));
const app=join(base,"Freevibe.app");
const res=join(app,"Contents","Resources");
const dist=join(res,"engine","dist");
const client=join(dist,"client");
const manifest=get(join(source.engine,"dist/client/manifest.json"));
run("/bin/cp",["-cR",source.app,app]);
copyFileSync("desktop/engine.mjs",join(res,"engine","engine.mjs"));
if(!existsSync(join(res,"engine/node_modules/smol-toml")))run("/bin/cp",["-cR",realpathSync("node_modules/smol-toml"),join(res,"engine/node_modules/smol-toml")]);
const modules=["web/direct/cards","web/direct/install-client","web/project/account-connect","src/web/project/draft-cleanup","src/web/project/parallel-lifecycle","web/project/mode-control","web/project/labels","src/web/project/host-notices","src/web/desktop","src/web/daemon","src/web/routes/drafts","src/web/project/drafts","web/project/project-drafts","web/project/picker","web/project/guide","web/project/guide-text","web/i18n-admin","src/web/live-project","src/agent/tools/read-file","web/project/parallel","web/project/parallel-form","web/project/parallel-review","web/project/parallel-run","web/boot","web/views/onboarding","web/views/header","web/i18n-studio","web/dom","src/web/project/reopen-files","web/project/agent-permissions","web/project/hub","web/project/side-sessions","web/project/thread-identity","web/project/side-sessions-model","web/project/wire-tools","src/web/routes/session-tools","src/web/hub","src/direct/opencode","src/direct/muse","src/direct/acp-models","src/direct/protocol","src/guardian/snapshot","src/guardian/monitor","src/web/routes/direct","src/web/routes/proposals","src/web/routes/acp","src/web/plane","src/web/routes/parallel","src/web/project/parallel","src/web/project/parallel-guard","src/web/project/parallel-store","src/web/project/parallel-files","web/project/work-model","web/project/work-now","src/direct/installed","src/guardian/reviewer","src/guardian/protocol","web/project/agent-sky","src/web/project/tools","src/agent/session-setup","src/addons/import-catalog","src/addons/imports","src/web/routes/addons","web/project/addon-import","web/project/addons","src/web/routes/panel","src/direct/acp-usage","src/direct/acp-client","src/direct/acp-types",
 "web/project/page-state","web/project/parallel-tree","web/project/parallel-data","src/web/routes/sandbox","web/project/agent-choice","web/project/input-history","web/project/composer","web/project/composer-placeholder","web/project/acp","web/project/transcript-view","src/web/schemas","src/direct/model-types","src/direct/project-models","src/direct/ultracode",
 "web/project/agent-dial","web/project/agent-light","web/project/agent-models",
 "web/direct/clients","web/direct/page","web/direct/panel",
 "src/direct/workflow-journal","src/direct/work","src/direct/work-store","src/direct/work-types","src/direct/events","src/direct/process",
 "src/direct/client","src/direct/project-agent","src/direct/acp-session","src/web/routes/session","src/web/project/session",
 "web/project/guard","web/project/cards","web/i18n-project","web/project/card-detail","web/project/card-description","web/project/card-view","web/project/card-intent","src/addons/mcp","src/addons/mcp-tool","web/star","web/project/work","web/project/model","web/project/wire-check","web/project/page",
 "src/direct/native-changes","src/agent/service/event-log","src/agent/service/session-record","src/agent/service/agent-service","src/direct/acp-transport","src/direct/usage",
 "web/direct/charts","web/direct/metrics","web/project/tools-host","web/project/tool-panel"];
const css=["styles/project.css","styles/usage.css","styles/workspace.css"];
let html=read(join(client,"index.html"),"utf8");
if(!html.includes('id="proj-work"'))html=html.replace('<p class="live-line" id="proj-live"', '<div id="proj-work" hidden></div>\n        <p class="live-line" id="proj-live"');
if(!html.includes('id="proj-changes"'))html=html.replace('<button type="button" class="loc-chip" id="proj-loc"', '<button type="button" id="proj-changes" class="btn btn-ghost" hidden data-i18n="toolChanges" aria-haspopup="dialog">Cambios</button>\n        <button type="button" class="loc-chip" id="proj-loc"');
const store=(file,content)=>{
 const before=manifest.files[file]?.integrity;
 const integrity="sha384-"+createHash("sha384").update(content).digest("base64");
 if(before)html=html.replaceAll(before,integrity);
 manifest.files[file]={integrity};
 write(join(client,file),content);
};
for(const name of modules) {
 const file=name.slice(4)+".js";
 const content=stripTypeScriptTypes(read(name+".ts","utf8"),{mode:"transform"});
 if(name.startsWith("web/"))store(file,content);
 else write(join(dist,file),content);
}
for(const file of css)store(file,read("web/"+file));
html=read("web/index.html","utf8").replaceAll("{{BRAND_MARK}}",brandURI("icon"))
 .replaceAll("{{BRAND_SYMBOL}}",brandURI("markBlack")).replaceAll("{{BRAND_LIGHT}}",brandURI("black"))
 .replaceAll("{{BRAND_DARK}}",brandURI("white")).replaceAll("{{GUARDIAN_POSTER}}","data:image/webp;base64,"+read("web/art/guardian.webp").toString("base64"))
 .replace(/\{\{SRI:([a-z0-9/.-]+)\}\}/g,(_,name)=>manifest.files[name].integrity);
write(join(client,"manifest.json"),JSON.stringify({version:1,files:Object.fromEntries(Object.entries(manifest.files).sort(([a],[b])=>a<b?-1:1))},null,2)+"\n");
write(join(client,"index.html"),html);
const asar=createRequire(join(cache,"package.json"))("@electron/asar");
const shell=join(base,"shell");
mkdirSync(shell);
copyFileSync(join(workspace,"shell/darwin-arm64/package.json"),join(shell,"package.json"));
for(const file of ["main.cjs","preload.cjs","preview.cjs","client-install.cjs","client-package.cjs","client-catalog.cjs"])copyFileSync(join("desktop/app",file),join(shell,file));
const pack=join(res,"app.asar");
await asar.createPackage(shell,pack);
const hash=createHash("sha256").update(asar.getRawHeader(pack).headerString).digest("hex");
const plist=join(app,"Contents/Info.plist");
const content=JSON.parse(run("plutil",["-convert","json","-o","-",plist],{encoding:"utf8"}));
content.ElectronAsarIntegrity["Resources/app.asar"].hash=hash;
write(join(base,"info.json"),JSON.stringify(content));
run("plutil",["-convert","xml1","-o",plist,join(base,"info.json")]);
run("codesign",["--force","--sign","-",app]);
run("codesign",["--verify","--deep","--strict",app]);
write(join(workspace,"packages","preview.json"),JSON.stringify({app,base}));
console.log(app);
