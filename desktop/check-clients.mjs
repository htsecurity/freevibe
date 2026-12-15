// Run with node --test desktop/check-clients.mjs. No network or provider binary.
import {test} from "node:test";
import {strict as assert} from "node:assert";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {Readable} from "node:stream";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {mkdir,mkdtemp,realpath,readdir,readFile,writeFile,symlink,rm,stat} from "node:fs/promises";
import {stage,download} from "./app/client-install.cjs";
import {release,allowedRedirect} from "./app/client-catalog.cjs";
import {filesFor,unpack} from "./app/client-package.cjs";

const mac=release("codex","darwin","arm64"),win=release("codex","win32","x64");
const claude=release("claude","darwin","arm64");
const command=Buffer.from("inert packaging fixture\n");
const receipt=async()=>{};
const signal=new AbortController().signal;
const progress=()=>{};
const sample=(spec,bytes)=>({...spec,size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
const source=buf=>async()=>Readable.from([buf.subarray(0,4),buf.subarray(4)]);
async function folder(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),"Freevibe usuarios con espacios ")));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
function member(name,body,type="0"){
  const header=Buffer.alloc(512);
  header.write(name,0);
  header.write(body.length.toString(8).padStart(11,"0"),124);
  header.write("        ",148);
  header.write(type,156);
  header.write("ustar",257);
  header.write(header.reduce((n,b)=>n+b,0).toString(8).padStart(6,"0")+"\0 ",148);
  return Buffer.concat([header,body,Buffer.alloc((512-body.length%512)%512)]);
}
function archive(spec,extra=[],metadata={}){
  const meta=Buffer.from(JSON.stringify({version:spec.version,target:spec.triple,entrypoint:spec.entry,layoutVersion:1,
    execServer:"bin/codex-exec-server"+spec.ext,variant:"codex",resourcesDir:"codex-resources",pathDir:"codex-path",...metadata}));
  const content=filesFor(spec).map(name=>member(name,name.endsWith(".json")?meta:command));
  return gzipSync(Buffer.concat([member("bin/",Buffer.alloc(0),"5"),member("././@PaxHeader",Buffer.from("12 mtime=10\n"),"x"),
    ...content,...extra,Buffer.alloc(1024)]));
}
test("fixed client and platform pairs only",()=>{
  for(const client of ["claude","codex"]){
    for(const [platform,arch] of [["darwin","arm64"],["win32","x64"]]){
      const asset=release(client,platform,arch);
      assert.match(asset.sha256,/^[a-f0-9]{64}$/u);
      assert.equal(new URL(asset.url).hostname,client==="codex"?"github.com":"downloads.claude.ai");
      assert.ok(asset.size>100*1024*1024&&asset.size<350*1024*1024);
    }
    assert.equal(release(client,"linux","x64"),undefined);
  }
  for(const name of ["constructor","__proto__","/tmp/codex","codex.exe",null])assert.equal(release(name,"win32","x64"),undefined);
});
test("no ambient credentials or arbitrary redirect destination",async()=>{
  for(const url of ["https://example.com/a","http://release-assets.githubusercontent.com/","https://release-assets.githubusercontent.com.test/","https://u@release-assets.githubusercontent.com/","https://release-assets.githubusercontent.com:4567/file"])
    assert.equal(allowedRedirect(new URL(url)),false);
  let count=0;
  const redirect=location=>({statusCode:302,headers:{location},destroy(){}});
  await assert.rejects(download(mac,signal,async()=>{count++;return redirect("https://example.com/file");}));
  assert.equal(count,1);
  const bytes=await download(mac,signal,async url=>typeof url==="string"?redirect("https://release-assets.githubusercontent.com/a"):{statusCode:200,headers:{"content-length":String(mac.size)}});
  assert.equal(bytes.statusCode,200);
});
for(const spec of [mac,win]){
  test("accept only a complete "+spec.system+" v1 layout",async t=>{
    const base=await folder(t),input=join(base,"archive"),dest=join(base,"stage");
    await mkdir(dest);
    await writeFile(input,archive(spec));
    await unpack(input,dest,spec,signal);
    for(const file of filesFor(spec))if(!file.endsWith(".json"))assert.deepEqual(await readFile(join(dest,file)),command);
  });
}
for(const [name,extra,meta] of [
  ["outside",[member("../untouched",command)]],["symlink",[member("symbolic",command,"2")]],
  ["duplicate",[member(mac.entry,command)]],["wrong-target",[],{target:win.triple}],
]){
  test("reject "+name+" without publishing",async t=>{
    const base=await folder(t),input=join(base,"archive"),dest=join(base,"stage");
    await mkdir(dest);
    await writeFile(input,archive(mac,extra,meta));
    await assert.rejects(unpack(input,dest,mac,signal));
    await assert.rejects(stat(join(base,"untouched")));
  });
}
for(const who of ["codex","claude"])test("install "+who+" inert bytes in user-owned staging only, preserve existing copies",async t=>{
  const base=await folder(t);
  const raw=who==="claude"?command:archive(mac),spec=sample(who==="claude"?claude:mac,raw);
  const trace=[],path=join(base,"Library","Application Support","Freevibe","Clients",who,"current",spec.entry);
  let checked=0;
  await stage(spec,base,signal,(step,p)=>trace.push([step,p]),source(raw),async file=>{
    assert.deepEqual(await readFile(file),command);checked++;
  });
  assert.equal(checked,1);assert.deepEqual(await readFile(path),command);
  assert.ok(trace.some(([n,val])=>n==="fetch"&&val===100));
  assert.deepEqual(trace.slice(-2).map(e=>e[0]),["verify","install"]);
  await assert.rejects(stage(spec,base,signal,progress,async()=>assert.fail("should not download"),receipt),/exists/u);
  assert.deepEqual(await readFile(path),command);
});
test("invalid size, digest, signature and cancellation leave no executable",async t=>{
  const base=await folder(t),spec=sample(claude,command);
  const root=join(base,"Library","Application Support","Freevibe","Clients");
  for(const input of [command.subarray(1),Buffer.concat([command,command]),Buffer.alloc(command.length)]){
    await assert.rejects(stage(spec,base,signal,progress,source(input),receipt),/integrity/u);
    assert.deepEqual(await readdir(root),[]);
  }
  await assert.rejects(stage(spec,base,signal,progress,source(command),async()=>{throw Error("integrity");}),/integrity/u);
  const abort=new AbortController();
  await assert.rejects(stage(spec,base,abort.signal,()=>abort.abort(),source(command),receipt));
  assert.deepEqual(await readdir(root),[]);
});
test("do not follow a link at the destination",async t=>{
  const base=await folder(t),destination=join(base,"preserve");
  await mkdir(destination);await symlink(destination,join(base,"Library"));
  await assert.rejects(stage(sample(claude,command),base,signal,progress,source(command),receipt));
  assert.deepEqual(await readdir(destination),[]);
});
