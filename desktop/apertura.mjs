// Real, offline desktop rendering. The client lists a fixed catalogue. No requests are sent.
import {join} from "node:path";
import {writeFile} from "node:fs/promises";
import {expect} from "@playwright/test";
import {workspace,testClient} from "./sesion.mjs";
export default async function trial(qa){
 const {home,page,captures,capture,status}=qa;
 await testClient(home);
 await workspace(qa);
 const close=page.locator("#star-dismiss");
 if(await close.isVisible())await close.click();
 const prompt=page.locator("#proj-prompt");
 await expect(prompt).toBeVisible();
 await capture("proyecto");
 await page.locator("#agent-trigger").click();await page.locator("#proj-agent-claude").click();
 await expect(page.locator("#proj-agent-model")).toBeVisible();
 await page.locator("#proj-agent-model").click();
 const model=page.locator('#agent-model-list [data-model="claude-opus-5-5"]');
 await expect(model).toBeVisible();
 await model.click();
 await page.locator('[data-effort="medium"]').click();
 await capture("modelo");
 await page.locator("#agent-model-apply").click();
 await prompt.focus();
 await page.waitForTimeout(300);
 const q="Quiero una app para reservar pista sin que se solapen las horas.";
 const words=q.split(" ");const frames=[];
 for(let n=0;n<=words.length;n++){
  await prompt.fill(words.slice(0,n).join(" "));
  await page.waitForTimeout(40);
  frames.push(await prompt.boundingBox());
  await page.screenshot({path:join(captures,"idea"+n+".png"),animations:"disabled",caret:"hide"});
 }
 await writeFile(join(captures,"idea.json"),JSON.stringify({frames,q}));
 status.checks.push({firstTask:q,frames:frames.length,sent:false});
 await prompt.fill("");
}
