import { z } from "zod";
import { classifyInput } from "../../app/slash.js";
import type { TurnExtras } from "../../agent/loop.js";
import { MAX_BLOCKS,MAX_BLOCK_CHARS,MAX_IMAGES } from "../../direct/image-format.js";
import { MAX_BASE64,validImages } from "../../direct/input-images.js";
import { inputBodySchema,MAX_INPUT_CHARS } from "../schemas.js";
import { PlaneError,requireValid } from "../pipeline.js";
import type { LiveProject } from "../live-project.js";
import type { RouteContext } from "./types.js";

export const raster=z.strictObject({mime:z.enum(["image/png","image/jpeg","image/webp"]),data:z.string().min(1).max(MAX_BASE64)});
const form=z.strictObject({
  submission:inputBodySchema,
  images:z.array(raster).min(1).max(MAX_IMAGES).optional(),
  // Required for the built-in route: never send to an alias, team or fallback.
  imageModel:z.string().min(1).max(256).optional(),
  blocks:z.array(z.string().min(1).max(MAX_BLOCK_CHARS)).min(1).max(MAX_BLOCKS).optional(),
});
export type RichInput=z.output<typeof form>;
const invalid=(es:string,en:string)=>new PlaneError(409,"refused",{es,en});
export const unsupportedImages=()=>invalid(
  "Ese modelo no ha confirmado que admita imágenes. Elige otro compatible o quita las capturas. No se ha enviado nada.",
  "That model has not confirmed image support. Choose a compatible one or remove the images. Nothing was sent.",
);
export function readRichInput(body:unknown):RichInput {
  const request=requireValid(form,body);
  const {submission,images,blocks,imageModel}=request;
  if(!submission.sessionId||(!images&&!blocks)||(imageModel!==undefined&&(!images||submission.agent||submission.acp))||
    classifyInput(submission.text).kind!=="prompt")throw invalid(
      "Adjunta imágenes o texto a una petición normal, sin comandos.","Use images or pasted text with a regular message, not commands.");
  const length=blocks?.reduce((n,b)=>n+b.length,0)??0;
  if(length>MAX_BLOCK_CHARS||length+submission.text.length>MAX_INPUT_CHARS||blocks?.some(b=>!b.trim()||b.includes("\0")))throw invalid(
    "El texto adjunto está vacío o supera el límite. Revísalo antes de enviar.","The attachment is empty or too long. Review it before sending.");
  if(images&&!validImages(images))throw invalid(
    "Comprueba el formato, el tamaño y los duplicados. Admite PNG, JPEG y WebP sin animación.",
    "Check file format, size and duplicates. Use static PNG, JPEG or WebP.");
  if(images&&!submission.agent&&!submission.acp&&!imageModel)throw unsupportedImages();
  return request;
}
export function attachExtras(context:RouteContext,p:LiveProject,previous:TurnExtras|undefined,request?:RichInput):TurnExtras|undefined{
  if(!request)return previous;
  const {blocks,images,imageModel,submission}=request;
  const owner=context.session?.key;
  const current=()=>{
    if(!owner||!context.services.auth.hasLiveSession(owner)||context.services.hub.live(p.pid)!==p||p.session.sessionId()!==submission.sessionId)return false;
    if(!imageModel)return true;
    const status=p.session.service.snapshot();
    return status?.model===imageModel&&status.vision===true;
  };
  if(!current())throw unsupportedImages();
  return {
    ...previous,...(blocks?{blocks}:{}),...(imageModel&&images?{vision:{target:imageModel,images}}:{}),
    ready:async()=>current()&&(!previous||await previous.ready())&&current(),
    receipt:ok=>previous?.receipt(ok),
  };
}
