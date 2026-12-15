// Start from the desktop welcome page and export one offline booking app.
import {join} from "node:path";
import {mkdir,readFile,copyFile} from "node:fs/promises";
import {expect} from "@playwright/test";
export default async({home,page,status,capture,browser})=>{
 const d=join(home,"Mi horario");await mkdir(d);
 await page.locator("#welcome-create").click();
 await page.locator('.fc-template[data-kind="booking"]').click();
 const slot=hour=>page.locator('.fvm [data-slot="'+hour+'"]');
 const busy=page.locator('.fc-hour[data-time="18:00"]');
 const save=page.locator("#fc-save");
 const action=page.locator(".fvm .fvm-main");
 await expect(busy).toHaveAttribute("aria-pressed","true");
 await expect(slot("18:00")).toBeDisabled();
 await capture("reservas-inicio");
 await busy.click();await expect(slot("18:00")).toBeEnabled();
 await busy.click();await expect(slot("18:00")).toBeDisabled();
 await page.locator("#fc-items").fill("18:00\n18:45");await expect(save).toBeDisabled();
 await expect(page.locator("#fc-error")).toContainText("una hora");
 await page.locator("#fc-items").fill("17:00\n18:00\n19:00\n20:00");await expect(save).toBeEnabled();
 await slot("19:00").click();
 await expect(action).toContainText("19:00");await capture("reservas-elige");
 await action.click();
 await expect(slot("19:00")).toHaveText(/Reservada/);
 await expect(action).toBeDisabled();
 await expect(slot("18:00")).toBeDisabled();await capture("reservas-confirmada");
 await slot("19:00").click();
 await expect(action).toContainText("Cancelar");
 await action.click();await expect(slot("19:00")).toHaveText(/Libre/);
 const session=await browser.newBrowserCDPSession();
 await session.send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:d,eventsEnabled:true});
 const downloaded=new Promise((res,rej)=>{
  const timer=setTimeout(()=>rej(Error("Download timed out")),12000);
  session.on("Browser.downloadProgress",event=>{if(event.state!=="inProgress"){clearTimeout(timer);if(event.state==="completed")res(event.filePath);else rej(Error("Cancelled"));}});
 });
 await save.click();
 const file=await downloaded;
 expect(await readFile(file,"utf8")).toContain("Pista Norte");
 await copyFile(file,join(home,"Pista Norte.html"));
 await page.locator("#fc-title").fill("Para descartar");
 await page.locator("#fc-file").setInputFiles(file);
 await expect(page.locator("#fc-title")).toHaveValue("Para descartar");
 await page.getByRole("button",{name:"Usar estos datos",exact:true}).click();
 await expect(page.locator("#fc-title")).toHaveValue("Pista Norte");
 await expect(slot("18:00")).toBeDisabled();await expect(slot("19:00")).toBeEnabled();
 status.checks.push({template:"booking",busy:"18:00",confirmed:"19:00",cancel:true,invalidOverlap:true,export:true,import:true});
}
