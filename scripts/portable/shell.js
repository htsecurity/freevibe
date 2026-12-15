/* global document, window, location */
// Entry for the offline bundle. Imports resolve to the exact compiled web components.
import { showCreator } from "./create/creator.js";
import { guardLab } from "./project/guard-lab.js";
import { mountPanel } from "./direct/panel.js";

const get=id=>document.getElementById("fv-"+id);
const tabs=[...document.querySelectorAll(".fv-tabs [data-screen]")];
const texts=[...document.querySelectorAll("[data-en]")].map(e=>[e,e.textContent]);
const doc=document.documentElement;
const dialog=get("dialog");
const initialLanguage=doc.lang==="en"?"en":"es";
let active,language,usage;
function localize(){
  const en=language==="en";
  for(const [e,es] of texts)e.textContent=en?e.dataset.en:es;
  const toDark=doc.dataset.theme==="light";
  const look=en?(toDark?"Dark theme":"Light theme"):(toDark?"Tema oscuro":"Tema claro");
  get("look").title=look;
  get("look").setAttribute("aria-label",look);
  get("info").setAttribute("aria-label",en?"Offline tools and help":"Local, herramientas y ayuda");
  document.querySelector(".fv-tabs").setAttribute("aria-label",en?"Tools":"Herramientas");
  document.querySelector(".skip").textContent=en?"Skip to content":"Saltar al contenido";
  const lang=get("lang");
  lang.lang=en?"es":"en";
  lang.textContent=en?"ES":"EN";
  lang.setAttribute("aria-label",en?"ES · Español":"EN · English");
}
function guard(lang){
  const host=get("guardian");
  host.replaceChildren(guardLab(lang,undefined,host));
}
function draw(){
  const parts=/^#(es|en)\/(crear|guardian|uso)$/u.exec(location.hash);
  const lang=parts?.[1]??initialLanguage;
  const target=parts?.[2]??"crear";
  const switching=active!==target;
  const before=active;
  active=target;
  language=lang;
  doc.lang=lang;
  localize();
  get("logo").href="#"+lang+"/crear";
  for(const a of tabs){
    const id=a.dataset.screen;
    const host=get(id);
    host.hidden=id!==target;
    a.href="#"+lang+"/"+id;
    host.setAttribute("aria-label",a.textContent);
    if(host.hidden) {
      a.removeAttribute("aria-current");
      continue;
    }
    a.setAttribute("aria-current","page");
    document.title=a.textContent+" · freevibe";
    if(id==="uso"){
      if(usage)usage.draw();
      else usage=mountPanel(host,false,()=>{},true);
    }else if(host.dataset.seen!==lang){
      if(id==="guardian")guard(lang);
      else showCreator(host,lang);
      host.dataset.seen=lang;
    }
  }
  if(switching && before) {
    window.scrollTo(0,0);
    const heading=get(target).querySelector("h1");
    if(heading){
      heading.tabIndex=-1;
      heading.focus({preventScroll:true});
    }
  }
}
document.querySelector(".skip").addEventListener("click",event=>{
  event.preventDefault();
  get("main").focus();
});
get("lang").onclick=()=>{location.hash=(language==="es"?"en":"es")+"/"+active;};
get("look").onclick=()=>{
  doc.dataset.theme=doc.dataset.theme==="dark"?"light":"dark";
  localize();
};
get("info").onclick=()=>{dialog.showModal();get("title").focus();};
get("ok").onclick=()=>dialog.close();
window.addEventListener("hashchange",draw);
draw();
