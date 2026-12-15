// Launch the installed binary with a disposable home. No testing switches inside the application.
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {randomBytes} from "node:crypto";
import { readFile, mkdir, writeFile, mkdtemp } from "node:fs/promises";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join,resolve } from "node:path";
import { chromium,expect } from "@playwright/test";
import { workspace } from "./prepare.mjs";
const build=JSON.parse(await readFile(join(workspace,"packages",process.env.FV_TARGET||"darwin-arm64.json"),"utf8"));
const home=process.env.QA_HOME||await mkdtemp(join(workspace,"qa/Perfil de prueba "));
const app=process.env.QA_APP||build.app;
const bin=join(app,"Contents/MacOS/Freevibe");
const normalProfile=process.env.QA_LOCAL_PROFILE==="1";
const otherProfile=process.env.QA_ISOLATED_VERSION==="1";
if(otherProfile&&!normalProfile)throw Error("Profile fixture required");
let shield,fixture,contacted=false;
if(normalProfile && (resolve(home)!==home||!home.startsWith(join(workspace,"qa/Perfil de prueba "))||!/^Perfil de prueba [A-Za-z0-9]{6}$/u.test(home.split("/").at(-1))||process.env.QA_SCRIPT==="desktop/prueba-cuenta.mjs"))throw Error("Disposable QA profile required");
const profile=normalProfile?join(home,"Library/Application Support/Freevibe",otherProfile?"Escritorio 0.7":"Escritorio 0.6.2"):join(home,"Perfil");
const captures=join(home,"Capturas");await mkdir(captures,{recursive:true});
console.log("Testing",app,"as",home);
const env={HOME:home,USERPROFILE:home,CFFIXED_USER_HOME:home,FREEVIBE_HOME:join(home,".freevibe"),FREEVIBE_NO_UPDATE_CHECK:"1",LANG:"es_ES.UTF-8",FREEVIBE_LANG:"es",PATH:"/usr/bin:/bin:/usr/sbin:/sbin",TMPDIR:join(home,"tmp"),USER:"freevibe-qa"};
if(process.env.QA_LANGUAGE==="en"){env.FREEVIBE_LANG="en";env.LANG="en_US.UTF-8";}
const live=process.env.QA_SCRIPT==="desktop/prueba-cuenta.mjs";
if(live){
 if(!["claude","codex","agy","grok","local","gratis"].includes(process.env.FV_LAB_CLIENT)||!["catalog","one-turn"].includes(process.env.FV_INCLUDED_ONLY)||process.env.QA_HOME||process.env.QA_APP)throw Error("Prueba reservada a un cliente y perfil nuevos");
 // The account stays inside its official CLI. The app runs in a new disposable profile with no API environment.
 if(!process.env.HOME||!process.env.FVROOT||!process.env.FVROOT.startsWith(process.env.HOME+"/"))throw Error("Missing local laboratory");
 env.HOME=env.USERPROFILE=env.CFFIXED_USER_HOME=process.env.HOME;
}
if(!live&&!process.env.FV_SMOKE&&!process.env.QA_HOME&&["medidores","visionlocal07","teclado07","adjuntos","multimodal07","borradores07","rapido07","atajos07","perfiles07","directas07","instalar","catalogo-opencode","conexion-inicial","primer-uso","reservas","guardar","disco","consumo","retomar","paralelo","barra-lateral","tutorial","clientes","intercalar","importar","prueba-conexiones","grokenvivo","respuesta071","chat-vista071","actividad","sesion","todo-en-verde","movimiento","particulas","modos","arena-real","relevo","vistazo","galeria"].some(n=>process.env.QA_SCRIPT==="desktop/"+n+".mjs")){
 // The compact brand test needs the bundled Kilo catalog for the model label.
 const logo=process.env.QA_SCRIPT==="desktop/modos.mjs" && process.env.QA_MODE_TEST==="logo";
 const disabledProviders=JSON.parse(await readFile("catalog/providers.json","utf8")).map(p=>p.id).filter(id=>!logo||id!=="kilo");
 const settingsDir=normalProfile?join(profile,"Workspace"):env.FREEVIBE_HOME;
 await mkdir(settingsDir,{recursive:true});
 // Reserve a fresh port inside this test instead of relying on the user's gateway.
 let port;
 if(normalProfile){
  shield=createServer(socket=>{contacted=true;socket.destroy();});
  shield.listen(0,"127.0.0.1");await once(shield,"listening");
  port=shield.address().port;
  if(process.env.QA_OCCUPIED!=="1"){await new Promise(r=>shield.close(r));shield=undefined;}
  else shield.unref();
 }
 if(process.env.QA_SCRIPT==="desktop/visionlocal07.mjs"&&!normalProfile)fixture=await (await import("./visionlocal07.mjs")).startFixture(home);
 await writeFile(join(settingsDir,"config.json"),JSON.stringify({token:"fv-local-"+randomBytes(24).toString("base64url"),disabledProviders,port,...(fixture?{customProviders:fixture.providers}:{})}),{mode:0o600,flag:"wx"});
}
await mkdir(env.TMPDIR,{recursive:true});
if(normalProfile)env.FREEVIBE_HOME="";
const light=process.env.QA_LIGHT==="1"?[process.env.QA_RETINA==="1"?"--force-device-scale-factor=2":"--force-device-scale-factor=1","--renderer-process-limit=1","--disable-extensions","--js-flags=--max-old-space-size=96","--disable-sync","--no-first-run"]:[];
const child=spawn(bin,["--user-data-dir="+profile,...light,"--mute-audio","--remote-debugging-port=0","--start-hidden","--disable-background-networking","--disable-component-update","--disable-gpu"],{env,cwd:home,stdio:["ignore","ignore","pipe"]});
const done=once(child,"exit");let stderr="";
child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-8000);});
const status={outside:[],errors:[],images:[],checks:[]};
let page,browser;
try{
 for(let i=0;i<270&&child.exitCode===null&&child.signalCode===null;i++){
  const m=stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)/);
  if(m){
    const address=new URL(m[1]);
    const targets=await (await fetch("http://127.0.0.1:"+address.port+"/json/list")).json();
    if(i%20===0) console.log(targets.map(t=>t.type));
    if(targets.some(t=>t.type==="page"&&t.url.startsWith("http://127.0.0.1:"))){
      browser=await chromium.connectOverCDP(m[1],{timeout:10000});break;
    }
  }
  await delay(80);
 }
 if(!browser)throw Error("No running browser");
 console.log("contexts and tabs",browser.contexts().map(c=>c.pages().length));
 const context=browser.contexts().find(c=>c.pages().length)||browser.contexts()[0];
 page=context.pages()[0]||await context.waitForEvent("page",{timeout:13000});
 page.setDefaultTimeout(11000);
 page.on("pageerror",e=>status.errors.push(e.name));
 page.on("request",r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=="127.0.0.1")status.outside.push(new URL(r.url()).hostname);});
 await page.waitForURL(/http:\/\/127\.0\.0\.1:\d+\/.*/u,{timeout:16000});
 await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.desktop)).toBe("true");
 await expect.poll(()=>page.evaluate(()=>location.hash.startsWith("#k="))).toBe(false);
 await expect(page.locator('[data-route="crear"]').first()).toBeAttached();
 await page.waitForFunction(()=>document.readyState==="complete");
 await page.evaluate(()=>document.fonts.ready);
 if(process.env.QA_EXPECT_VERSION){
  const displayed=process.env.QA_EXPECT_VERSION.replace(/^(\d+\.\d+)\.0$/u,"$1");
  await expect(page.locator("#version")).toHaveText("v"+displayed,{timeout:10000});
  if(displayed!==process.env.QA_EXPECT_VERSION){
    await expect(page.locator("#version")).toHaveAttribute("title",process.env.QA_EXPECT_VERSION);
    await expect(page.locator("#about-version")).toHaveText("FreeVibe "+displayed);
    await expect(page.locator("#about-version")).toHaveAttribute("title",process.env.QA_EXPECT_VERSION);
    await expect.poll(async()=>(await page.title()).endsWith("FreeVibe "+displayed)).toBe(true);
    status.checks.push({shortVersion:displayed,about:true,title:true});
  }
  status.version=process.env.QA_EXPECT_VERSION;
 }
 const capture=async (name)=>{
  await page.waitForTimeout(330);await page.screenshot({path:join(captures,name+".png"),animations:"disabled"});status.images.push(name);
 };
 status.checks.push(await page.evaluate(()=>({native:document.documentElement.dataset.desktop,lang:document.documentElement.lang,isolated:typeof globalThis.require==="undefined"&&typeof globalThis.process==="undefined",hash:location.hash.split("/")[1]?.slice(0,10)})));
 if(normalProfile){
   const display=new URL(page.url());
   const prefs=JSON.parse(await readFile(join(profile,"Workspace/config.json"),"utf8"));
   const fallback=Number(display.port)!==prefs.port;
   if(shield||otherProfile)expect(fallback).toBe(true);
   else expect(fallback).toBe(false);
   status.checks.push({nativeProfile:true,otherProfile,fallback,portInitiallyBusy:!!shield});
 }
 if(!live)await capture("inicio");
 if(!live)console.log("Visible text:",(await page.locator("body").innerText()).slice(0,740));
 if(process.env.QA_SCRIPT)await (await import(resolve(process.env.QA_SCRIPT))).default({page,context,home,captures,status,capture,browser,fixture,app});
 expect(status.errors).toEqual([]);expect(status.outside).toEqual([]);expect(contacted).toBe(false);
 console.log(JSON.stringify(status));
} catch(e) {
 if(page&&!live) await page.screenshot({path:join(captures,"fallo.png")}).catch(()=>{});
 if(live)console.error("Prueba interrumpida",status.phase||"inicio",e?.name, String(e.stack||"").split("\n").map(line=>line.match(/prueba-cuenta\.mjs:\d+:\d+/)?.[0]).filter(Boolean));else console.error(String(e).split("\n").slice(0,7).join("\n").replace(/#k=\S+/g,"[omitted]"));process.exitCode=1;
} finally {
 shield?.close();
 fixture?.close();
 if(page)await page.close().catch(()=>{});
 if(browser) await browser.close().catch(()=>{});
 if(!page)child.kill("SIGTERM");
 const exit=await Promise.race([done,delay(8000,null,{ref:false})]);
 if(!exit){child.kill("SIGKILL");process.exitCode=1;}
 if(process.exitCode&&!live) console.log(stderr.replace(/(ws|http)s?:\/\/[^\s]+/g,"[local]").slice(-800));
 await writeFile(join(home,"resultado.json"),JSON.stringify({...status,exit},null,2));
 console.log("Exit",exit);
}
