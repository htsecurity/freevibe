// Start the installed EXE again, with the same private profile, without sending a prompt.
import {join} from "node:path";
import {expect} from "@playwright/test";
import {realpath,readFile,readdir} from "node:fs/promises";
export default async function reopen({page,out,report}) {
 const home=process.env.WINUSER;
 if(!home||!(await realpath(home)).startsWith(process.env.FVBASE+"/qa/Win laboratory/Bottles/FreevibeQA/drive_c/"))throw Error("Not the disposable test bottle");
 const previous=JSON.parse(await readFile(join(out,"test.json"),"utf8"));
 const folder=previous.project.folder;
 if(!/^Pistas Norte QA [0-9]{5}$/u.test(folder)||previous.phase!=="done"||previous.exit[0]!==0)throw Error("Incomplete previous launch");
 let messages=0;
 await page.route("**/app/api/projects/*/input",route=>{messages++;return route.abort();});
 report.phase="reopen";
 const click=async node=>{
  await expect(node).toBeVisible({timeout:11000});
  if(!await node.isEnabled())throw Error("Disabled control");
  await node.focus({timeout:4500});await page.keyboard.press("Enter");
 };
 if(!await page.locator("#proj-prompt").isVisible()){
   const row=page.locator(".pick-row").filter({hasText:folder}).first();
   await click(row.locator(".pick-recent"));
 }
 await expect(page.locator("#proj-h1")).toHaveText(folder,{timeout:26000});
 const box=page.locator("#proj-prompt");
 await expect(box).toBeVisible();
 await expect(box).toHaveValue("El domingo también se juega. Guarda mi idea para mañana.",{timeout:12000});
 report.restored=true;
 const erase=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/draft")&&r.request().postDataJSON().action==="forget",{timeout:11000});
 await box.fill("");
 const receipt=await (await erase).json();
 expect(receipt.data.state).toBe("empty");
 await page.reload({waitUntil:"domcontentloaded"});
 await expect(page.locator("#proj-h1")).toHaveText(folder,{timeout:24000});
 await expect(box).toHaveValue("");
 const remaining=await readdir(join(home,folder));
 expect(messages).toBe(0);
 expect(remaining).toEqual([]);
 report.restart={folder,cleared:true,submitted:messages,files:remaining.length};
}
