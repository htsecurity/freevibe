// A disposable clone for testing the preload + IPC + progress + re-detection
// flow without ever requesting a vendor package. Never used by build.mjs.
import { readFile,writeFile,mkdtemp,mkdir,rm } from "node:fs/promises";
import {join} from "node:path";
import {createRequire} from "node:module";
import {execFileSync as exec} from "node:child_process";
import {createHash} from "node:crypto";
import {workspace,cache} from "./prepare.mjs";
const asar=createRequire(join(cache,"package.json"))("@electron/asar");
const original=JSON.parse(await readFile(join(workspace,"packages","darwin-arm64.json"),"utf8"));
const clone=await mkdtemp(join(workspace,"qa","Cliente local QA "));
const app=join(clone,"Freevibe.app"),src=join(clone,"bridge");
const body=String.raw`#!/usr/bin/env node
const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2);
if(!process.env.HOME.includes("Perfil de prueba ")||!args.includes("status"))process.exit(40);
fs.appendFileSync(path.join(process.env.HOME,"checked"),"status\n",{mode:0o600});
console.log(JSON.stringify({loggedIn:false,authMethod:"none",apiProvider:"firstParty"}));
`;
const hash=createHash("sha256").update(body).digest("hex");
try{
  if(!original.app.startsWith(workspace+"/packages/"))throw Error("Not a QA build");
  exec("/bin/cp",["-cR",original.app,app]);
  const pack=join(app,"Contents","Resources","app.asar"),plist=join(app,"Contents","Info.plist");
  await mkdir(src);
  asar.extractAll(pack,src);
  const target=join(src,"client-install.cjs"),shell=await readFile(target,"utf8");
  const marker="await stage(spec,base,signal,progress);";
  if(!shell.includes(marker))throw Error("Unknown installer");
  // Only the bytes and OS signature checker are fixtures. The normal verifier,
  // atomic write, IPC trust checks and installed-client lookup are unchanged.
  const replace=[
    'if(!base.includes("Perfil de prueba ")||agent!=="claude")throw new Error("location");',
    "const local=Buffer.from("+JSON.stringify(body)+");",
    "const attempt=globalThis.localAttempt=(globalThis.localAttempt||0)+1;",
    "const input=async()=>require('node:stream').Readable.from((async function*(){",
    "yield local.subarray(0,40);",
    "if(attempt===1)await require('node:timers/promises').setTimeout(9000,null,{signal});",
    "yield attempt===2?Buffer.alloc(local.length-40):local.subarray(40);",
    "})());",
    "await stage({...spec,size:local.length,sha256:'"+hash+"'},base,signal,progress,input,async()=>{});"
  ].join("\n");
  await writeFile(target,shell.replace(marker,replace));
  await asar.createPackage(src,pack);
  const sha=createHash("sha256").update(asar.getRawHeader(pack).headerString).digest("hex");
  const pl=JSON.parse(exec("plutil",["-convert","json","-o","-",plist],{encoding:"utf8"}));
  pl.ElectronAsarIntegrity["Resources/app.asar"].hash=sha;
  await writeFile(join(clone,"test.json"),JSON.stringify(pl));
  exec("plutil",["-convert","xml1","-o",plist,join(clone,"test.json")]);
  exec("codesign",["--force","--sign","-",app],{stdio:"pipe"});
  exec("codesign",["--verify","--deep","--strict",app]);
  exec(process.execPath,["--max-old-space-size=100","desktop/qa.mjs"],{stdio:"inherit",
    env:{...process.env,QA_LIGHT:"1",QA_HOME:"",QA_APP:app,QA_TEST_SHA:hash,QA_SCRIPT:"desktop/instalar.mjs"}});
}finally{await rm(clone,{force:true,recursive:true});}
