"use strict";
// A still image, requested by an explicit click. No project paths, preload bridge,
// script execution, forms, file access or external requests in this renderer.
const { BrowserWindow, session }=require("electron");
const { randomUUID }=require("node:crypto");
let busy=false;
let isolated;
function previewSession(){
  if(isolated)return isolated;
  const s=session.fromPartition("fv-preview-"+randomUUID(),{cache:false});
  s.setPermissionCheckHandler(()=>false);
  s.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  s.on("will-download",event=>event.preventDefault());
  s.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith("data:")}));
  isolated=s;
  return isolated;
}
exports.still=async function still(html) {
  if(busy||typeof html!=="string"||html.includes("\0")||Buffer.byteLength(html,"utf8")>155000||!html.trim())return null;
  busy=true;
  let win,timer;
  try {
    const policy="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
    const body='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta http-equiv="x-dns-prefetch-control" content="off"><meta name="referrer" content="no-referrer">'+html;
    const url="data:text/html;base64,"+Buffer.from(body).toString("base64");
    win=new BrowserWindow({width:960,height:690,useContentSize:true,show:false,skipTaskbar:true,focusable:false,
      backgroundColor:"#ffffff",webPreferences:{session:previewSession(),sandbox:true,webSecurity:true,javascript:false,nodeIntegration:false,
        contextIsolation:true,webviewTag:false,plugins:false,devTools:false,images:true,webgl:false,spellcheck:false,disableDialogs:true,
        navigateOnDragDrop:false,allowRunningInsecureContent:false,backgroundThrottling:false}});
    const wc=win.webContents;
    wc.setWindowOpenHandler(()=>({action:"deny"}));
    for(const ev of ["will-navigate","will-redirect","will-frame-navigate","will-attach-webview"])wc.on(ev,event=>event.preventDefault());
    const render=async()=>{
      await wc.loadURL(url);
      if(wc.getURL()!==url)return null;
      await new Promise(resolve=>setTimeout(resolve,130));
      const image=await wc.capturePage(undefined,{stayHidden:true});
      if(wc.getURL()!==url||image.isEmpty())return null;
      const png=image.resize({width:1160,quality:"best"}).toPNG();
      return png.length<4_000_000?"data:image/png;base64,"+png.toString("base64"):null;
    };
    return await Promise.race([render(),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),5000);})]);
  }catch{return null;}
  finally{
    clearTimeout(timer);
    if(win&&!win.isDestroyed())win.destroy();
    busy=false;
  }
};
