// Build and check an NSIS offline installer. Run after desktop/build.mjs win32-x64.
import { readFileSync as read, writeFileSync as write, mkdirSync, readdirSync, statSync, existsSync } from "node:fs";
import { execFileSync as run } from "node:child_process";
import { join } from "node:path";
import { asset,cache,workspace,checksum } from "./prepare.mjs";
const script=import.meta.dirname;
const nsis=join(cache,"nsis"),compiler=join(nsis,"mac","makensis");
if(!existsSync(compiler))run("7zz",["x","-y","-o"+nsis,await asset("nsis.7z")],{stdio:"ignore"});
const pkg=JSON.parse(read(join(workspace,"packages","win32-x64.json"),"utf8"));
const {app,version,run:base}=pkg;
const manifest=join(base,"remove.nsh");
const output=join(base,"Freevibe-"+version+"-Windows-x64-Setup.exe");
const files=[],dirs=[],steps=[];
let size=0;
function inventory(parent){
  for(const entry of readdirSync(join(app,parent),{withFileTypes:true})){
    if(/["$\r\n*?\\]/u.test(entry.name))throw Error("Bad filename "+entry.name);
    const path=join(parent,entry.name);
    if(entry.isDirectory()){inventory(path);dirs.push(path);}
    else if(entry.isFile()){files.push(path);size+=statSync(join(app,path)).size;}
    else throw Error("Unexpected symlink in Windows package");
  }
}
function pe(file,x64){
 const buf=read(file);
 const off=buf.readUInt32LE(60);
 if(buf.toString("ascii",0,2)!=="MZ"||buf.readUInt32LE(off)!==17744)throw Error("Invalid PE "+file);
 const machine=buf.readUInt16LE(off+4);
 if(machine!==(x64?0x8664:0x14c))throw Error("Wrong architecture "+file);
 if(!file.endsWith("node.exe")&&buf.readUInt16LE(off+24+68)!==2)throw Error("Must be GUI");
 return x64?"PE32+ x64":"PE32 x86 GUI";
}
inventory("");
for(const [list,verb] of [[files,"Delete"],[dirs,"RMDir"]])for(const path of list)steps.push(verb+' "$INSTDIR\\'+path.replaceAll("/","\\")+'"');
write(manifest,"\uFEFF"+steps.join("\r\n")+"\r\n");
const values={VERSION:version,OUTPUT:output,SOURCE:app,SIZE:Math.ceil(size/1024),MANIFEST:manifest,ICON:join(workspace,"icons/Freevibe.ico")};
const args=Object.entries(values).map(([k,v])=>"-D"+k+"="+v);
run(compiler,["-V2","-INPUTCHARSET","UTF8",...args,join(script,"installer.nsi")],{cwd:base,env:{...process.env,NSISDIR:nsis},stdio:"inherit"});
const checked=join(base,"Installed files check");
mkdirSync(checked,{recursive:true});
console.log("Extracting and comparing",files.length,"files");
run("7zz",["x","-mmt=1","-y","-o"+checked,output],{stdio:"inherit"});
const peTypes=[pe(output,false),pe(join(checked,"Freevibe.exe"),true),pe(join(checked,"resources/engine/runtime/node.exe"),true)];
for(const file of files)if(await checksum(join(checked,file))!==await checksum(join(app,file)))throw Error("Incorrect payload "+file);
for(const expected of ["resources/app.asar","resources/engine/dist/client/boot.js","resources/engine/engine.mjs","resources/engine/runtime/node.exe","resources/engine/dist/web/desktop.js","LICENSES.chromium.html"])if(!files.includes(expected))throw Error("Required component absent: "+expected);
const report={target:pkg.target,app,installer:output,extracted:checked,bytes:statSync(output).size,sha256:await checksum(output),comparedFiles:files.length,unpackedSize:size,peTypes};
write(join(base,"windows-check.json"),JSON.stringify(report,null,2));
write(join(workspace,"packages","windows-check.json"),JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
