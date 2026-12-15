// Run only with desktop/qa.mjs on an isolated Mac profile. No system
// clipboard reads, writes or real OS keystrokes, including on failure.
import {expect} from "@playwright/test";
import {createRequire} from "node:module";
import {join} from "node:path";
import {cache} from "./prepare.mjs";
import {setupEditor,illustrations,isolated,sha} from "./editor07-fixture.mjs";

export default async function test(qa){
 const {home,app,page,status,capture}=qa;
 if(!isolated(home))throw Error("Fresh isolated profile required");
 const asar=createRequire(join(cache,"package.json"))("@electron/asar");
 const file=join(app,"Contents/Resources/app.asar");
 const bundle=asar.extractFile(file,"main.cjs").toString();
 expect(bundle).toMatch(/\{role:"editMenu"\}/u);
 expect(bundle).toMatch(/target\.isEditable\?\[.*\{role:"paste"\}/u);
 expect(bundle).not.toMatch(/before-input-event|globalShortcut|(?:CmdOrCtrl|Command|Cmd|Control|Ctrl|Meta)(?:\+Shift)?\+V\b/iu);
 expect(asar.extractFile(file,"preload.cjs").toString()).not.toMatch(/clipboard|before-input-event/iu);
 asar.uncache(file);
 const {loc,choose,post,editor,find,done}=await setupEditor(qa,"Mis diseños");
 await choose("claude");
 const [png,jpeg,webp]=await illustrations(page);
 const simulate=async(key,text="",file=null)=>{
   await editor.focus();
   // An untrusted KeyboardEvent cannot invoke any OS clipboard command.
   // Apply the menu's synthetic payload only after all app shortcut handlers
   // had a chance to intercept it, and emulate plain insertion if unhandled.
   const observed=await editor.evaluate((field,{key,text,file})=>{
     const d=globalThis.document,win=globalThis.window;
     const keys={key:"v",code:"KeyV",keyCode:86,which:86,bubbles:true,cancelable:true,metaKey:key.includes("Cmd"),ctrlKey:key.includes("Ctrl"),shiftKey:key.includes("Shift")};
     const events=[];
     const observe=e=>events.push([e.type,e.target===field,e.defaultPrevented]);
     win.addEventListener("keydown",observe);win.addEventListener("paste",observe);
     const proceed=key==="menu"||field.dispatchEvent(new globalThis.KeyboardEvent("keydown",keys));
     if(!proceed||d.activeElement!==field)throw Error("Shortcut intercepted");
     const data=new globalThis.DataTransfer();
     if(text)data.setData("text/plain",text);
     if(file)data.items.add(new globalThis.File([Uint8Array.from(globalThis.atob(file.data64),c=>c.charCodeAt(0))],file.name,{type:file.mimeType}));
     const native=field.dispatchEvent(new globalThis.ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
     if(key!=="menu")field.dispatchEvent(new globalThis.KeyboardEvent("keyup",keys));
     win.removeEventListener("keydown",observe);win.removeEventListener("paste",observe);
     return {events,native};
   },{key,text,file});
   if(key!=="menu")expect(observed.events[0]).toEqual(["keydown",true,false]);
   expect(observed.events.at(-1)).toEqual(["paste",true,!!file]);
   if(observed.native&&text)await page.keyboard.insertText(text);
   expect(post).toEqual([]);
 };
 await editor.fill("Para mi club, .");
 await editor.evaluate(f=>f.setSelectionRange(f.value.length-1,f.value.length-1));
 await simulate("Cmd","crea un calendario");
 await expect(editor).toHaveValue("Para mi club, crea un calendario.");
 await editor.press("End");await editor.evaluate(f=>f.setSelectionRange(f.value.length,f.value.length));
 await simulate("menu"," Usa estas referencias.");
 await expect(editor).toHaveValue("Para mi club, crea un calendario. Usa estas referencias.");
 const tray=loc("#attachment-tray .attachment-image");
 await simulate("Cmd","",png);await expect(tray).toHaveCount(1);
 await simulate("Ctrl","",jpeg);await expect(tray).toHaveCount(2);
 await simulate("menu","",webp);await expect(tray).toHaveCount(3);
 await simulate("Cmd","",png);await expect(tray).toHaveCount(3);
 await expect(loc("#attachment-status")).toContainText("ya está adjunta");
 const urls=await tray.locator("img").evaluateAll(nodes=>nodes.map(el=>el.getAttribute("src")));
 const expected=urls.map(url=>sha(Buffer.from(url.split(",")[1],"base64")));
 await capture("44-Pegado-teclado");
 const prompt=await editor.inputValue();
 await editor.press("Enter");await done();
 const received=await find("claude");
 expect(received.images.map(item=>item.hash)).toEqual(expected);
 expect(received.input).toContain(prompt);
 expect(post).toEqual(["input-rich"]);
 const code=Array.from({length:14},(_,index)=>"línea "+index).join("\n");
 await simulateAfterSend();
 async function simulateAfterSend(){
   post.splice(0);
   await simulate("CmdShift",code);
   await expect(editor).toHaveValue(code);
   await expect(loc("#attachment-tray .attachment-block")).toHaveCount(0);
 }
 status.checks.push({fromPackagedAsar:true,editMenu:true,contextMenuPaste:true,simulatedKeys:["Cmd+V","Ctrl+V","Cmd+Shift+V","paste"],plainInserted:true,distinct:3,bytes:true,systemClipboard:false,realPhysicalKey:false});
}
