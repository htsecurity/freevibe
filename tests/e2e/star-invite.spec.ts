import {test,expect,type Page} from "@playwright/test";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {CI_VARIABLES,offerStarPrompt,STAR_PROMPT_FILE} from "../../src/app/star-prompt.js";
import {projectRig} from "./project-rig.js";

function interactive(){
  const env=["CI","FREEVIBE_NO_STAR_PROMPT",...CI_VARIABLES].map(key=>({key,v:process.env[key]}));
  for(const {key} of env)Reflect.deleteProperty(process.env,key);
  return ()=>{for(const {key,v} of env)if(v!==undefined)process.env[key]=v;else Reflect.deleteProperty(process.env,key);};
}

async function download(page:Page){
  const [file]=await Promise.all([page.waitForEvent("download"),page.locator("#fc-save").click()]);
  expect(file.suggestedFilename()).toMatch(/\.html$/u);
}
for(const lang of ["es","en"] as const){
  test("one unintrusive local invitation after the first actual download · "+lang,async({page})=>{
    const restore=interactive();
    const rig=await projectRig(page,[]);
    const remote:string[]=[],bodies:string[]=[];
    const home=join(rig.api.home,".freevibe");
    try {
      page.on("request",r=>{
        if(r.url().includes("github.com"))remote.push(r.url());
        if(r.url().endsWith("/app/api/star-prompt"))bodies.push(r.postData()??"");
      });
      const invite=page.locator("#star-invite");
      await expect(invite).toBeHidden();
      await page.goto(rig.origin+"/#/crear");
      if(lang==="en")await page.locator('button[data-lang="en"]:visible').first().click();
      await page.locator("#fc-title").fill("");
      await expect(page.locator("#fc-save")).toBeDisabled();
      await expect(invite).toBeHidden();
      await page.locator("#fc-title").fill("Private title");
      await download(page);
      await expect(invite).toBeVisible();
      await expect(invite).toBeInViewport();
      await expect(invite.locator("p")).toHaveText(lang==="en"?"If Freevibe helped you, would you give us a star on GitHub?":"Si Freevibe te resulta útil, ¿nos dejas una estrella en GitHub?");
      await expect(invite.locator("a")).toHaveAttribute("href","https://github.com/htsecurity/freevibe");
      await expect(invite.locator("a")).toHaveAttribute("rel","noopener noreferrer");
      expect(await invite.evaluate(n=>!n.contains(document.activeElement))).toBe(true);
      if(process.env.FV_DIRECT_SHOTS && test.info().project.name==="chromium"){
        await mkdir(process.env.FV_DIRECT_SHOTS,{recursive:true});
        await page.screenshot({path:join(process.env.FV_DIRECT_SHOTS,"invitation-"+lang+".png")});
      }
      await page.locator("#star-dismiss").click();
      await expect(invite).toBeHidden();
      await download(page);
      expect(bodies).toEqual(["{}"]);
      expect(JSON.parse(await readFile(join(home,STAR_PROMPT_FILE),"utf8"))).toEqual({shown:true,completed:1});
      expect(await offerStarPrompt({home,env:{},completed:true,exitCode:0,stdinIsTTY:true,stdoutIsTTY:true,write:()=>{throw Error("repeated");}})).toBeUndefined();
      await page.reload();
      const answered=page.waitForResponse(r=>r.url().endsWith("/app/api/star-prompt"));
      await download(page);
      expect((await (await answered).json()).data.show).toBe(false);
      await expect(invite).toBeHidden();
      expect(remote).toEqual([]);
      expect(page.context().pages()).toHaveLength(1);
    } finally {await rig.close();restore();}
  });
}
test("a previous build's shown flag, CI and a profile opt-out never show the invitation",async({page})=>{
  const restore=interactive();
  const rig=await projectRig(page,[]);
  try{
    await page.goto(rig.origin+"/#/crear");
    for(const mode of ["ci","off","upgrade"]){
      if(mode==="ci")process.env.CI="1";else delete process.env.CI;
      if(mode==="off")process.env.FREEVIBE_NO_STAR_PROMPT="1";else delete process.env.FREEVIBE_NO_STAR_PROMPT;
      const path=join(rig.api.home,".freevibe",STAR_PROMPT_FILE);
      if(mode==="upgrade")await writeFile(path,JSON.stringify({shown:true,completed:8}));
      await page.reload();
      const answered=page.waitForResponse(r=>r.url().endsWith("/app/api/star-prompt"));
      await download(page);
      expect((await (await answered).json()).data.show).toBe(false);
      await expect(page.locator("#star-invite")).toBeHidden();
      if(mode!=="upgrade")await expect(readFile(path)).rejects.toThrow();
    }
  } finally {await rig.close();restore();}
});
