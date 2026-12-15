"use strict";
const { app, BrowserWindow, Menu, dialog, shell, nativeTheme, session, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { join, delimiter, basename } = require("node:path");
const mac = process.platform === "darwin";
const win = process.platform === "win32";
app.setName("Freevibe");
if (win) app.setAppUserModelId("dev.freevibe.desktop");
let main, child, origin, es = true, quitting = false, closed = false, failed = false, prompting = false;
const t = (a,b) => es ? a : b;
const send = message => { if (child?.connected) child.send(message,()=>{}); };
function focus() {
  if (!main || main.isDestroyed()) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}
function menu() {
  const cmd = (name, shortcut, target) => ({label:name,accelerator:shortcut,click:()=>main?.webContents.send("go",target)});
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{role:"appMenu"}] : []),
    {label:t("Proyecto","Project"),submenu:[
      cmd(t("Abrir carpeta…","Open folder…"),"CmdOrCtrl+O","open"),
      cmd(t("Crear app sin IA","Create app offline"),"CmdOrCtrl+N","crear"),
      cmd(t("Chat rápido","Quick chat"),"CmdOrCtrl+Shift+N","chat"),
      {type:"separator"},cmd(t("Guardián","Guardian"),"CmdOrCtrl+Shift+G","guardian"),
      cmd(t("Equipo","Team"),"CmdOrCtrl+Shift+T","equipo"),
      cmd(t("Consumo","Usage"),"CmdOrCtrl+Shift+U","uso"),
      cmd(t("Arena","Arena"),"CmdOrCtrl+Shift+A","arena"),
      {type:"separator"},cmd(t("Mis cuentas","My accounts"),undefined,"cuentas"),
      cmd(t("Proveedores","Providers"),undefined,"proveedores"),
      cmd(t("Ajustes","Settings"),"CmdOrCtrl+,","ajustes/general"),
      {type:"separator"},{label:t("Volver a entrar en Freevibe","Reconnect to Freevibe"),click:()=>send({kind:"open"})},
      {role:mac?"close":"quit"}
    ]},
    {role:"editMenu"},
    {label:t("Ver","View"),submenu:[{role:"resetZoom"},{role:"zoomIn"},{role:"zoomOut"},{type:"separator"},{role:"togglefullscreen"}]},
    {role:"windowMenu"}
  ]));
}
function safeWindow(url) {
  try {
    const u = new URL(url);
    return origin && u.origin === origin && u.protocol === "http:" && !u.username && !u.password && (u.pathname === "/" || u.pathname === "/index.html");
  } catch { return false; }
}
async function external(raw) {
  if (prompting || !main || main.isDestroyed() || !safeWindow(main.webContents.getURL())) return;
  let url;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== "https:" || url.username || url.password || url.href.length > 3000) return;
  prompting = true;
  try {
    const ok = await dialog.showMessageBox(main,{
      type:"question",message:t("¿Abrir en el navegador?","Open in your browser?"),detail:url.href,
      buttons:[t("Cancelar","Cancel"),t("Abrir enlace","Open link")],cancelId:0,defaultId:0,noLink:true
    });
    if (ok.response===1) await shell.openExternal(url.href);
  } catch { /* Leave the link closed if the OS does not confirm the action. */ } finally { prompting=false; }
}
function problem() {
  if (failed || quitting) return;
  failed = true;
  if (!app.commandLine.hasSwitch("start-hidden")) dialog.showErrorBox("Freevibe",t("No se pudo mantener la conexión local. Cierra y vuelve a abrir Freevibe. Si se repite, comprueba los permisos y el espacio disponible en tu carpeta de usuario.","Freevibe lost the local connection. Reopen Freevibe. If it persists, check permissions and free space in your home folder."));
  app.quit();
}
async function onMessage(m) {
  if (quitting || !main || main.isDestroyed()) return;
  if (m?.kind==="quit") { app.quit(); return; }
  if (m?.kind==="failed") { problem(); return; }
  if (m?.kind==="open") {
    const u = new URL(m.url);
    if (u.protocol!=="http:" || u.hostname!=="127.0.0.1" || !u.port || !u.hash.startsWith("#k=")) return problem();
    origin ??= u.origin;
    if (!safeWindow(m.url)) return problem();
    await main.loadURL(m.url);
    if (app.commandLine.hasSwitch("usage")) main.webContents.send("go","uso");
    if (!app.commandLine.hasSwitch("start-hidden")) focus();
  } else if (m?.kind==="server-confirm") {
    const english=m.lang==="en";
    let allow=false;
    if (safeWindow(main.webContents.getURL()) && typeof m.file==="string" && Array.isArray(m.args)) {
      const result=await dialog.showMessageBox(main,{
        type:"warning",title:"Freevibe · MCP",
        message: english?"Run this MCP server on your computer?":"¿Ejecutar este servidor MCP en tu equipo?",
        detail:(english?"This program can access files and the network with your permissions. Only run software you trust.":"Este programa puede acceder a archivos y a la red con tus permisos. Ejecútalo solo si confías en su origen.")+"\n\n"+m.file+"\n"+JSON.stringify(m.args),
        buttons:english?["Cancel","Run once"]:["Cancelar","Ejecutar una vez"],cancelId:0,defaultId:0,noLink:true
      });
      allow=result.response===1;
    }
    send({kind:"server-confirm",id:m.id,allow});
  } else if (m?.kind==="folder") {
    let path;
    if (safeWindow(main.webContents.getURL())) {
      const picked = await dialog.showOpenDialog(main,{title:m.lang==="en"?"Choose a project folder":"Elige una carpeta de proyecto",properties:["openDirectory","createDirectory","dontAddToRecent"]});
      if (!picked.canceled) path = picked.filePaths[0];
    }
    send({kind:"folder",id:m.id,path});
  }
}
function openApp() {
  const release = app.getVersion().replace(/^(\d+\.\d+)\.0$/u,"$1");
  if (mac) app.setAboutPanelOptions({applicationName:"FreeVibe",applicationVersion:release,version:app.getVersion()});
  es = /^es/i.test(app.getLocale()) || app.getLocaleCountryCode()==="ES" || process.env.FREEVIBE_LANG==="es";
  if (process.env.FREEVIBE_LANG==="en") es=false;
  const s = session.defaultSession;
  s.setPermissionCheckHandler((_wc,permission,host) => permission==="notifications" && host===origin);
  s.setPermissionRequestHandler(async (wc,permission,cb) => {
    if (permission!=="notifications" || !wc || wc!==main?.webContents || !safeWindow(wc.getURL())) return cb(false);
    try {
      const answer=await dialog.showMessageBox(main,{message:t("¿Quieres avisos de Guardián?","Allow Guardian notifications?"),buttons:[t("Ahora no","Not now"),t("Permitir","Allow")],defaultId:0,cancelId:0});
      cb(answer.response===1);
    } catch { cb(false); }
  });
  s.on("will-download",(event,item,source) => {
    if (source !== main?.webContents || !safeWindow(source.getURL()) || !item.getURL().startsWith("blob:"+origin+"/")) return event.preventDefault();
    const name=basename(item.getFilename());
    if (!/\.(?:json|txt|md|html|png|svg|patch|diff|csv|zip)$/i.test(name)) return event.preventDefault();
    item.setSaveDialogOptions({defaultPath:join(app.getPath("downloads"),name),properties:["showOverwriteConfirmation","createDirectory"]});
    item.once("done", (_e,state)=>{
      if (source.isDestroyed() || !safeWindow(source.getURL())) return;
      source.send("file-finished",{name,saved:state==="completed"?basename(item.getSavePath()):"",state});
    });
  });
  main = new BrowserWindow({
    title:"FreeVibe "+release,show:false,width:1380,height:910,minWidth:740,minHeight:560,
    backgroundColor:nativeTheme.shouldUseDarkColors?"#0e0e10":"#f8f8f7",
    autoHideMenuBar:!mac,webPreferences:{
      nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false,allowRunningInsecureContent:false,
      navigateOnDragDrop:false,spellcheck:false,preload:join(__dirname,"preload.cjs")
    }
  });
  menu();
  const wc = main.webContents;
  require("./client-install.cjs").attach(ipcMain,main,safeWindow);
  ipcMain.handle("project-html-still",async (event,html)=>{
    if(!main||main.isDestroyed()||event.sender!==wc||event.senderFrame!==wc.mainFrame||!safeWindow(wc.getURL()))return null;
    return require("./preview.cjs").still(html);
  });
  wc.setWindowOpenHandler(({url})=>{void external(url);return {action:"deny"};});
  wc.on("will-navigate",(event,url)=>{if(!safeWindow(url)){event.preventDefault();void external(url);}});
  wc.on("will-redirect",(event,url,_inPlace,isMain)=>{if(isMain&&!safeWindow(url)) event.preventDefault();});
  wc.on("will-attach-webview",event=>event.preventDefault());
  wc.on("render-process-gone",()=>{ if(!quitting) problem(); });
  wc.on("context-menu",(_event,target)=>{
    const items=target.isEditable?[{role:"cut"},{role:"copy"},{role:"paste"},{role:"selectAll"}]:target.selectionText?[{role:"copy"}]:[];
    if (items.length) Menu.buildFromTemplate(items).popup({ window:main });
  });
  main.on("closed",()=>{main=null;app.quit();});
  const engine=join(process.resourcesPath,"engine");
  const runtime=join(engine,"runtime");
  const env={...process.env,FREEVIBE_UI_LANGUAGE:es?"es":"en"};
  // Desktop data remains outside the application bundle and does not import provider keys from the CLI.
  if (!env.FREEVIBE_HOME) {
    env.FREEVIBE_HOME = join(app.getPath("userData"),"Workspace");
    env.FREEVIBE_DESKTOP_PROFILE = "1";
  }
  for (const key of Object.keys(env)) if (/^(?:NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_V8_COVERAGE|ELECTRON_.*|DYLD_.*|LD_PRELOAD)$/i.test(key)) Reflect.deleteProperty(env,key);
  const pathKey=Object.keys(env).find(k=>k.toUpperCase()==="PATH")??"PATH";
  env[pathKey]=[runtime,env[pathKey],...(win?[]:["/opt/homebrew/bin","/usr/local/bin","/usr/bin","/bin"])].filter(Boolean).join(delimiter);
  child=spawn(join(runtime,win?"node.exe":"node"),[join(engine,"engine.mjs")],{cwd:engine,env,stdio:["ignore","ignore","ignore","ipc"],windowsHide:true});
  child.on("message",m=>{void onMessage(m).catch(problem);});
  child.once("error",problem);
  child.once("exit",()=>{closed=true;if(quitting)app.quit();else problem();});
  const startup=setTimeout(()=>{if(!origin)problem();},35000);
  startup.unref();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance",focus);
  if (!app.commandLine.hasSwitch("start-hidden")) app.on("activate",focus);
  else if(process.platform==="darwin") app.setActivationPolicy("accessory");
  app.on("before-quit",event=>{
    if (closed || !child || !child.pid) {quitting=true;return;}
    event.preventDefault();
    if(quitting)return;
    quitting=true;
    main?.hide();
    send({kind:"stop"});
    setTimeout(()=>{if(!closed)child?.kill("SIGKILL");},15500).unref();
  });
  app.whenReady().then(openApp).catch(problem);
}
