import {el} from "../dom.js";
import {lang} from "../i18n.js";
import {deskButton} from "./chat-desk.js";
import {urlOf} from "./chat-media.js";
import type {Photo} from "./chat-material.js";

const tr=(a:string,b:string)=>lang()==="es"?a:b;
export function photoButton(photo:Photo,name:string,show:()=>void){
  const open=deskButton("",show,"attachment-image");
  open.setAttribute("aria-label",tr("Ampliar ","Expand ")+name);
  open.title=name+" · "+photo.width+" × "+photo.height;
  open.append(el("img",{src:urlOf(photo),alt:"",draggable:"false"}));
  return open;
}
export function photoView(photo:Photo,name:string){
  const pic=el("img",{src:urlOf(photo),alt:name,draggable:"false"});
  const frame=el("div",{className:"attachment-preview",tabindex:"0"},[pic]);
  const toggle=deskButton(tr("Tamaño real","Actual size"),()=>{
    const zoom=frame.toggleAttribute("data-zoom");
    toggle.textContent=zoom?tr("Ajustar","Fit"):tr("Tamaño real","Actual size");
    toggle.setAttribute("aria-pressed",String(zoom));
  });
  toggle.setAttribute("aria-pressed","false");
  return {frame,toggle,title:name+" · "+photo.width+" × "+photo.height};
}
