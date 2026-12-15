// Apple Silicon and Intel use separate offline disks. Never write to the real Applications folder.
import { readFileSync as read, writeFileSync as write, mkdirSync, mkdtempSync, symlinkSync, copyFileSync, statSync, unlinkSync } from "node:fs";
import { execFileSync as run } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { cache, workspace, checksum } from "./prepare.mjs";
const script=import.meta.dirname;
const target=process.argv[2]||"darwin-arm64";
if(!["darwin-x64","darwin-arm64"].includes(target))throw Error("macOS target required");
const build=JSON.parse(read(join(workspace,"packages",target+".json"),"utf8"));
const { app, run:base, version }=build;
const silicon=target==="darwin-arm64";
const artifact=join(base,"Freevibe-"+version+"-macOS-"+(silicon?"Apple-Silicon":"Intel")+".dmg");
const stage=mkdtempSync(join(base,"Disk "));
const scratch=join(stage,"Writable.dmg");
const require=createRequire(join(cache,"package.json"));
const {createCanvas}=require("@napi-rs/canvas");

function background(){
  const c=createCanvas(660,426),g=c.getContext("2d");
  g.fillStyle="#f1f1f2";g.fillRect(0,0,660,426);
  g.fillStyle="#101113";g.fillRect(0,0,660,108);
  g.font="600 31px Helvetica Neue"; g.fillStyle="white";g.fillText("Instala Freevibe",36,49);
  g.font="17px Helvetica Neue";g.fillStyle="#c1c1c6";g.fillText("Arrastra la app a Aplicaciones",36,80);
  g.fillStyle="#ededf0";g.font="500 15px Helvetica Neue";g.textAlign="right";
  g.fillText("macOS",625,46);g.fillStyle="#bec0c3";g.fillText(silicon?"Apple Silicon":"Intel",625,72);
  g.textAlign="center";g.lineWidth=3.8;g.lineCap="round";g.lineJoin="round";g.strokeStyle="#131315";
  g.beginPath();g.moveTo(270,206);g.lineTo(390,206);g.moveTo(372,188);g.lineTo(390,206);g.lineTo(372,224);g.stroke();
  g.lineWidth=1;g.strokeStyle="#cacacf";g.beginPath();g.moveTo(35,331.5);g.lineTo(625,331.5);g.stroke();
  g.fillStyle="#222225";g.font="500 17px Helvetica Neue";g.fillText("Abre Freevibe desde Aplicaciones.",330,364);
  g.font="15px Helvetica Neue";g.fillStyle="#535358";g.fillText("Drag the app to Applications and open it from there.",330,389);
  return c.toBuffer("image/png");
}
const exec=(file,...args)=>run(file,args,{stdio:"inherit"});
function mount(file,readonly,fn){
 const dest=mkdtempSync(join(stage,readonly?"read check ":"mount "));
 exec("hdiutil","attach","-nobrowse","-noautoopen","-noverify",readonly?"-readonly":"-readwrite","-mountpoint",dest,file);
 try { fn(dest); } finally { exec("hdiutil","detach",dest); }
}
const size=Math.ceil(Number(run("du",["-sk",app],{encoding:"utf8"}).split(/\s/)[0])/1024*1.17+45);
exec("hdiutil","create","-size",size+"m","-fs","HFS+","-volname","Freevibe",scratch);
mount(scratch,false,dir=>{
  exec("ditto",app,join(dir,"Freevibe.app"));
  symlinkSync("/Applications",join(dir,"Applications"));
  mkdirSync(join(dir,".background"));
  write(join(dir,".background","Install.png"),background());
  copyFileSync(join(workspace,"icons/Freevibe.icns"),join(dir,".VolumeIcon.icns"));
  exec("SetFile","-a","C",dir);
  exec(process.env.FV_PYTHON||join(workspace,".venv/bin/python"),join(script,"finder.py"),dir);
});
exec("hdiutil","convert",scratch,"-format","UDZO","-imagekey","zlib-level=8","-o",artifact);
exec("hdiutil","verify",artifact);
const install=mkdtempSync(join(workspace,"qa/Instalación limpia "+(silicon?"ARM ":"Intel ")));
const installed=join(install,"Applications","Freevibe.app");
mount(artifact,true,dir=>{
 if(String(run("readlink",[join(dir,"Applications")])).trim()!=="/Applications")throw Error("Missing Applications shortcut");
 statSync(join(dir,".DS_Store"));
 exec("ditto",join(dir,"Freevibe.app"),installed);
});
exec("codesign","--verify","--deep","--strict",installed);
const executable=join(installed,"Contents/MacOS/Freevibe");
const arch=String(run("lipo",["-archs",executable])).trim();
if(arch!==(silicon?"arm64":"x86_64"))throw Error("Wrong Mac architecture");
const report={target,version,artifact,arch,installed,bytes:statSync(artifact).size,sha256:await checksum(artifact)};
write(join(base,"mac-check.json"),JSON.stringify(report,null,2));
write(join(workspace,"packages",target+"-check.json"),JSON.stringify(report,null,2));
// The compressed disk and the verified installation are the useful artifacts.
// Only remove this run's writable, already detached intermediate image.
unlinkSync(scratch);
console.log(JSON.stringify(report));
