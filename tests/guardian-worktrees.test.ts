import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkedFolders } from "../src/guardian/worktrees.js";

let dir: string, root: string, common: string;
const identity = (s:string) => s;
const line = (path:string, value:string) => writeFile(path,value+"\n");

beforeEach(async()=>{
  dir = await realpath(await mkdtemp(join(tmpdir(),"fv-folders-")));
  root = join(dir,"shop");
  common = join(root,".git");
  await mkdir(join(common,"worktrees"),{recursive:true});
  await line(join(common,"HEAD"),"ref: refs/heads/main");
});
afterEach(async()=>{ await rm(dir,{recursive:true,force:true}); });

// Metadata fixtures only. No Git commands and no dependency on a global Git config.
async function fixture(name:string, tag:string, relativePaths=false) {
  const path = join(dir,name);
  const admin = join(common,"worktrees",name);
  await mkdir(path);
  await mkdir(admin);
  await line(join(admin,"commondir"),"../..");
  await line(join(admin,"HEAD"),tag);
  const dot = join(path,".git");
  await line(join(admin,"gitdir"),relativePaths ? relative(admin,dot) : dot);
  await line(dot,"gitdir: "+(relativePaths ? relative(path,admin) : admin));
  return {path,admin,dot};
}

describe("available Git worktrees",()=>{
  it("recognizes branch names, detached checkouts and relative pointers from either side",async()=>{
    const a=await fixture("editor uno","ref: refs/heads/cart/total");
    const b=await fixture("editor dos","d".repeat(40),true);
    for(const from of [root,a.path,b.path]) {
      const {folders,partial}=await linkedFolders(from,identity);
      expect(partial).toBe(false);
      expect(folders).toHaveLength(3);
      expect(folders[0]).toMatchObject({path:from,current:true});
      expect(folders.filter(f=>f.current)).toHaveLength(1);
      expect(folders).toContainEqual({path:b.path,branch:"dddddddddd",detached:true,current:from===b.path});
      expect(folders).toContainEqual({path:a.path,branch:"cart/total",detached:false,current:from===a.path});
    }
  });

  it("ignores stale paths, one-way records, wrong repositories and invisible metadata",async()=>{
    const stale=await fixture("stale","ref: refs/heads/stale");
    const single=await fixture("one-way","ref: refs/heads/orphan");
    const other=await fixture("other","ref: refs/heads/another");
    await fixture("odd","ref: refs/heads/invisible\u202e");
    await fixture("two-lines","ref: refs/heads/good\nmalformed");
    await rm(stale.dot);
    await line(single.dot,"gitdir: "+other.admin);
    await line(join(other.admin,"commondir"),"../wrong");
    const report=await linkedFolders(root,identity);
    expect(report.partial).toBe(true);
    expect(report.folders.map(f=>f.path)).toEqual([root]);
    expect((await linkedFolders(single.path,identity)).folders).toEqual([]);
    expect((await linkedFolders(other.path,identity)).folders).toEqual([]);
  });

  it("refuses oversized or linked metadata and never returns redacted labels or paths",async()=>{
    const large=await fixture("large","ref: refs/heads/"+"x".repeat(4200));
    const multi=await fixture("duplicate","ref: refs/heads/duplicate");
    await link(join(multi.admin,"HEAD"),join(dir,"extra"));
    await fixture("confidential","ref: refs/heads/a");
    await fixture("user","ref: refs/heads/confidential");
    const redact=(s:string)=>s.replace("confidential","[redacted]");
    const report=await linkedFolders(root,redact);
    expect(report.partial).toBe(true);
    expect(report.folders.map(f=>f.path)).toEqual([root]);
    expect((await linkedFolders(large.path,identity)).folders).toEqual([]);
    expect((await linkedFolders(dir,identity)).folders).toEqual([]);
  });

  it.skipIf(process.platform==="win32")("will not follow a symlink posing as an admin directory or a checkout pointer",async()=>{
    const child=await fixture("linked","ref: refs/heads/linked");
    await symlink(child.admin,join(common,"worktrees","alias"));
    const mark=join(dir,"mark");
    await line(mark,"gitdir: "+child.admin);
    await rm(child.dot);
    await symlink(mark,child.dot);
    expect((await linkedFolders(root,identity)).folders.map(f=>f.path)).toEqual([root]);
    expect((await linkedFolders(child.path,identity)).folders).toEqual([]);
  });
});
