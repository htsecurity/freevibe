// Run from the repository after pnpm build. Outputs only a new private staging directory.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync as read, writeFileSync as write, renameSync, readdirSync, copyFileSync, rmSync, chmodSync, mkdtempSync } from "node:fs";
import { join,resolve } from "node:path";
import { platform } from "node:os";
import { asset,workspace,electron,node } from "./prepare.mjs";
import { bundle,icons } from "./archive.mjs";
const script=import.meta.dirname;
const repo=resolve(script,"..");
const version=JSON.parse(read(join(repo,"package.json"),"utf8")).version;
const target=process.argv[2]||"darwin-arm64";
if(!["darwin-arm64","darwin-x64","win32-x64"].includes(target)||platform()!=="darwin")throw Error("Cross-build on macOS for darwin-arm64, darwin-x64 or win32-x64");
const root=join(workspace,"packages");
mkdirSync(root,{recursive:true});
const run=mkdtempSync(join(root,target+"-"));
const cwd={cwd:run,stdio:"inherit"};
const win=target==="win32-x64";
const archive=await asset("electron-v"+electron+"-"+target+".zip");
const nodeName="node-v"+node+"-"+(win?"win-x64":target);
const runtime=await asset(nodeName+(win?".zip":".tar.gz"));
const iconDir=join(workspace,"icons");
await icons(iconDir);
const app=join(run,win?"Freevibe":"Freevibe.app");
const contents=win?app:join(app,"Contents");
const resources=join(contents,win?"resources":"Resources");
const bin=win?join(app,"Freevibe.exe"):join(contents,"MacOS/Freevibe");
const engine=join(resources,"engine");
const js=join(engine,"runtime");
function plist(dir,edit){
 const path=join(dir,"Contents/Info.plist");
 const data=JSON.parse(execFileSync("plutil",["-convert","json","-o","-",path],{encoding:"utf8"}));
 edit(data);
 const temp=join(run,"info.json");
 write(temp,JSON.stringify(data));
 execFileSync("plutil",["-convert","xml1","-o",path,temp]);
 rmSync(temp);
}
if(win){
 mkdirSync(app);
 execFileSync("unzip",["-q",archive,"-d",app],cwd);
 renameSync(join(app,"electron.exe"),bin);
 mkdirSync(js,{recursive:true});
 execFileSync("unzip",["-jq",runtime,nodeName+"/node.exe",nodeName+"/LICENSE","-d",js],cwd);
}else{
 execFileSync("ditto",["-x","-k",archive,run],cwd);
 renameSync(join(run,"Electron.app"),app);
 renameSync(join(contents,"MacOS/Electron"),bin);
 renameSync(join(run,"LICENSE"),join(resources,"LICENSE.electron.txt"));
 renameSync(join(run,"LICENSES.chromium.html"),join(resources,"LICENSES.chromium.html"));
 mkdirSync(js,{recursive:true});
 execFileSync("tar",["-xzf",runtime,nodeName+"/bin/node",nodeName+"/LICENSE"],cwd);
 renameSync(join(run,nodeName,"bin/node"),join(js,"node"));
 renameSync(join(run,nodeName,"LICENSE"),join(js,"LICENSE"));
 chmodSync(join(js,"node"),0o755);
 rmSync(join(run,nodeName),{recursive:true});
 copyFileSync(join(iconDir,"Freevibe.icns"),join(resources,"Freevibe.icns"));
 rmSync(join(resources,"electron.icns"),{force:true});
}
const hash=await bundle(resources,bin,target);
if(!win){
 const fw=join(contents,"Frameworks");
 for(const name of readdirSync(fw).filter(n=>n.startsWith("Electron Helper")&&n.endsWith(".app"))){
  const before=name.slice(0,-4),after=before.replace("Electron","Freevibe");
  const dir=join(fw,after+".app");
  renameSync(join(fw,name),dir);
  renameSync(join(dir,"Contents/MacOS",before),join(dir,"Contents/MacOS",after));
  plist(dir,data=>Object.assign(data,{CFBundleDisplayName:after,CFBundleName:after,CFBundleExecutable:after,CFBundleIdentifier:"dev.freevibe.desktop.helper"+(after.match(/\((.+)\)/)?.[1]?.toLowerCase()||"")}));
 }
 plist(app,data=>{
  for(const key of Object.keys(data))if(key.endsWith("UsageDescription"))Reflect.deleteProperty(data,key);
  Object.assign(data,{CFBundleName:"Freevibe",CFBundleDisplayName:"FreeVibe "+version.replace(/^(\d+\.\d+)\.0$/u,"$1"),CFBundleExecutable:"Freevibe",
    CFBundleIconFile:"Freevibe.icns",CFBundleIdentifier:"dev.freevibe.desktop",CFBundleShortVersionString:version,CFBundleVersion:version,
    NSHumanReadableCopyright:"Freevibe contributors · MIT",
    NSAppTransportSecurity:{NSAllowsLocalNetworking:true},
    ElectronAsarIntegrity:{"Resources/app.asar":{algorithm:"SHA256",hash}}
  });
 });
 const sign=path=>execFileSync("codesign",["--force","--sign","-","--timestamp=none",path],{stdio:["ignore","ignore","pipe"]});
 sign(join(js,"node"));
 for(const name of readdirSync(fw).filter(n=>n.endsWith(".framework")||n.endsWith(".app")))sign(join(fw,name));
 sign(app);
 execFileSync("codesign",["--verify","--deep","--strict",app],cwd);
}
const record={target,version,app,bin,run,engine,resources,hash};
write(join(run,"build.json"),JSON.stringify(record,null,2));
write(join(root,target+".json"),JSON.stringify(record,null,2));
console.log("Built",app);
