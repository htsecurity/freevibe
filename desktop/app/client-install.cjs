"use strict";
const {get}=require("node:https");
const {createHash}=require("node:crypto");
const {homedir}=require("node:os");
const {join,resolve,relative,isAbsolute}=require("node:path");
const {mkdir,mkdtemp,lstat,realpath,open,rename,rmdir,rm,chmod}=require("node:fs/promises");
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const {unpack}=require("./client-package.cjs");
const {release,allowedRedirect}=require("./client-catalog.cjs");

function fail(code){throw new Error(code);}
function fetchResponse(url,signal){
  return new Promise((ok,bad)=>{
    const req=get(url,{agent:false,signal,rejectUnauthorized:true,timeout:30000,
      headers:{"User-Agent":"Freevibe-Desktop","Accept-Encoding":"identity"}},ok);
    req.once("timeout",()=>req.destroy(new Error("network")));
    req.once("error",bad);
  });
}
async function download(spec,signal,request=fetchResponse){
  let stream=await request(spec.url,signal);
  if(spec.who==="codex"&&[301,302,307,308].includes(stream.statusCode)){
    stream.destroy();
    const next=new URL(stream.headers.location);
    if(!allowedRedirect(next))fail("network");
    stream=await request(next,signal);
  }
  if(stream.statusCode!==200||stream.headers["content-encoding"]&&stream.headers["content-encoding"]!=="identity"||
    (stream.headers["content-length"]!==undefined&&Number(stream.headers["content-length"])!==spec.size)){
    stream.destroy();
    fail("network");
  }
  return stream;
}
async function receive(source,path,spec,signal,progress){
  const hasher=createHash("sha256");
  let size=0,last=-1;
  const file=await open(path,"wx",0o600);
  try{
    for await(const chunk of source){
      signal.throwIfAborted();
      size+=chunk.length;
      if(size>spec.size)fail("integrity");
      hasher.update(chunk);
      await file.writeFile(chunk);
      const percent=Math.floor(100*size/spec.size);
      if(percent!==last){progress("fetch",percent);last=percent;}
    }
    progress("verify");
    if(size!==spec.size||hasher.digest("hex")!==spec.sha256)fail("integrity");
  }finally{await file.close();}
}
async function localFolder(base,windows){
  if(!isAbsolute(base)||windows&&!/^[a-z]:[\\/]/iu.test(base))fail("location");
  const parent=await realpath(base);
  if(relative(resolve(base),parent)!=="")fail("location");
  const pieces=windows?["Freevibe","Clients"]:["Library","Application Support","Freevibe","Clients"];
  let path=parent;
  for(const name of pieces){
    path=join(path,name);
    try{await mkdir(path,{mode:0o700});}catch(e){if(e.code!=="EEXIST")throw e;}
    const stat=await lstat(path);
    if(!stat.isDirectory()||relative(path,await realpath(path))!==""||
      !windows&&(stat.uid!==process.getuid()||(stat.mode&0o022)!==0))fail("location");
  }
  return path;
}
async function validateAppleEntry(file){
  // Absolute OS verifier. The downloaded program itself never runs in this installer.
  await promisify(execFile)("/usr/bin/codesign",["--verify","--strict",file],{
    env:{PATH:"/usr/bin:/bin"},timeout:30000,maxBuffer:16384,windowsHide:true
  }).catch(()=>fail("integrity"));
}
async function stage(spec,base,signal,progress,source=download,verifyMac=validateAppleEntry){
  const dir=await localFolder(base,spec.windows),root=join(dir,spec.who);
  try{await lstat(root);fail("exists");}catch(e){if(e.code!=="ENOENT")throw e;}
  const scratch=await mkdtemp(join(dir,".freevibe-"));
  const payload=join(scratch,"payload"),temp=join(scratch,"download");
  let stream;
  try{
    await mkdir(payload,{mode:0o700});
    signal.throwIfAborted();
    progress("fetch",0);
    stream=await source(spec,signal);
    await receive(stream,temp,spec,signal,progress);
    signal.throwIfAborted();
    progress("install");
    const file=join(payload,spec.entry);
    if(spec.who==="codex")await unpack(temp,payload,spec,signal);
    else{
      await mkdir(join(payload,"bin"),{mode:0o700});
      await rename(temp,file);
      if(!spec.windows)await chmod(file,0o700);
    }
    if(!spec.windows)await verifyMac(file);
    if(await localFolder(base,spec.windows)!==dir)fail("location");
    signal.throwIfAborted();
    // Exactly one window wins. Even an empty target belonging to the user is preserved.
    try{await mkdir(root,{mode:0o700});}catch(e){if(e.code==="EEXIST")fail("exists");throw e;}
    try{await rename(payload,join(root,"current"));}
    catch(e){await rmdir(root).catch(()=>{});throw e;}
  }finally{
    stream?.destroy();
    await rm(scratch,{recursive:true,force:true,maxRetries:2}).catch(()=>{});
  }
}
function attach(ipcMain,window,valid){
  const wc=window.webContents;
  let active;
  const trusted=e=>!window.isDestroyed()&&e.sender===wc&&e.senderFrame===wc.mainFrame&&valid(wc.getURL());
  const cancel=()=>active?.control.abort();
  wc.once("destroyed",cancel);
  wc.on("render-process-gone",cancel);
  wc.on("did-start-navigation",(_event,_url,inPlace,main)=>{if(main&&!inPlace)cancel();});
  ipcMain.on("client-cancel",(e,agent)=>{if(trusted(e)&&agent===active?.agent)cancel();});
  ipcMain.handle("client-install",async(e,agent)=>{
    const spec=release(agent);
    if(!spec||!trusted(e))return "disabled";
    if(active)return "busy";
    const control=new AbortController();
    const signal=AbortSignal.any([control.signal,AbortSignal.timeout(600000)]);
    active={control,agent};
    const progress=(step,value)=>{
      if(!trusted(e)){control.abort();return;}
      wc.send("client-progress",{agent,step,value});
    };
    try{
      const base=spec.windows?process.env.LOCALAPPDATA:homedir();
      if(!base)return "location";
      await stage(spec,base,signal,progress);
      return "installed";
    }catch(error){
      if(control.signal.aborted)return "cancelled";
      if(["EACCES","EPERM","ENOSPC","EROFS"].includes(error.code))return "location";
      return ["integrity","location","exists"].includes(error.message)?error.message:"network";
    }finally{active=undefined;}
  });
}
module.exports={attach,stage,receive,download};
