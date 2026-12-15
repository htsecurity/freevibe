import {join} from "node:path";
import {access,mkdir} from "node:fs/promises";
import {expect} from "@playwright/test";
export default async ({page,home,status,browser})=>{
 const cd=await browser.newBrowserCDPSession();
 const dir=join(home,"Descargas");
 await mkdir(dir,{recursive:true});
 const again=process.env.QA_RESTART==="1";
 const homeCreate=page.locator("#welcome-create:visible,#home-create:visible").first();
 await expect(homeCreate).toBeVisible();
 await expect(page.locator("#star-invite")).toBeHidden();
 await homeCreate.click();
 await expect(page.locator("#fc-save")).toBeVisible();
 const marker=join(home,".freevibe/star-prompt.json");
 if(!again){
  await cd.send("Browser.setDownloadBehavior",{behavior:"deny",eventsEnabled:true});
  await page.locator("#fc-save").click();
  await page.waitForTimeout(460);
  await expect(page.locator("#star-invite")).toBeHidden();
  await expect(access(marker)).rejects.toThrow();
  status.checks.push({cancelled:true});
 }
 await cd.send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:dir,eventsEnabled:true});
 await page.locator("#fc-save").click();
 await expect(page.locator(".fc-saved")).toContainText("Guardada.");
 if(again){
   await page.waitForTimeout(500);
   await expect(page.locator("#star-invite")).toBeHidden();
 }else await expect(page.locator("#star-invite")).toBeVisible();
 await access(marker);
 status.checks.push({afterSaved:true,restart:again});
}
