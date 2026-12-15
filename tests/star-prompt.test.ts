import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimStarPrompt, CI_VARIABLES, offerStarPrompt, SESSIONS_BEFORE_STAR, STAR_PROMPT_FILE, type StarPromptOptions } from "../src/app/star-prompt.js";

/**
 * The star line is local, once, and after the first interactive success in either interface.
 * It never calls the network.
 */

const EN = "If Freevibe helped you, would you give us a star on GitHub? https://github.com/htsecurity/freevibe";
const ES = "Si Freevibe te resulta útil, ¿nos dejas una estrella en GitHub? https://github.com/htsecurity/freevibe";

let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freevibe-star-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const file = (): string => join(home, STAR_PROMPT_FILE);

async function saved(): Promise<{ completed: number; shown: boolean }> {
  return JSON.parse(await readFile(file(), "utf8")) as { completed: number; shown: boolean };
}

async function finish(over: Partial<StarPromptOptions> = {}): Promise<string | undefined> {
  return offerStarPrompt({
    home,
    env: {},
    lang: "en",
    stdoutIsTTY: true,
    stdinIsTTY: true,
    headless: false,
    exitCode: 0,
    completed: true,
    write: () => undefined,
    ...over,
  });
}

describe("offerStarPrompt", () => {
  it("shows on the first clean terminal exit and never repeats", async () => {
    expect(SESSIONS_BEFORE_STAR).toBe(1);
    expect(await finish()).toBe(EN);
    expect(await saved()).toEqual({completed:1,shown:true});
    if(process.platform!=="win32")expect((await stat(file())).mode&0o777).toBe(0o600);
    expect(await finish({lang:"es"})).toBeUndefined();
    expect(await saved()).toEqual({completed:1,shown:true});
  });
  it("prints a single standalone line in Spanish",async()=>{
    const lines:string[]=[];
    const previous=process.stdout.write;
    process.stdout.write=((part:string|Uint8Array)=>{lines.push(String(part));return true;}) as typeof previous;
    try {
      await finish({lang:"es",write:undefined});
      await finish({write:undefined});
    } finally {process.stdout.write=previous;}
    expect(lines.join("")).toBe("\n"+ES+"\n");
  });
  it("keeps opted-out profiles untouched",async()=>{
    for(const value of ["1","yes","true"]){
      const env={FREEVIBE_NO_STAR_PROMPT:value};
      expect(await finish({env})).toBeUndefined();
      expect(await claimStarPrompt({home,env})).toBe(false);
    }
    await expect(stat(file())).rejects.toThrow();
    expect(await finish({env:{FREEVIBE_NO_STAR_PROMPT:"0"}})).toBe(EN);
  });
  it("does not ask in CI, including named providers and redirected input or output",async()=>{
    for(const env of [{CI:"true"},{CI:"1"},...CI_VARIABLES.map(key=>({CI:"0",[key]:"1"}))]){
      expect(await finish({env})).toBeUndefined();
      expect(await claimStarPrompt({home,env})).toBe(false);
    }
    for(const o of [{headless:true},{exitCode:1},{exitCode:2},{completed:false},{stdoutIsTTY:false},{stdinIsTTY:false}])
      expect(await finish(o)).toBeUndefined();
    await expect(stat(file())).rejects.toThrow();
    expect(await finish({env:{CI:"false",FREEVIBE_NO_STAR_PROMPT:""}})).toBe(EN);
  });
  it("honors the old shown flag even after upgrading",async()=>{
    await writeFile(file(),JSON.stringify({shown:true,completed:199}));
    expect(await finish()).toBeUndefined();
    expect(await claimStarPrompt({home,env:{}})).toBe(false);
    expect(await saved()).toEqual({shown:true,completed:199});
  });
  it("migrates older counters without extra waiting",async()=>{
    await writeFile(file(),JSON.stringify({shown:false,completed:2}));
    expect(await finish()).toBe(EN);
    expect(await saved()).toEqual({shown:true,completed:3});
    expect(await claimStarPrompt({home,env:{}})).toBe(false);
  });
  it("only lets one of many tabs or processes claim the invitation",async()=>{
    const many=await Promise.all(Array.from({length:42},(_,i)=>i%2===0?claimStarPrompt({home,env:{}}):finish().then(Boolean)));
    expect(many.filter(Boolean)).toHaveLength(1);
    expect(await saved()).toEqual({shown:true,completed:1});
  });
  it("shares the state across web then terminal",async()=>{
    expect(await claimStarPrompt({home,env:{}})).toBe(true);
    expect(await finish()).toBeUndefined();
  });
  it("does not interrupt startup or application exit if state cannot be written",async()=>{
    await writeFile(file(),"existing file");
    expect(await finish({home:file()})).toBeUndefined();
    expect(await finish({write:()=>{throw new Error("pipe closed");}})).toBeUndefined();
    expect(await finish()).toBeUndefined();
  });
  it("recovers a broken old flag, without making any network request",async()=>{
    await writeFile(file(),"{not json","utf8");
    const calls:string[]=[];
    const previous=globalThis.fetch;
    globalThis.fetch=((input:string)=>{calls.push(String(input));throw new Error("network");}) as typeof fetch;
    try {
      expect(await finish({env:{CI:"0"}})).toBe(EN);
      expect(await claimStarPrompt({home,env:{}})).toBe(false);
    } finally {globalThis.fetch=previous;}
    expect(calls).toEqual([]);
  });
});
