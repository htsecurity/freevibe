import type {InputImage} from "./image-format.js";
import type {MeterOwner} from "./meter-text.js";
import type {ProjectModel} from "./model.js";
export interface Photo extends InputImage {width:number;height:number;size:number;digest:string}

export type ComposerLog=Pick<ProjectModel,"items"|"work">;
export interface Bundle {images:Photo[];blocks:string[];to?:MeterOwner;model?:string}
export const emptyBundle=():Bundle=>({images:[],blocks:[]});
export const notEmpty=(b:Bundle)=>b.images.length>0||b.blocks.length>0;
export interface Pending {body:string;bundle:Bundle;sender:MeterOwner}
export interface Tray {
  live:Bundle;
  notes:Pending[];
  reading:number;
  locked?:boolean;
  retrieving?:boolean;
  sent?:Pending&{id:string;prior?:number};
  error?:string;
}
export interface Destination {who:MeterOwner;model?:string;compatible:boolean;setup:boolean}
export function attachTo(target:Destination):Pick<Bundle,"to"|"model">{
  return target.setup?{}:{to:target.who,...(target.model?{model:target.model}:{})};
}
export function sameDestination(bundle:Bundle,target:Destination):boolean{
  return !bundle.to||bundle.to===target.who&&bundle.model===target.model;
}

export const foldable=(text:string)=>text.length>=1000||text.split(/\r?\n/u,13).length>=12;
export const linesOf=(text:string)=>text.split(/\r?\n/u).length;

// Finder and other native sources can expose both pixels and an absolute path.
export function clipboardText(text:string,files:readonly {name:string}[]):boolean{
  const value=text.trim();
  if(!value||!files.length)return !!value;
  const names=new Set(files.map(f=>f.name));
  return value.split(/\r?\n/u).every(line=>{
    const item=line.trim();
    return !names.has(item)&&!/^(?:data:image\/|file:\/\/|\/(?![/*])|[a-z]:[\\/]|\\\\)/iu.test(item);
  });
}
