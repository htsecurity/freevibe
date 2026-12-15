import { createHash } from "node:crypto";
import { copyFileSync, cpSync, readFileSync as read, writeFileSync as write, mkdirSync, rmSync, realpathSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { workspace, cache, buildTools } from "./prepare.mjs";
const script=import.meta.dirname;
const repo=resolve(script,"..");
buildTools();
const require=createRequire(join(cache,"package.json"));
const asar=require("@electron/asar");
const { flipFuses, FuseVersion, FuseV1Options:Fuse }=require("@electron/fuses");
const { createCanvas,loadImage }=require("@napi-rs/canvas");
const version=JSON.parse(read(join(repo,"package.json"),"utf8")).version;
const json=(file,obj)=>write(file,JSON.stringify(obj,null,2)+"\n");
export async function bundle(resources,bin,platform){
 const engine=join(resources,"engine");
 mkdirSync(engine,{recursive:true});
 const source=join(workspace,"shell",platform);
 mkdirSync(source,{recursive:true});
 for(const name of ["main.cjs","preload.cjs","preview.cjs","client-install.cjs","client-package.cjs","client-catalog.cjs"])copyFileSync(join(script,"app",name),join(source,name));
 json(join(source,"package.json"),{name:"freevibe",productName:"Freevibe",version,main:"main.cjs",description:"Freevibe desktop",author:"htsecurity",license:"MIT"});
 const packed=join(resources,"app.asar");
 await asar.createPackage(source,packed);
 const hash=createHash("sha256").update(asar.getRawHeader(packed).headerString).digest("hex");
 rmSync(join(resources,"default_app.asar"),{force:true});
 copyFileSync(join(script,"engine.mjs"),join(engine,"engine.mjs"));
 const pkg=JSON.parse(read(join(repo,"package.json"),"utf8"));
 // This dependency belongs to the desktop-only "Import from Claude and Codex" command.
 const dependencies={...pkg.dependencies, "smol-toml":pkg.devDependencies["smol-toml"]};
 json(join(engine,"package.json"),{name:pkg.name,version,type:pkg.type,license:pkg.license,dependencies});
 const clean=(f)=>![".DS_Store",".git",".env","node_modules"].includes(basename(f));
 for (const dir of ["dist","assets","catalog","LICENSE"])cpSync(join(repo,dir),join(engine,dir),{recursive:true,filter:clean});
 for(const nick of Object.keys(dependencies)){
  const root=realpathSync(join(repo,"node_modules",nick));
  if(nick==="smol-toml"&&JSON.parse(read(join(root,"package.json"),"utf8")).version!==dependencies[nick])throw Error("Install the pinned desktop TOML parser first");
  cpSync(root,join(engine,"node_modules",nick),{recursive:true,filter:clean});
 }
 if(platform.startsWith("win")) await setWinMetadata(bin);
 await flipFuses(bin,{
  version:FuseVersion.V1,
  [Fuse.RunAsNode]:false,
  [Fuse.EnableNodeOptionsEnvironmentVariable]:false,
  [Fuse.EnableNodeCliInspectArguments]:false,
  [Fuse.EnableEmbeddedAsarIntegrityValidation]:platform.startsWith("darwin"),
  [Fuse.OnlyLoadAppFromAsar]:true,
  [Fuse.GrantFileProtocolExtraPrivileges]:false,
 });
 return hash;
}
export async function icons(out){
 const source=read(join(script,"icon.svg"),"utf8");
 const dir=join(out,"Freevibe.iconset");mkdirSync(dir,{recursive:true});
 async function raster(size,mac){
  const px=mac?Math.round(size*.82):size,edge=Math.floor((size-px)/2);
  const image=await loadImage(Buffer.from(source.replace('width="320" height="320"','width="'+px+'" height="'+px+'"')));
  const canvas=createCanvas(size,size);const ctx=canvas.getContext("2d");
  if(mac){ctx.shadowBlur=size*.023;ctx.shadowOffsetY=size*.016;ctx.shadowColor="#00000052";}
  ctx.drawImage(image,edge,edge,px,px);return canvas.toBuffer("image/png");
 }
 for(const i of [16,32,128,256,512])for(const multiple of [1,2])write(join(dir,"icon_"+i+"x"+i+(multiple===2?"@2x":"")+".png"),await raster(i*multiple,true));
 execFileSync("iconutil",["--convert","icns","--output",join(out,"Freevibe.icns"),dir]);
 const sizes=[16,24,32,48,64,128,256],data=[];
 const toc=Buffer.alloc(6+16*sizes.length);
 toc.writeUInt16LE(1,2);toc.writeUInt16LE(sizes.length,4);let offset=toc.length;
 for(let i=0;i<sizes.length;i++){
  const n=sizes[i],start=i*16+6;
  const bytes=await raster(n,false);
  toc[start]=n%256;toc[start+1]=n%256;
  toc.writeUInt16LE(1,start+4);toc.writeUInt16LE(32,start+6);
  toc.writeUInt32LE(bytes.length,start+8);toc.writeUInt32LE(offset,start+12);
  offset+=bytes.length;data.push(bytes);
 }
 write(join(out,"Freevibe.ico"),Buffer.concat([toc,...data]));
}
async function setWinMetadata(bin){
 const { NtExecutable,NtExecutableResource,Resource,Data }=require("resedit");
 const exe=NtExecutable.from(read(bin),{ignoreCert:true});
 const res=NtExecutableResource.from(exe);
 const icons=Data.IconFile.from(read(join(workspace,"icons/Freevibe.ico"))).icons.map(item=>item.data);
 for(const group of Resource.IconGroupEntry.fromEntries(res.entries))Resource.IconGroupEntry.replaceIconsForResource(res.entries,group.id,group.lang,icons);
 for(const vi of Resource.VersionInfo.fromEntries(res.entries)){
  const [major,minor,revision]=version.split(".").map(Number);
  vi.setFileVersion(major,minor,revision,0,1033);
  vi.setProductVersion(major,minor,revision,0,1033);
  vi.setStringValues({lang:1033,codepage:1200},{FileDescription:"Freevibe",CompanyName:"htsecurity",ProductName:"Freevibe",OriginalFilename:"Freevibe.exe",InternalName:"Freevibe",LegalCopyright:"Freevibe contributors. Includes Electron and Node.js."});
  vi.outputToResourceEntries(res.entries);
 }
 res.outputResource(exe);write(bin,Buffer.from(exe.generate()));
}
