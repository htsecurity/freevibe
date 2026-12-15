// Pin and verify distribution dependencies without running postinstall scripts.
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, createReadStream, copyFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
export const workspace=process.env.FVBASE||join(homedir(),"Library/Caches/FreevibeBuild");
export const cache=join(workspace,"deps");
export const electron="45.5.0", node="24.24.0";
export const integrity={
 "electron-v45.5.0-darwin-arm64.zip":"00d345b061064de7e6e2c02bec7ffa1adb7ef488fe4b673bd8ad3e059a182245",
 "electron-v45.5.0-darwin-x64.zip":"9ce4b0e25ce95e743b2d8f04ebfbfd76027060ff8b47829de22334fbdbdd4cc4",
 "electron-v45.5.0-win32-x64.zip":"20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd",
 "node-v24.24.0-darwin-arm64.tar.gz":"a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
 "node-v24.24.0-darwin-x64.tar.gz":"584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
 "node-v24.24.0-win-x64.zip":"97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
 "nsis.7z":"9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa",
};
export async function checksum(path){
 const h=createHash("sha256");for await(const b of createReadStream(path))h.update(b);return h.digest("hex");
}
export async function asset(file){
 const expected=integrity[file];if(!expected)throw Error("Unsupported platform");
 mkdirSync(cache,{recursive:true});
 const path=join(cache,file);
 if(!existsSync(path)){
  const url=file.startsWith("node-")?"https://nodejs.org/dist/v"+node+"/"+file:file.startsWith("electron-")?"https://github.com/electron/electron/releases/download/v"+electron+"/"+file:"https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z";
  const temp=path+".download-"+process.pid;
  execFileSync("curl",["-fsSL","--retry","2","--proto","=https","-o",temp,url]);
  if(await checksum(temp)!==expected)throw Error("Wrong digest for "+file);
  renameSync(temp,path);
 }
 if(await checksum(path)!==expected)throw Error("Untrusted archive for "+file);
 return path;
}
export function buildTools(){
 mkdirSync(cache,{recursive:true});
 const lock=join(import.meta.dirname,"package-lock.json");
 if(!existsSync(join(cache,"node_modules/@electron/asar"))){
  copyFileSync(lock,join(cache,"package-lock.json"));
  copyFileSync(join(import.meta.dirname,"package.json"),join(cache,"package.json"));
  execFileSync("npm",["ci","--ignore-scripts","--no-audit","--no-fund"],{cwd:cache,stdio:"inherit"});
 }
}
