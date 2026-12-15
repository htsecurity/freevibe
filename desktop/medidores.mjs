import {expect} from "@playwright/test";
import {writeFile} from "node:fs/promises";
import {join,dirname,basename} from "node:path";
import {workspace as testBase} from "./prepare.mjs";
import {testClient,workspace} from "./sesion.mjs";
import {testCodex} from "./codex-prueba.mjs";

export default async function meters(qa){
 const {home,context,page,capture,status}=qa;
 if(dirname(home)!==join(testBase,"qa")||!/^Perfil de prueba [A-Za-z0-9]{6}$/u.test(basename(home))||process.env.QA_HOME)throw Error("Isolated profile required");
 await testClient(home,`
 const mark=p=>path.join(home,p);
 const waiting=(p,f)=>{const end=Date.now()+24000;
   const t=setInterval(()=>{if(fs.existsSync(mark(p))||Date.now()>end){clearInterval(t);f();}},80);};
 const reading=(used,pct)=>emit({type:"status",context_window:{context_window_size:100000,used_percentage:used,current_usage:{input_tokens:used*1000-1000,cache_read_input_tokens:1000}},
   rate_limits:{five_hour:{used_percentage:91},seven_day:{used_percentage:pct,resets_at:Math.floor(Date.now()/1000)+48000}}});
 emit({type:"system",subtype:"task_started",task_id:"bookings",task_type:"local_agent",description:"Revisar los horarios de las pistas"});
 reading(12,31);
 waiting("next",()=>{
   reading(24,38);
   emit({type:"rate_limit_event",rate_limit_info:{rateLimitType:"five_hour",status:"allowed",utilization:.94}});
   waiting("finish",()=>{
     emit({type:"system",subtype:"task_notification",task_id:"bookings",status:"completed"});
     emit({type:"result",subtype:"success",usage:{input_tokens:228321,output_tokens:1012},result:JSON.stringify({answer:"La pista Norte está libre a las 19:00."})});
   });
 });`);
 await testCodex(home,`emit({type:"turn.completed",usage:{input_tokens:950011,output_tokens:151}});`);
 const week=(value,wait)=>writeFile(join(home,"week-fixture.json"),JSON.stringify({value,wait}));
 await week(58);
 const cdp=await context.newCDPSession(page);
 const size=(width,height)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 const loc=s=>page.locator(s);
 const choose=async who=>{
   await loc("#agent-trigger").click();
   await expect(loc("#proj-agent-"+who+" .choice-state")).toHaveAttribute("data-checked","ready");
   await loc("#proj-agent-"+who).click();
   await expect(loc("#proj-composer")).toHaveAttribute("data-agent",who);
 };
 const a=loc("#live-meters b").first(),b=loc("#live-meters b").last();
 const mark=key=>writeFile(join(home,key),"1");
 const check=async (w,h)=>{
   const areas=await loc("#live-meters .lm-item").evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return [Math.floor(r.x),Math.ceil(r.right),Math.floor(r.y),Math.ceil(r.bottom)];}));
   for(const [x,r,y,z] of areas)expect(x>=0&&r<=w&&y>=0&&z<=h).toBe(true);
   const item=areas[0],other=areas[1];
   expect(item[1]<=other[0]+1||item[3]<=other[2]+1).toBe(true);
   const width=await page.evaluate(()=>globalThis.document.documentElement.scrollWidth);expect(width).toBeLessThanOrEqual(w);
   const send=await loc("#proj-send").boundingBox();
   expect(send&&send.y>=0&&send.y+send.height<=h+1&&send.x>=0&&send.x+send.width<=w+1,"Visible send/stop").toBe(true);
   status.checks.push({w,h,areas,send});
 };
 const media=(colorScheme,reducedMotion="no-preference")=>page.emulateMedia({colorScheme,reducedMotion});
 await media("dark");await size(1320,800);
 await workspace(qa,"Estudio Norte");
 await expect(loc("#live-meters")).toBeVisible();
 await expect(b).toHaveText("—");
 await choose("claude");
 await loc("#proj-prompt").fill("¿Qué pista está libre a las siete? Revisa el horario antes de reservar.");
 await loc("#proj-prompt").press("Enter");
 await expect(a).toHaveText("12%");
 await expect(b).toHaveText("31%");
 await expect(loc("#proj-work")).toHaveAttribute("data-status","running");
 await check(1320,800);
 await mark("next");await expect(a).toHaveText("24%");await expect(b).toHaveText("38%");
 await expect(loc("#proj-work")).toHaveAttribute("data-status","running");
 await capture("01-Contexto-en-directo");
 await loc("#live-meters").click();
 await expect(loc("#meter-detail")).toContainText("tokens");
 await expect(loc("#meter-detail")).toContainText("renueva");
 await capture("02-Detalle");
 await page.keyboard.press("Escape");await expect(loc("#meter-detail")).toBeHidden();
 await size(390,802);await media("light","reduce");await page.waitForTimeout(300);
 await check(390,802);
 await expect(loc("#live-meters .lm-unit").last()).toBeVisible();
 for(const target of ["#proj-prompt","#agent-trigger","#proj-agent-model","#proj-permissions","#ctl-where","#proj-loc"]){
    const box=await loc(target).boundingBox();
    expect(box&&box.x>=0&&box.x+box.width<=391&&box.y>=0&&box.y+box.height<=802,target+" usable on a phone").toBe(true);
 }
 await capture("03-Chat-estrecho");
 await size(1280,775);await check(1280,775);await capture("04-Chat-claro");
 await mark("finish");
 await expect(loc("#proj-work")).toHaveAttribute("data-status","done");
 await expect(a).toHaveText("24%");await expect(b).toHaveText("38%");
 await choose("codex");
 const focus=()=>page.evaluate(()=>globalThis.window.dispatchEvent(new globalThis.Event("focus")));
 const visible=await page.evaluate(()=>globalThis.document.visibilityState);
 status.checks.push({visible});
 if(visible==="hidden"){await loc("#live-meters").click();await loc("#meter-refresh").click();await page.keyboard.press("Escape");}
 await expect(b).toHaveText("58%");
 await expect(a).not.toHaveText("24%");
 await capture("05-Codex");
 const reload=async()=>{await loc("#live-meters").click();await loc("#meter-refresh").click();await page.keyboard.press("Escape");};
 await week(undefined);await reload();await expect(b).toHaveText("—");
 await week(0);await reload();await expect(b).toHaveText("0%");
 await week(19);await reload();await expect(b).toHaveText("19%");
 await week(77,1300);await reload();await choose("claude");
 await page.waitForTimeout(1500);await expect(b).toHaveText("—");
 await focus();await expect(b).toHaveText("—");
 await loc("#proj-agent-usage").click();
 await expect(loc("#qm-privacy")).toBeVisible();await loc("#qm-privacy").click();
 await page.goBack();await expect(loc("#proj-prompt")).toBeVisible();
 await expect(a).toHaveText("••");await expect(b).toHaveText("••");
 expect(await loc("#live-meters, #meter-detail").evaluateAll(nodes=>nodes.every(node=>!/[0-9]%/.test(node.title+" "+node.getAttribute("aria-label")+" "+node.textContent)&&!node.querySelector("[stroke-dasharray]")))).toBe(true);
 await capture("06-Cifras-ocultas");
 status.checks.push({simulation:true,weekly:[31,38,58,null,0,19],context:[12,24],lateReadingIgnored:true,privacy:true});
}
