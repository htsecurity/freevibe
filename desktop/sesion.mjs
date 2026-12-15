import {mkdir, writeFile, readFile} from "node:fs/promises";
import {join} from "node:path";
import {expect} from "@playwright/test";
import {testCodex} from "./codex-prueba.mjs";

/** Self-contained test account, created only under the disposable HOME of qa.mjs.
 * Capture the CLI boundary without starting a signed-in client or calling a model. */
export async function testClient(home,reply,native=false){
  const bin=join(home,".local","bin");
  await mkdir(bin,{recursive:true});
  const script=String.raw`
const fs=require("node:fs");
const path=require("node:path");
const home=process.env.HOME;
const args=process.argv.slice(2);
const emit=row=>console.log(JSON.stringify(row));
if(args.includes("status")){
  emit({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty"});process.exit(0);
}
if(args.includes("--input-format")){
  const request=JSON.parse(fs.readFileSync(0,"utf8"));
  if(request.type!=="control_request")process.exit(8);
  const support=["low","medium","high","xhigh","max"];
  const models=[
    {value:"default",resolvedModel:"claude-opus-5-5"},
    {value:"opus",resolvedModel:"claude-opus-5-5",displayName:"Opus 5.5",supportsAutoMode:true,supportsFastMode:true,supportedEffortLevels:support},
    {value:"sonnet",resolvedModel:"claude-sonnet-4-6",displayName:"Sonnet 4.6",supportsAutoMode:true,supportedEffortLevels:["low","medium","high","max"]},
    {value:"sonnet55",resolvedModel:"claude-sonnet-5-5",displayName:"Sonnet 5.5",supportsAutoMode:true,supportedEffortLevels:support},
    {value:"haiku",resolvedModel:"claude-haiku-4-5",displayName:"Haiku 4.5",supportsAutoMode:false,supportsEffort:false}
  ];
  const response=request.request.subtype==="initialize"?{claude_code_version:"2.1.337",models,commands:[{name:"workflow-authoring"},{name:"advisor"}]}:
      {applied:{model:args[args.indexOf("--model")+1],ultracode:true,ultracodeAvailable:true,effort:"medium",advisor:args.includes("--advisor")?args[args.indexOf("--advisor")+1]:undefined},
       effective:{advisorModel:args.includes("--advisor")?args[args.indexOf("--advisor")+1]:undefined}};
  emit({type:"control_response",response:{subtype:"success",request_id:request.request_id,response}});process.exit(0);
}
if(args.at(-1)==="/usage")process.exit(0);
const input=fs.readFileSync(0,"utf8");
if(!input.includes("Freevibe project protocol"))process.exit(9);
fs.writeFileSync(path.join(home,"turno.json"),JSON.stringify({input,args}));
emit({type:"result",subtype:"success",result:JSON.stringify({answer:"Prueba local completada."})});
`;
  const source=reply?script.slice(0,script.indexOf('fs.writeFileSync(path.join(home,"turno.json")'))+reply:script;
  await writeFile(join(bin,"claude"),"#!/usr/bin/env node\n"+(native?source.replace("Freevibe project protocol","You are working in the project opened in Freevibe"):source),{mode:0o700,flag:"wx"});
}

export async function workspace({page,home,status,capture},title="Reservas de pádel"){
  await expect(page.locator("#welcome-project")).toBeVisible();
  await page.locator("#welcome-new").click();
  await expect(page.locator("#new-name")).toBeVisible();
  await page.locator("#new-name").fill(title);
  await page.locator("#new-create").click();
  const trust=page.locator("#hub-cards .pcard-opt");
  await expect(trust.first()).toBeVisible();
  await capture("confianza");
  await page.waitForTimeout(1100);
  const gate = page.locator("#hub-cards .pcard").first();
  if (await gate.getAttribute("data-armed") !== "true") {
    await trust.first().focus();
    await page.keyboard.press("ArrowUp");
    if (await gate.getAttribute("data-armed") !== "true") await trust.first().click();
  }
  await expect(gate).toHaveAttribute("data-armed","true");
  await trust.first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#proj-prompt")).toBeVisible({timeout:18000});
  await expect(page.locator("#proj-composer")).toHaveAttribute("data-agent","freevibe");
  await expect(page.locator("#star-invite")).toBeHidden();
  await page.waitForTimeout(360);
  await capture("proyecto");
  status.checks.push({trust:"explicit",picking:"project"});
  return join(home,"proyectos",title);
}
export default async function session(qa) {
  const {page,home,status,capture}=qa;
  await testClient(home);
  await testCodex(home);
  await workspace(qa);
  await page.locator("#agent-trigger").click();await page.locator("#proj-agent-claude").click();
  await page.locator("#proj-agent-model").click();
  await expect(page.locator("#agent-model-list")).toBeVisible();
  await capture("modelo");
  await expect(page.locator("#agent-ultracode")).toBeVisible();
  await page.locator('#agent-model-list [data-model="claude-sonnet-5-5"]').click();
  await page.locator('#claude-advisor').selectOption("claude-opus-5-5");
  await page.locator("#agent-ultracode").click();
  await expect(page.locator("#agent-ultracode")).toHaveAttribute("aria-checked","true");
  await page.locator('#agent-efforts [data-effort="medium"]').click();
  await capture("ultracode");
  await page.locator("#agent-model-apply").click();
  await expect(page.locator("#proj-agent-model")).toContainText("Ultracode");
  const prompt=page.locator("#proj-prompt");
  await prompt.fill("Piensa en casos límite para las reservas.");
  await prompt.press("Enter");
  await expect(page.getByText("Prueba local completada.",{exact:true}).first()).toBeVisible();
  const sent=JSON.parse(await readFile(join(home,"turno.json"),"utf8"));
  expect(sent.args).toContain("Workflow");
  expect(sent.args[sent.args.indexOf("--model")+1]).toBe("claude-sonnet-5-5");
  expect(sent.args[sent.args.indexOf("--advisor")+1]).toBe("claude-opus-5-5");
  await expect(page.locator(".run-total")).toContainText("Advisor configurado");
  await expect(page.locator('.run-row[data-kind="advisor"]')).toHaveCount(0);
  expect(sent.args[sent.args.indexOf("--effort")+1]).toBe("medium");
  expect(JSON.parse(sent.args[sent.args.indexOf("--settings")+1])).toEqual({ultracode:true});
  await page.locator("#agent-trigger").click();await page.locator("#proj-agent-codex").click();
  await expect(page.locator("#agent-trigger")).toContainText("Codex");
  await expect(page.locator("#proj-agent-model")).not.toContainText(/Advisor|Ultracode/);
  await page.locator("#agent-trigger").click();await page.locator("#proj-agent-claude").click();
  await expect(page.locator("#agent-trigger")).toContainText("Claude");
  await expect(page.locator("#proj-agent-model")).not.toContainText(/Advisor|Ultracode/);
  status.checks.push({verified:"CLI fixture",ultracode:true,reasoning:"medium",advisor:"claude-opus-5-5",resets:true});
}
