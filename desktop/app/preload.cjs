// Only the main window receives these fixed, native menu actions. No bridge to Node.
const { ipcRenderer } = require("electron");
if (process.isMainFrame && location.hostname === "127.0.0.1") {
  const supported=(process.platform==="darwin"&&process.arch==="arm64")||(process.platform==="win32"&&process.arch==="x64");
  addEventListener("DOMContentLoaded", () => {
    document.documentElement.dataset.desktop = "true";
    if(supported)document.documentElement.dataset.clientSetup=process.platform;
  });
  // This bridge grants a trusted human click the ability to fetch ONE of two
  // pinned releases. The page cannot supply a URL, destination, args or code.
  let pending;
  function report(target,step,value){
    if(target?.isConnected)target.dispatchEvent(new CustomEvent("fv-install",{detail:JSON.stringify({step,value})}));
  }
  ipcRenderer.on("client-progress",(_event,m)=>{
    if(pending&&m?.agent===pending.agent)report(pending.button,m.step,m.value);
  });
  if(supported)document.addEventListener("click",async event=>{
    const button=event.target?.closest?.("button[data-install-client]");
    if(!event.isTrusted||!button||button.disabled||!button.checkVisibility({opacityProperty:true,visibilityProperty:true})||
      !button.closest("#client-setup[open] .connect-actions, .da-guide")||!button.closest(".install-local"))return;
    if(event.detail>0&&!button.contains(document.elementFromPoint(event.clientX,event.clientY)))return;
    const agent=button.dataset.installClient;
    if(agent!=="codex"&&agent!=="claude")return;
    if(pending){
      if(pending.button===button)ipcRenderer.send("client-cancel",agent);
      else report(button,"busy");
      return;
    }
    pending={button,agent};
    const watch=new MutationObserver(()=>{
      if(!button.isConnected||!button.checkVisibility())ipcRenderer.send("client-cancel",agent);
    });
    watch.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden","open"]});
    report(button,"start");
    let result;
    try{result=await ipcRenderer.invoke("client-install",agent);}
    catch{result="network";}
    finally{watch.disconnect();pending=undefined;}
    report(button,result);
  },true);
  ipcRenderer.on("file-finished", (_event,summary) => {
    window.dispatchEvent(new CustomEvent("freevibe-file-finished",{detail:JSON.stringify(summary)}));
  });
  // Trusted clicks on a complete new-file diff or a confirmed current file only. Send visible text, never an address.
  document.addEventListener("click",async event=>{
    const node=event.target?.closest?.("#project-html-open");
    if(!event.isTrusted||!node||node.disabled||node.getAttribute("aria-busy")==="true"||!node.closest("#proj-panel:not([hidden])"))return;
    const panel=node.closest("#proj-panel"),area=panel.querySelector("#project-html-image");
    const rows=[...panel.querySelectorAll(".diff-row")];
    if(!area||!rows.length||rows.length>5000||!rows.every(r=>r.dataset.kind===(node.dataset.snapshot==="true"?"current":"add")))return;
    if(area.querySelector("img")){area.hidden=!area.hidden;node.setAttribute("aria-expanded",String(!area.hidden));return;}
    const source=rows.map(row=>row.querySelector(".diff-text")?.textContent??"").join("\n");
    const es=/^es(?:-|$)/i.test(document.documentElement.lang);
    node.focus({preventScroll:true});
    node.setAttribute("aria-busy","true");area.hidden=false;node.setAttribute("aria-expanded","true");
    area.textContent=es?"Preparando vista previa…":"Preparing preview…";
    const data=await ipcRenderer.invoke("project-html-still",source).catch(()=>null);
    if(!node.isConnected)return;
    node.removeAttribute("aria-busy");
    if(!data||typeof data!=="string"||!data.startsWith("data:image/png;base64,")){
      area.textContent=es?"No se pudo preparar la vista previa. Consulta el código.":"Could not render a preview. Review the code.";
      return;
    }
    const img=document.createElement("img");
    img.alt=es?"Primer pantallazo del HTML, sin ejecutar scripts":"First screen of the HTML with scripts disabled";
    img.src=data;
    area.replaceChildren(img);
  });
  // A conflict comparison uses the same isolated, script-free renderer, sequentially.
  document.addEventListener("click",async event=>{
    const button=event.target?.closest?.(".compare-designs");
    if(!event.isTrusted||!button||button.disabled||button.getAttribute("aria-busy")==="true"||
       !button.closest("#parallel-dialog[open] details.parallel-change[open]"))return;
    const block=button.closest(".parallel-compare");
    const rows=[...block.querySelectorAll(".parallel-version")];
    const status=block.querySelector(".compare-state");
    if(rows.length!==2||!status||!rows.every(r=>r.querySelector("pre")&&r.querySelector(".parallel-still")))return;
    const es=/^es(?:-|$)/i.test(document.documentElement.lang);
    const show=button.getAttribute("aria-expanded")!=="true";
    const sources=rows.map(r=>r.querySelector("pre").textContent);
    if(sources.some(s=>!s||s.length>147456||s.split("\n").length>5000))return;
    const active=()=>button.isConnected&&button.closest("#parallel-dialog[open] details.parallel-change[open]");
    button.focus({preventScroll:true});
    button.setAttribute("aria-busy","true");
    try{
      if(show)for(const [i,row] of rows.entries()){
        const area=row.querySelector(".parallel-still");
        if(area.querySelector("img"))continue;
        status.textContent=es?"Preparando los diseños…":"Preparing previews…";
        const data=await ipcRenderer.invoke("project-html-still",sources[i]).catch(()=>null);
        if(!active())return;
        if(!data||typeof data!=="string"||!data.startsWith("data:image/png;base64,")){
          status.textContent=es?"No se han podido ver ambos diseños. Puedes revisar el texto.":"Unable to preview both pages. Review their text instead.";
          return;
        }
        const img=document.createElement("img");
        img.alt=(es?"Diseño de ":"Preview of ")+row.querySelector("h3").textContent;
        img.src=data;
        area.replaceChildren(img);
      }
      status.textContent="";
      rows.forEach(row=>{row.querySelector(".parallel-still").hidden=!show;row.querySelector("pre").hidden=show;});
      button.setAttribute("aria-expanded",String(show));
      button.textContent=show?(es?"Ver los archivos":"Show files"):(es?"Ver los dos diseños":"Compare both designs");
    }finally{
      button.removeAttribute("aria-busy");
      if(!active())status.textContent="";
    }
  });
  const targets = new Set(["crear","cuentas","chat","guardian","equipo","uso","arena","comparar","proveedores","ajustes/general"]);
  ipcRenderer.on("go", (_event, target) => {
    if (document.querySelector("dialog[open]")) return;
    if (targets.has(target)) {
      const root = document.getElementById("app");
      if (root && root.hasAttribute("data-booting")) {
        const observer = new MutationObserver(() => {
          if (!root.hasAttribute("data-booting")) { observer.disconnect(); location.hash = "/" + target; }
        });
        observer.observe(root, {attributes:true,attributeFilter:["data-booting"]});
        setTimeout(() => observer.disconnect(),15000);
      } else location.hash = "/" + target;
    }
    if (target === "open") document.getElementById("open-folder")?.click();
    if (target === "connect") document.querySelector("[data-connect-launch]:not([hidden])")?.click();
  });
}
