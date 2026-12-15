// Start the installed app twice on the *same disposable* QA_HOME after respuesta071 "main".
// The real user's profile, projects and clients are not suitable for this test.
import {readFile,realpath} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
export default async function trial({page,context,home,status,capture}){
  const phase=process.env.QA_071;
  if(!["simple","restore"].includes(phase) || home!==process.env.QA_HOME ||
     !/\/FreevibeBuild\/qa\/Perfil de prueba [A-Za-z0-9]{6}$/u.test(home)||
     await realpath(home)!==home||await readFile(join(home,"test-mode"),"utf8")!=="main")
     throw Error("Run respuesta071.mjs in a new disposable profile first.");
  const events=async()=>String(await readFile(join(home,"local-evidence.jsonl"))).trim().split("\n").map(line=>JSON.parse(line).type);
  const checkNoResend=async()=>expect(await events()).toEqual(["prompt","steer","steer"]);
  await checkNoResend();
  const cdp=await context.newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
  const loc=selector=>page.locator(selector), log=loc("#proj-log-col");
  const open=page.getByRole("button",{name:"Continuar la última conversación de Reservas del club"});
  const sidetab=loc(".side-session").filter({hasText:"Al pulsar"}).first();
  const openProject=async()=>{
    await expect(open.or(sidetab).or(loc("#proj-prompt")).first()).toBeVisible({timeout:8000});
    if(await open.isVisible())await open.click();
    else if(!await loc("#proj-prompt").isVisible())await sidetab.click();
    await expect(loc("#proj-prompt")).toBeVisible();
    await expect(log).toContainText("antes de avanzar.");
    await expect(log.locator(".steer-receipt")).toHaveCount(2);
    await expect(loc("#proj-queue .queue-item")).toHaveCount(0);
    await expect(loc("#proj-steer")).toBeHidden();
    await expect(loc("#proj-prompt")).toHaveValue("");
  };
  const expected=phase==="simple"?"steps":"simple", wanted=phase==="simple"?"simple":"steps";
  const checkView=async name=>{
    if(name==="simple") await expect(log.locator(".trace-line")).toHaveCount(0);
    else await expect(log.locator(".trace-fold")).toHaveCount(1);
    const timeline=await log.innerText();
    expect(timeline).not.toContain("RAW_HIDDEN");
    const fragments=name==="simple"?["Ahora conserva también","Mantén el diseño","antes de avanzar."]:
      ["pantalla anterior.","Leyó 5 archivos","guardar la hora.","Ahora conserva también","Mantén el diseño","Comprobó","antes de avanzar."];
    const indexes=fragments.map(word=>timeline.indexOf(word));
    expect(indexes.every((p,i)=>p>=0&&(!i||p>indexes[i-1]))).toBe(true);
  };
  await openProject();
  await checkView(expected);
  await capture(phase==="simple"?"14-Reabrir":"15-Simplificada-al-abrir");
  const route=await page.evaluate(()=>globalThis.location.hash);
  await page.evaluate(()=>{globalThis.location.hash="#/ajustes/general";});
  await expect(loc("#conversation-title")).toBeVisible();
  const option=name=>loc('[data-conversation-choice="'+name+'"]');
  await expect(option(expected)).toHaveAttribute("aria-pressed","true");
  const save=page.waitForResponse(r=>r.request().method()==="PUT"&&new URL(r.url()).pathname==="/app/api/settings");
  await option(wanted).click(); expect((await save).ok()).toBe(true);
  await expect(option(wanted)).toHaveAttribute("aria-pressed","true");
  await page.evaluate(path=>{globalThis.location.hash=path;},route);
  await expect(log).toContainText("antes de avanzar.");
  await expect(log.locator(".steer-receipt")).toHaveCount(2);
  await checkView(wanted);
  await checkNoResend();
  status.checks.push({phase,restored:expected,selected:wanted,noResend:true,ordered:true,receipts:2});
}
