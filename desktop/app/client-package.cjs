"use strict";
const {open,mkdir,readFile}=require("node:fs/promises");
const {createReadStream}=require("node:fs");
const {join}=require("node:path");
const {createGunzip}=require("node:zlib");

// This is deliberately not a general tar extractor. Only the fixed files in
// OpenAI's v1 package layout are written. No paths, links, owners, permissions,
// times or PAX overrides from the archive are applied to the file system.
function verify(ok){if(!ok)throw new Error("integrity");}
function filesFor({windows,ext}){
  const files=["codex-package.json","bin/codex"+ext,"bin/codex-exec-server"+ext,
    "bin/codex-code-mode-host"+ext,"codex-path/rg"+ext];
  if(windows)files.push("codex-resources/codex-command-runner.exe","codex-resources/codex-windows-sandbox-setup.exe");
  return files;
}
function octal(bytes,start,n){
  const text=bytes.toString("latin1",start,start+n).replace(/\0/g,"").trim();
  verify(/^[0-7]{1,11}$/u.test(text));
  return parseInt(text,8);
}
function header(bytes){
  let sum=0;
  for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:bytes[i];
  verify(sum===octal(bytes,148,8));
  const size=octal(bytes,124,12);
  const type=String.fromCharCode(bytes[156]);
  const name=bytes.toString("latin1",0,100).split("\0")[0];
  return {name,size,type};
}
async function unpack(input,dest,spec,signal){
  const files=new Set(filesFor(spec));
  const folders=["bin","codex-path","codex-resources"];
  for(const name of folders)await mkdir(join(dest,name),{mode:0o700});
  const source=createReadStream(input,{signal});
  const gunzip=createGunzip({chunkSize:128*1024});
  source.on("error",error=>gunzip.destroy(error));
  let held=Buffer.alloc(0),padding=0,left=0,file,total=0,end=0,entries=0;
  try{
    for await(const data of source.pipe(gunzip)){
      signal.throwIfAborted();
      total+=data.length;
      verify(total<=1120*1024*1024);
      let bytes=held.length?Buffer.concat([held,data]):data;
      held=Buffer.alloc(0);
      while(bytes.length){
        if(left){
          const n=Math.min(left,bytes.length);
          if(file)await file.writeFile(bytes.subarray(0,n));
          bytes=bytes.subarray(n);left-=n;
          if(!left&&file){await file.close();file=undefined;}
        }else if(padding){
          const n=Math.min(padding,bytes.length);
          padding-=n;bytes=bytes.subarray(n);
        }else{
          if(bytes.length<512){held=Buffer.from(bytes);break;}
          const block=bytes.subarray(0,512);
          bytes=bytes.subarray(512);
          if(block.every(b=>b===0)){end++;continue;}
          verify(!end&&++entries<=72);
          const {name,size,type}=header(block);
          if(type==="x"){
            // Python tarfile writes PAX mtimes before each file. Ignore the metadata.
            verify(size<=16*1024);
          }else if(type==="5"){
            verify(size===0&&folders.includes(name.replace(/\/$/u,"")));
          }else{
            verify((type==="0"||type==="\0")&&files.delete(name)&&size>0);
            const json=name==="codex-package.json";
            verify(size<=(json?16384:550*1024*1024));
            file=await open(join(dest,name),"wx",json?0o600:0o700);
          }
          left=size;padding=(512-size%512)%512;
        }
      }
    }
    verify(!left&&!files.size&&end>=2&&!padding&&!held.length);
    const meta=JSON.parse(await readFile(join(dest,"codex-package.json"),"utf8"));
    verify(meta.layoutVersion===1&&meta.target===spec.triple&&meta.variant==="codex"
      &&meta.entrypoint===spec.entry&&meta.execServer==="bin/codex-exec-server"+spec.ext
      &&meta.resourcesDir==="codex-resources"&&meta.pathDir==="codex-path");
  }finally{
    source.destroy();gunzip.destroy();
    if(file)await file.close();
  }
}
module.exports={unpack,filesFor};
