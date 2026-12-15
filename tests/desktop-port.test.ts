import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {mkdtemp,readFile,rm,stat,symlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {desktopBind} from "../src/web/desktop-port.js";
import {LoopbackTakenError} from "../src/gateway/bind.js";

let home:string,file:string;
beforeEach(async()=>{
  home=await mkdtemp(join(tmpdir(),"fv-profile-"));
  file=join(home,"desktop-port.json");
});
afterEach(async()=>{if(home)await rm(home,{recursive:true,force:true});});

function testListener(){
  const attempts:number[]=[];
  const busy=new Set<number>();
  let next=57310;
  const start=async(port:number)=>{
    attempts.push(port);
    if(busy.has(port))throw new LoopbackTakenError("127.0.0.1",port);
    return {port:port||++next};
  };
  return {busy,attempts,start};
}
describe("desktop preference continuity",()=>{
  it("tries the configured origin first on a 0.6.2 upgrade, then uses a stable spare during collisions",async()=>{
    const {attempts,busy,start}=testListener();
    expect((await desktopBind(home,4141,start)).port).toBe(4141);
    busy.add(4141);
    expect((await desktopBind(home,4141,start)).port).toBe(57311);
    expect((await desktopBind(home,4141,start)).port).toBe(57311);
    busy.clear();
    expect((await desktopBind(home,4141,start)).port).toBe(4141);
    expect(attempts).toEqual([4141,4141,0,4141,57311,4141]);
    expect(JSON.parse(await readFile(file,"utf8"))).toEqual({requested:4141,primary:4141,spare:57311});
    if(process.platform!=="win32")expect((await stat(file)).mode&0o077).toBe(0);
  });
  it("remembers a new profile's first successful origin after the other app exits, respecting an explicit port change",async()=>{
    const {attempts,busy,start}=testListener();
    busy.add(4141);
    expect((await desktopBind(home,4141,start)).port).toBe(57311);
    busy.clear();
    expect((await desktopBind(home,4141,start)).port).toBe(57311);
    expect((await desktopBind(home,9090,start)).port).toBe(9090);
    expect(attempts).toEqual([4141,0,57311,9090]);
    expect(JSON.parse(await readFile(file,"utf8"))).toEqual({requested:9090,primary:9090});
  });
  it("ignores invalid hints and leaves unrecognised data untouched",async()=>{
    const {attempts,start}=testListener();
    for(const text of ['{"requested":4141,"primary":-1}', '{"requested":4141,"primary":90000}',"[]","{","x".repeat(512)]){
      await writeFile(file,text);
      expect((await desktopBind(home,4141,start)).port).toBe(4141);
      expect(await readFile(file,"utf8")).toBe(text);
    }
    expect(new Set(attempts)).toEqual(new Set([4141]));
  });
  it.skipIf(process.platform==="win32")("will neither read nor replace a linked file",async()=>{
    const {attempts,start}=testListener();
    const text='{"requested":4141,"primary":1234}';
    await writeFile(file+".elsewhere",text);
    await symlink(file+".elsewhere",file);
    await desktopBind(home,4141,start);
    expect(attempts).toEqual([4141]);
    expect(await readFile(file,"utf8")).toBe(text);
  });
  it("honours errors other than a bind conflict and stores no hint for a custom CLI home",async()=>{
    const {busy,start}=testListener();
    await expect(desktopBind(home,4141,async()=>{throw Error("interrupted");})).rejects.toThrow("interrupted");
    busy.add(4141);
    expect((await desktopBind(undefined,4141,start)).port).toBe(57311);
    await expect(stat(file)).rejects.toMatchObject({code:"ENOENT"});
  });
});
