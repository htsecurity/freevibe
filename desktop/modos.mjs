import { expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { workspace as testRoot } from "./prepare.mjs";
import { join, dirname, basename } from "node:path";
import { testClient, workspace } from "./sesion.mjs";
import { testCodex } from "./codex-prueba.mjs";

// Exercise the packaged UI offline. Do not select or send anything to a personal account.
export default async function modes(qa){
 const {home,context,page,captures,status}=qa;
 const task=process.env.QA_MODE_TEST;
 if(!["logo","estados","sonido","silenciar","reinicio","accesible","anterior","acp","video","fallo","tacto","codex","frio"].includes(task))throw Error("Choose QA_MODE_TEST");
 const resume=task==="reinicio";
 if(dirname(home)!==join(testRoot,"qa")||!/^Perfil de prueba [A-Za-z0-9]+$/u.test(basename(home))
   ||Boolean(process.env.QA_HOME)!==resume)throw Error("Disposable profiles only");
 const cdp=await context.newCDPSession(page);
 const loc=s=>page.locator(s);
 const wait=t=>page.waitForTimeout(t);
 const posts=[];
 page.on("request",r=>{if(/\/(input|agent-access)$/.test(new URL(r.url()).pathname))posts.push(r.method());});
 const media=(colorScheme="dark",reducedMotion="no-preference",forcedColors="none")=>page.emulateMedia({colorScheme,reducedMotion,forcedColors});
 const size=(deviceScaleFactor=1,width=1366,height=826)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
 const shot=async(name,clip)=>{
   const image=await cdp.send("Page.captureScreenshot",{format:"png",fromSurface:true,clip:{...clip,scale:1}});
   const png=Buffer.from(image.data,"base64"),dpr=await page.evaluate(()=>globalThis.devicePixelRatio);
   expect(png.readUInt32BE(16)).toBe(Math.round(clip.width*dpr));
   expect(png.readUInt32BE(20)).toBe(Math.round(clip.height*dpr));
   await writeFile(join(captures,name+".png"),png);
   status.images.push(name);
 };
 const crop=async(sel,w,h,top=10)=>{
   const b=await sel.boundingBox();if(!b)throw Error("Missing control");
   return {x:Math.floor(b.x-14),y:Math.floor(b.y-top),width:w,height:h};
 };
 await size();await media();
 if(!resume){
   await testClient(home);
   if(task==="codex"){
     await testCodex(home,`
       const effort=args.find(arg=>arg.startsWith("model_reasoning_effort="));
       const model=args[args.indexOf("--model")+1];
       fs.writeFileSync(path.join(home,"selected.json"),JSON.stringify({effort,model}),{flag:"wx",mode:0o600});
       emit({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({answer:"Selección recibida en el simulador."})}});
       emit({type:"turn.completed",usage:{input_tokens:0,output_tokens:0}});
     `);
   } else await testCodex(home);
   if(task==="anterior"){
     const exe=join(home,".local","bin","claude");
     const simulated=await readFile(exe,"utf8");
     expect(simulated).toContain("2.1.337");
     await writeFile(exe,simulated.replaceAll("2.1.337","2.1.269")
       .replace('["low","medium","high","xhigh","max"]','["low","medium","high","xhigh"]'));
   }
   if(task==="acp"){
     const fixture=(await readFile(new URL("../tests/fixtures/local-acp-client.cjs",import.meta.url),"utf8"))
       .replace('root=path.join(home,"Mi pista")','root=path.join(home,"proyectos","Estudio Norte")')
       .replace('["default","high"]','["default","high","persistent"]');
     await writeFile(join(home,".local","bin","opencode"),fixture,{mode:0o700,flag:"wx"});
     await writeFile(join(home,"scenario"),"regular",{mode:0o600,flag:"wx"});
   }
   await workspace(qa,"Estudio Norte");
 }else{
   const marker=await readFile(join(home,"mute-test"),"utf8");
   expect(marker).toBe(await page.evaluate(()=>globalThis.location.origin));
   await loc(".pick-row").filter({hasText:"Estudio Norte"}).first().locator(".pick-recent").click();
   await expect(loc("#proj-prompt")).toBeVisible();
 }
 const trigger=loc("#agent-trigger");
 const panel=loc("#agent-models"),button=loc("#proj-agent-model"),ultra=loc("#agent-ultracode");
 const slider=loc("#agent-effort-slider"),rail=loc("#agent-efforts .effort-sky"),apply=loc("#agent-model-apply");
 const model=k=>loc('#agent-model-list [data-model="'+k+'"]');
 const choose=async(who,key)=>{
   await trigger.click();
   await loc("#proj-agent-"+who).click();
   await button.click();await model(key).click();
   await expect(rail).toBeVisible();
 };
 const inset=async(sel,out=4)=>{
   const r=await sel.boundingBox();if(!r)throw Error("No control");
   return {x:Math.floor(r.x)-out,y:Math.floor(r.y)-out,width:Math.floor(r.width/2)*2+2*out,height:Math.floor(r.height/2)*2+2*out};
 };
 const settled=async(quiet="rest")=>{
   await expect(rail).toHaveAttribute("data-motion",quiet,{timeout:3500});
   await expect(rail).not.toHaveAttribute("data-activation",/./u);
 };
 const dialState=async value=>expect(slider).toHaveAttribute("aria-valuetext",value);
 const panelClose=async()=>{
    const old=await rail.elementHandle();
    await page.keyboard.press("Escape");await expect(panel).not.toBeVisible();
    await expect.poll(()=>old.getAttribute("data-motion")).toBe("closed");
    expect(await old.getAttribute("data-activation")).toBeNull();
    await expect(button).toBeFocused();
 };
 if(task==="estados"){
   await choose("claude","claude-opus-5-5");await settled();
   const label=await button.innerText();
   const area=await inset(panel,0);
   await ultra.click();
   await expect(rail).toHaveAttribute("data-activation","ultracode");
   await expect(ultra).toHaveAttribute("aria-checked","true");
   await dialState("Auto");await expect(button).toHaveText(label);
   await wait(430);await shot("ultra-auto",area);
   await settled();await shot("ultra-listo",area);
   await ultra.click();await slider.press("End");await settled();
   await expect(rail).not.toHaveAttribute("data-activation",/./);
   await ultra.press("Space");await expect(rail).toHaveAttribute("data-activation","ultracode");
   await wait(427);await shot("ultra-max",area);
   await panelClose();await expect(button).toHaveText(label);
   await button.click();await expect(ultra).toHaveAttribute("aria-checked","false");
   await loc('#agent-efforts [data-effort="medium"]').click();await settled();
   await ultra.click();await wait(468);await shot("ultra-medio",area);
   await apply.click();await expect(button).toContainText("Ultracode");
   await button.click();await expect(ultra).toHaveAttribute("aria-checked","true");await settled();
   await dialState("Medio");await model("claude-sonnet-4-6").click();await expect(ultra).toBeDisabled();
   await expect(ultra).toHaveAttribute("aria-checked","false");await settled();await panelClose();
   await choose("codex","gpt-test");
   await expect(ultra).not.toBeVisible();await settled();
   const b=await inset(panel,0);
   await slider.press("End");await dialState("Persistente");
   await expect(rail).toHaveAttribute("data-activation","persistent");
   await wait(245);await shot("persistente-entra",b);
   await wait(427);await shot("persistente-lazo",b);
   await settled();await shot("persistente-listo",b);
   await slider.press("ArrowLeft");await dialState("Muy alto");
   await expect(rail).not.toHaveAttribute("data-activation",/./u);
   await loc('[data-effort="persistent"]').click();await expect(rail).toHaveAttribute("data-activation","persistent");
   await apply.click();await expect(button).toContainText("Persistente");
   await button.click();await dialState("Persistente");await settled();
   await model("gpt-6.1").click();await slider.press("End");
   await expect(rail).not.toHaveAttribute("data-activation",/./u);
   await expect(loc('[data-effort="persistent"]')).toHaveCount(0);await panelClose();
   status.checks.push({activated:["ultracode","persistent"],catalog:"test clients only",normalMax:true,applied:true,cancelled:true,reopenQuiet:true});
 }
 // Observe only the app's own generated buffers. QA runs with --mute-audio.
 const tap=()=>page.evaluate(()=>{
   const real=globalThis.AudioBufferSourceNode.prototype.start;
   const listener=globalThis.__modeTest={taps:[],contexts:[],marks:[]};
   const mark=(kind,detail)=>listener.marks.push([Math.round(globalThis.performance.now()),kind,detail]);
   const Original=globalThis.AudioContext;
   globalThis.AudioContext=class extends Original{
     constructor(...args){mark("open",globalThis.document.hidden);super(...args);
       mark("created",this.state);this.addEventListener("statechange",()=>mark("changed",this.state));}
     resume(){mark("resume",this.state);return super.resume().then(value=>{mark("ready",this.state);return value;});}
   };
   globalThis.document.addEventListener("input",event=>{
     if(event.target.id==="agent-effort-slider")mark("input",[event.target.value,event.isTrusted,globalThis.document.hidden]);
   },true);
   globalThis.AudioBufferSourceNode.prototype.start=function(...args){
     const result=real.apply(this,args);
     const b=this.buffer;
     listener.taps.push({at:(globalThis.performance.timeOrigin+globalThis.performance.now())/1000,state:this.context.state,
       rate:b.sampleRate,samples:[...b.getChannelData(0)]});
     if(!listener.contexts.includes(this.context))listener.contexts.push(this.context);
     return result;
   };
 });
 const total=()=>page.evaluate(()=>globalThis.__modeTest.taps.length);
 const sound=panel.locator(".dial-sound");
 const legend=key=>loc('#agent-efforts [data-effort="'+key+'"]');
 const clickCount=async(n,what)=>{
   await wait(250);
   const count=await total();
   if(count!==n)console.log("Playback timing",JSON.stringify(await page.evaluate(()=>globalThis.__modeTest.marks)));
   expect(count,what).toBe(n);
 };
 const drag=async()=>{
   const r=await slider.boundingBox(),mid=r.y+r.height/2;
   await page.mouse.move(r.x+24,mid);await page.mouse.down();
   await page.mouse.move(r.x+r.width-15,mid,{steps:14});
   await page.mouse.move(r.x+r.width-7,mid,{steps:5});await page.mouse.up();
 };
 if(task==="sonido"){
   await tap();await choose("claude","claude-opus-5-5");await settled();
   await expect(sound).toHaveAccessibleName("Sonido del selector");
   await expect(sound).toHaveAttribute("aria-pressed","true");
   await legend("max").hover();await ultra.hover();await legend("medium").click();
   await loc("#agent-speed-slider").press("End");await loc("#agent-speed-slider").press("Home");
   await clickCount(0,"open, hover, medium and speed are silent");
   await legend("max").click();await dialState("Máximo");await clickCount(1,"max by label");
   await legend("max").click();await slider.press("End");
   await clickCount(1,"max reselected");
   await slider.press("ArrowLeft");await slider.press("ArrowRight");
   await clickCount(2,"max via keys");
   await ultra.press("Space");await clickCount(3,"Ultracode while max");
   await ultra.click();await clickCount(3,"disable");
   await ultra.click();await clickCount(4,"reenable");
   await apply.click();await button.click();await settled();await dialState("Máximo");
   await expect(ultra).toHaveAttribute("aria-checked","true");
   await clickCount(4,"apply and restore");
   await panelClose();await choose("codex","gpt-test");
   await clickCount(4,"switch client");
   await drag();await dialState("Persistente");await clickCount(5,"drag to persistent");
   await slider.press("End");await legend("persistent").click();
   await clickCount(5,"no repeat on last notch");
   await slider.press("ArrowLeft");await clickCount(5,"back");
   await slider.press("End");await clickCount(6,"persistent by keyboard");
   await loc("#agent-efforts .dial-reset").click();await clickCount(6,"reset");
   await legend("persistent").evaluate(node=>node.click());await clickCount(6,"synthetic event");
   await slider.press("Home");await legend("persistent").click();await clickCount(7,"label persistent");
   await sound.click();await expect(sound).toHaveAttribute("aria-pressed","false");
   await slider.press("Home");await slider.press("End");await clickCount(7,"muted persistent");
   await panelClose();await choose("claude","claude-opus-5-5");
   await expect(sound).toHaveAttribute("aria-pressed","false");
   await slider.press("Home");await slider.press("End");await ultra.click();await ultra.click();
   await clickCount(7,"muted across dialogs");
   await sound.press("Space");await expect(sound).toHaveAttribute("aria-pressed","true");
   await clickCount(7,"unmute is silent");await slider.press("Home");await drag();
   await dialState("Máximo");await clickCount(8,"drag max");
   await panelClose();await wait(2500);
   const report=await page.evaluate(()=>{
     const {taps,contexts}=globalThis.__modeTest;
     return {states:contexts.map(ctx=>ctx.state),shots:taps.map(t=>({
       rate:t.rate,state:t.state,peak:Math.max(...t.samples.map(Math.abs)),
       rms:Math.sqrt(t.samples.reduce((a,x)=>a+x*x,0)/t.samples.length),
       length:t.samples.length,mark:t.samples[124],
     }))};
   });
   expect(report.states.every(x=>x==="closed")).toBe(true);
   const marks=report.shots.map(x=>x.mark);
   expect(new Set(marks).size).toBe(3);
   expect(marks).toEqual([marks[0],marks[0],marks[2],marks[2],marks[4],marks[4],marks[4],marks[0]]);
   for(const hit of report.shots){
     expect(hit.rate).toBe(48000);expect(hit.state).toBe("running");expect(hit.peak).toBeCloseTo(.255,3);
     expect(hit.rms).toBeGreaterThan(.012);expect(hit.length).toBe(4272);
   }
   status.checks.push({audio:"max, max, ultra, ultra, persistent, persistent, persistent, max",...report});
 }
 if(task==="accesible"){
   await tap();await choose("claude","claude-opus-5-5");await settled();
   await ultra.click();await expect(rail).toHaveAttribute("data-activation","ultracode");
   await media("light","reduce");await settled("reduced");await clickCount(1,"reduce during animation");
   await ultra.click();await ultra.press("Enter");
   await slider.press("End");await clickCount(3,"audio has its own preference");
   await settled("reduced");
   const staticRail=async()=>{
     const hash=()=>rail.evaluate(n=>n.toDataURL());const a=await hash();
     await wait(230);expect(await hash()).toBe(a);
     expect(await panel.evaluate(n=>n.getAnimations({subtree:true}).filter(a=>a.playState==="running").length)).toBe(0);
   };
   await staticRail();
   await sound.click();await expect(sound).toHaveAttribute("aria-pressed","false");
   await shot("ultra-reducido",await inset(panel,0));await panelClose();
   await choose("codex","gpt-test");await settled("reduced");
   await slider.press("End");await dialState("Persistente");await clickCount(3,"still silent");
   await settled("reduced");await staticRail();await shot("persistente-reducido",await inset(panel,0));
   await media("light","reduce","active");await expect(loc("#agent-efforts .dial-track")).toHaveClass(/native-rail/);
   await slider.press("ArrowLeft");await dialState("Muy alto");await slider.press("End");await dialState("Persistente");
   await clickCount(3,"forced colors and muted");await media("dark");
   await size(1,390,794);await expect(rail).toHaveAttribute("data-motion","rest");
   await slider.press("Home");await slider.press("End");await expect(rail).toHaveAttribute("data-activation","persistent");
   await wait(610);await shot("persistente-estrecho",{x:0,y:0,width:390,height:794});
   for (const control of [sound,slider,loc("#agent-models-close")]) {
     const box=await control.boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);
     expect(box.x+box.width).toBeLessThanOrEqual(391);
   }
   await panelClose();await clickCount(3,"reduced off, muted");
   status.checks.push({reduced:"during and before activation",native:true,noAnimations:true,soundIndependent:true,mobile:true});
 }
 if(task==="anterior"){
   await tap();await choose("claude","claude-opus-5-5");await settled();
   await expect(slider).toHaveAttribute("max","4");
   await ultra.press("Space");await dialState("Muy alto");await expect(ultra).toHaveAttribute("aria-checked","true");
   await expect(rail).toHaveAttribute("data-activation","ultracode");
   await clickCount(1,"Ultracode and xhigh reached together on the legacy dial");
   await apply.click();await button.click();await settled();await dialState("Muy alto");
   await expect(ultra).toHaveAttribute("aria-checked","true");await clickCount(1,"restored xhigh and Ultracode");
   await slider.press("ArrowLeft");await dialState("Alto");await expect(ultra).toHaveAttribute("aria-checked","false");
   await slider.press("End");await dialState("Muy alto");await expect(ultra).toHaveAttribute("aria-checked","false");
   await clickCount(2,"regular top notch on older client");
   await panelClose();status.checks.push({legacy:"Claude 2.1.269 fixture",onlyOne:true});
 }
 if(task==="acp"){
   await tap();
   const open=async()=>{
     await trigger.click();await loc("#proj-agent-opencode").click();
     await loc('[data-client-model="opencode/test-free"]').click();
   };
   await open();
   const range=loc("#acp-effort-slider"),effect=loc("#acp-efforts .effort-sky"),control=loc("#agent-acp .dial-sound");
   await expect(control).toBeVisible();await range.press("End");
   await expect(range).toHaveAttribute("aria-valuetext","Persistente");
   await expect(effect).toHaveAttribute("data-activation","persistent");await clickCount(1,"advertised ACP mode");
   await control.click();await range.press("Home");await range.press("End");await clickCount(1,"ACP muted");
   await page.keyboard.press("Escape");await expect(loc("#agent-acp")).not.toBeVisible();
   await choose("claude","claude-opus-5-5");await expect(sound).toHaveAttribute("aria-pressed","false");
   await ultra.click();await clickCount(1,"same preference in Claude");await panelClose();
   status.checks.push({simulatedACP:"synthetic extra mode only",sharedMute:true});
 }
 if(task==="fallo"){
   await page.evaluate(()=>{
     const Native=globalThis.AudioContext;
     globalThis.AudioContext=class extends Native {constructor(){throw new Error("device unavailable");}};
   });
   await choose("claude","claude-opus-5-5");
   await slider.press("End");await dialState("Máximo");await ultra.click();await expect(ultra).toHaveAttribute("aria-checked","true");
   await apply.click();await expect(button).toContainText("Ultracode");
   await choose("codex","gpt-test");await slider.press("End");await dialState("Persistente");
   await apply.click();await expect(button).toContainText("Persistente");
   status.checks.push({noAudioDevice:true,usable:true});
 }
 if(task==="codex"){
   await tap();await choose("codex","gpt-test");await slider.press("End");await dialState("Persistente");
   expect(posts).toEqual([]);await apply.click();await expect(button).toContainText("Persistente");
   await clickCount(1,"only the actual selection is audible");expect(posts).toEqual([]);
   await loc("#proj-prompt").fill("Confirma el modo sin cambiar archivos.");
   await loc("#proj-prompt").press("Enter");
   await expect(loc("#proj-log")).toContainText("Selección recibida en el simulador.",{timeout:15000});
   const applied=JSON.parse(await readFile(join(home,"selected.json"),"utf8"));
   expect(applied).toEqual({effort:'model_reasoning_effort="persistent"',model:"gpt-test"});
   await clickCount(1,"send and completion quiet");
   status.checks.push({localCodexOnly:true,selection:applied,timing:await page.evaluate(()=>globalThis.__modeTest.marks)});
 }
 if(task==="tacto"){
   await tap();await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
   const touch=async control=>{
     const r=await control.boundingBox();const p={x:r.x+r.width/2,y:r.y+r.height/2,id:0};
     await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[p]});
     await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
   };
   await choose("claude","claude-opus-5-5");await settled();
   await expect(sound).toHaveAccessibleName("Selector sounds");
   await touch(legend("max"));await dialState("Max");await clickCount(1,"touch max");
   await touch(ultra);await expect(ultra).toHaveAttribute("aria-checked","true");await clickCount(2,"touch Ultracode");
   await touch(ultra);await clickCount(2,"touch disable");
   await panelClose();await choose("codex","gpt-test");await settled();
   const r=await slider.boundingBox();
   const point=f=>({x:r.x+27+(r.width-54)*f,y:r.y+r.height/2,id:0});
   await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point(0)]});
   for(let j=1;j<=6;j++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[point(j/6)]});
   await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
   await dialState("Persistent");await clickCount(3,"touch drag");
   await touch(sound);await expect(sound).toHaveAttribute("aria-pressed","false");
   await expect(sound).toHaveAttribute("title","Enable selector clicks");
   await panelClose();status.checks.push({touch:"emulated touch on native controls",english:true,onlyThree:true});
 }
 if(task==="frio"){
   await tap();await choose("codex","gpt-test");await settled();
   await page.evaluate(()=>{
     // Model a slow synchronous constructor without busy-waiting on the test machine.
     const Native=globalThis.AudioContext;
     globalThis.AudioContext=class extends Native{
       constructor(...args){
         super(...args);
         const clock=globalThis.performance;
         const old=clock.now.bind(clock);
         clock.now=()=>old()+350;
         globalThis.queueMicrotask(()=>{delete clock.now;globalThis.AudioContext=Native;});
       }
     };
   });
   await slider.press("End");await dialState("Persistente");
   await clickCount(1,"cold first gesture, even if opening the audio device took 350 ms");
   await sound.click();await sound.click();await slider.press("Home");
   await page.evaluate(()=>{
     const Native=globalThis.AudioContext;
     globalThis.AudioContext=class extends Native{
       get state(){return this.late===false?super.state:"suspended";}
       async resume(){
         await super.resume();
         await new Promise(resolve=>globalThis.setTimeout(resolve,340));
         this.late=false;
       }
     };
   });
   await slider.press("End");await wait(400);await clickCount(1,"no stale click on asynchronous resume");
   await sound.click();await sound.click();await slider.press("Home");await slider.press("End");await sound.click();
   await wait(400);await clickCount(1,"no playback after mute while waiting for device");
   await panelClose();status.checks.push({synchronousColdMs:350,discardStale:true,cancelPendingOnMute:true});
 }
 if(task==="video"){
   const density=process.env.QA_RETINA==="1"?2:1;
   await size(density,1024,840);await tap();
   const film=async(name,expected,record)=>{
     const folder=join(captures,name);await mkdir(folder,{recursive:true});
     const wall=()=>page.evaluate(()=>(globalThis.performance.timeOrigin+globalThis.performance.now())/1000);
     await page.mouse.move(8,8);await settled();await wait(300);
     const geometry={viewport:[1024,840],density,modal:await panel.boundingBox(),dial:await loc("#agent-efforts").boundingBox()};
     const frames=[],writes=[],before=await total();
     const onFrame=frame=>{
       void cdp.send("Page.screencastFrameAck",{sessionId:frame.sessionId}).catch(()=>{});
       if(frames.length>540)return;
       const file="f"+String(frames.length).padStart(4,"0")+".jpg";
       const jpeg=Buffer.from(frame.data,"base64");
       writes.push(writeFile(join(folder,file),jpeg));
       frames.push({file,t:frame.metadata.timestamp});
     };
     cdp.on("Page.screencastFrame",onFrame);
     await cdp.send("Page.startScreencast",{format:"jpeg",quality:96,everyNthFrame:1,maxWidth:1024*density,maxHeight:840*density});
     await wait(185);
     const start=await wall();
     await record();
     const end=await wall();
     await cdp.send("Page.stopScreencast");cdp.off("Page.screencastFrame",onFrame);
     await Promise.all(writes);
     const sounds=await page.evaluate(n=>globalThis.__modeTest.taps.slice(n),before);
     expect(sounds.length).toBe(expected);expect(frames.length).toBeGreaterThan(20);
     expect(frames.every(f=>f.t>start-1&&f.t<end+1)).toBe(true);
     await writeFile(join(folder,"clip.json"),JSON.stringify({name,geometry,start,end,frames,sounds}));
     status.checks.push({recorded:name,frames:frames.length,duration:end-start,sounds:sounds.map(x=>x.at-start)});
   };
   await choose("claude","claude-opus-5-5");await legend("medium").click();
   await film("claude",2,async()=>{
     await wait(660);
     const box=await slider.boundingBox();
     const x=v=>box.x+27+(box.width-54)*v,y=box.y+box.height/2;
     await page.mouse.move(x(.4),y);await page.mouse.down();
     for(let i=1;i<=29;i++){
       await page.mouse.move(x(.4+.6*(1-Math.cos(Math.PI*i/29))/2),y);await wait(16);
     }
     await page.mouse.up();await dialState("Máximo");await wait(1000);
     await legend("medium").click();await wait(865);
     await ultra.click();await expect(rail).toHaveAttribute("data-activation","ultracode");
     await wait(1910);await settled();
   });
   await panelClose();await choose("codex","gpt-test");
   await legend("xhigh").click();
   await film("codex",1,async()=>{
     await wait(700);
     await legend("persistent").click();await dialState("Persistente");
     await expect(rail).toHaveAttribute("data-activation","persistent");
     await wait(2225);await settled();
   });
   await panelClose();await clickCount(3,"one click for each effect");
 }
 if(task==="silenciar"||resume){
   await tap();await choose("codex","gpt-test");
   if(!resume){
     await expect(sound).toHaveAttribute("aria-pressed","true");await sound.click();
     await writeFile(join(home,"mute-test"),await page.evaluate(()=>globalThis.location.origin),{flag:"wx"});
   }
   await expect(sound).toHaveAttribute("aria-pressed","false");
   await slider.press("End");await dialState("Persistente");await clickCount(0,"persisted mute");
   await panelClose();await choose("claude","claude-opus-5-5");
   await legend("max").click();await ultra.click();await clickCount(0,"still muted");
   if(resume){
     await sound.click();await ultra.click();await ultra.click();await clickCount(1,"sound reenabled");
   }
   await panelClose();status.checks.push({savedMute:true,afterRestart:resume});
 }
 if(task==="logo"){
   const expected=[...((await readFile("web/art/freevibe.svg","utf8")).matchAll(/<path d="([^"]+)"/gu))].map(x=>x[1]).join(" ");
   const mark=trigger.locator('[data-owner="freevibe"] svg');
   const compare=async(icon)=>{
     await expect(icon).toBeVisible();
     const attrs=await icon.evaluate(n=>{
       const p=n.querySelector("path"),b=p.getBBox(),s=n.viewBox.baseVal;
       return {shape:p.getAttribute("d"),fill:globalThis.getComputedStyle(p).fill,stroke:globalThis.getComputedStyle(p).stroke,
         pad:Math.min(b.x-s.x,b.y-s.y,s.x+s.width-(b.x+b.width),s.y+s.height-(b.y+b.height)),width:n.getBoundingClientRect().width};
     });
     expect(attrs.shape).toBe(expected);expect(attrs.pad).toBeGreaterThan(0);
     expect(attrs.fill).not.toBe("none");expect(attrs.stroke).toBe("none");
     return {pad:attrs.pad,width:attrs.width,fill:attrs.fill};
   };
   const rows=[];
   for (const scheme of ["dark","light"]){
     await media(scheme);await loc("#proj-prompt").focus();await wait(300);
     for(const dpr of [1,2]){
       await size(dpr);await wait(220);
       expect(await page.evaluate(()=>globalThis.devicePixelRatio)).toBe(dpr);
       const metric=await compare(mark);
       rows.push({scheme,dpr,...metric});
       await shot("logo-"+scheme+"-"+dpr,await crop(trigger,303,75,10));
     }
     if (scheme==="dark"){
       await trigger.click();
       await compare(loc("#proj-agent-freevibe svg").first());await wait(390);
       await loc("#proj-agent-freevibe").press("Escape");
     }
   }
   status.checks.push({mark:"web/art/freevibe.svg",rows});
 }
 if (task!=="codex")expect(posts).toEqual([]);
 status.checks.push({localFixturePosts:posts.length});
}
