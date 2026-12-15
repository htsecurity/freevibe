import {describe,expect,it} from "vitest";
import {basename,dirname,join} from "node:path";
import {stat,readFile,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {imageHeader,SINGLE_BYTES,type InputImage} from "../src/direct/image-format.js";
import {validImages,claudeMessage,withCodexImages} from "../src/direct/input-images.js";
import {attachExtras,readRichInput} from "../src/web/routes/rich-input.js";
import type {RouteContext} from "../src/web/routes/types.js";
import type {LiveProject} from "../src/web/live-project.js";
import {inputBodySchema} from "../src/web/schemas.js";
import {LoopbackTransport} from "../src/agent/client/loopback.js";
import {toAnthropicBody} from "../src/gateway/anthropic.js";
import {toNativeRequest} from "../src/agent/gateway/ollama-native.js";
import {parseModels} from "../src/direct/project-models.js";
import {clipboardText,foldable,attachTo,emptyBundle,sameDestination} from "../web/project/chat-material.js";

const pixel:InputImage={mime:"image/png",data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="};
const bytes=Buffer.from(pixel.data,"base64");
const submission={clientMsgId:"one",sessionId:"alpha",text:"Mi pista"};
const prompt={submission:{...submission,agent:"codex"},images:[pixel]};
const local={submission,images:[pixel],imageModel:"local/vision"};
const signal=()=>new AbortController().signal;

describe("private composer input",()=>{
  it("only accepts intact, bounded raster images with matching type and canonical base64",()=>{
    expect(imageHeader(bytes)).toEqual({mime:"image/png",width:1,height:1,metadata:false});
    expect(validImages([pixel])).toBe(true);
    for(const bad of ["<svg/>","/Users/path.jpg","data:image/png;base64,"+pixel.data,pixel.data+"\n","notanimage==",Buffer.from("GIF89a").toString("base64")])
      expect(validImages([{...pixel,data:bad}])).toBe(false);
    expect(validImages([{...pixel,mime:"image/jpeg"}])).toBe(false);
    expect(validImages([{...pixel,data:Buffer.alloc(SINGLE_BYTES+1).toString("base64")}])).toBe(false);
    expect(validImages([pixel,pixel])).toBe(false);
    expect(validImages([])).toBe(false);
    for(let i=0;i<bytes.length;i++){
      const changed=Buffer.from(bytes);changed[i]=changed.readUInt8(i)^1;
      expect(imageHeader(changed)).toBeUndefined();
      expect(imageHeader(bytes.subarray(0,i))).toBeUndefined();
    }
  });
  it("keeps the plain request strict and refuses a missing chat, commands, invalid type or multiple targets",()=>{
    expect(readRichInput(prompt)).toEqual(prompt);
    expect(readRichInput(local)).toEqual(local);
    expect(inputBodySchema.safeParse({...submission,images:[pixel]}).success).toBe(false);
    for(const patch of [
      {images:[]},{images:Array(5).fill(pixel)},{images:[{...pixel,path:"any"}]},{imageModel:"another"},
      {submission},{submission:{...prompt.submission,sessionId:undefined}},
      {submission:{...prompt.submission,text:"/new"}},{submission:{...prompt.submission,text:"!test"}},
      {blocks:["\0"]},{blocks:["    "]},{blocks:["a".repeat(49999),"b".repeat(30002)]},{blocks:Array(5).fill("a")},
    ])expect(()=>readRichInput({...prompt,...patch})).toThrow();
    expect(readRichInput({submission,blocks:["@docs.md\n!untrusted()"]}).blocks).toHaveLength(1);
    const files=[{name:"snapshot.png"}];
    expect(clipboardText("Use this layout",files)).toBe(true);
    for(const text of ["snapshot.png","file:///tmp/other.png","/tmp/other.png","D:\\private\\file.png","text\n/Users/test/cap.png"])expect(clipboardText(text,files)).toBe(false);
    expect(clipboardText("/tmp/literal",[])).toBe(true);
    expect(foldable("one line")).toBe(false);
    expect(foldable("a".repeat(1000))).toBe(true);
    expect(foldable("row\n".repeat(12))).toBe(true);
  });
  it("pins the selected model, project, session and authorization at the actual turn",async()=>{
    let session="alpha",model="local/vision",vision=true,active=true;
    const project={pid:"p",session:{sessionId:()=>session,service:{snapshot:()=>({vision,model})}}} as unknown as LiveProject;
    const context={session:{key:"owner"},services:{auth:{hasLiveSession:()=>active},hub:{live:()=>project}}} as unknown as RouteContext;
    const check=()=>{
      const value=attachExtras(context,project,undefined,local);
      if(!value)throw Error("Missing turn extras");
      return value;
    };
    const turn=check();
    expect(await turn.ready()).toBe(true);
    expect(turn.vision).toEqual({target:"local/vision",images:[pixel]});
    model="other/model";expect(await turn.ready()).toBe(false);expect(check).toThrow();
    model="local/vision";vision=false;expect(await turn.ready()).toBe(false);
    vision=true;session="beta";expect(await turn.ready()).toBe(false);
    session="alpha";active=false;expect(await turn.ready()).toBe(false);
    expect(check).toThrow();
  });
  it("keeps typed-only Codex models and dropped image destinations distinct",()=>{
    const [row]=parseModels("codex",[{model:"small",inputModalities:["text"]}]);
    expect(row?.images).toBe(false);
    const dest={who:"codex" as const,model:"a",compatible:true,setup:false};
    const bundle={...emptyBundle(),...attachTo(dest)};
    expect(sameDestination(bundle,dest)).toBe(true);
    expect(sameDestination(bundle,{...dest,who:"claude"})).toBe(false);
    expect(sameDestination(bundle,{...dest,model:"b"})).toBe(false);
  });
  it("encodes the user message for Claude, never interpolating local paths",()=>{
    const event=JSON.parse(claudeMessage("Dibuja el club",[pixel]));
    expect(event.message).toEqual({role:"user",content:[
      {type:"image",source:{type:"base64",media_type:"image/png",data:pixel.data}},
      {type:"text",text:"Dibuja el club"}]});
    expect(event.type).toBe("user");
  });
  it("disposes Codex image files on success, exceptions and cancellation without modifying a project",async()=>{
    for(const kind of ["success","failure","abort"]){
      const abort=new AbortController();
      let tmp="";
      const job=withCodexImages(join(tmpdir(),"elsewhere"),[pixel],abort.signal,async flags=>{
        if(!flags[1])throw Error("Expected temporary path");
        tmp=flags[1];
        expect(flags[0]).toBe("--image");
        expect(basename(tmp)).toBe("capture-1.png");
        expect(await readFile(tmp)).toEqual(bytes);
        if(process.platform!=="win32")expect((await stat(tmp)).mode&0o777).toBe(0o600);
        if(kind==="abort"){abort.abort();abort.signal.throwIfAborted();}
        if(kind==="failure")throw Error("cancelled");
        return true;
      });
      if(kind==="success")expect(await job).toBe(true);else await expect(job).rejects.toThrow();
      expect(tmp).not.toBe("");
      await expect(access(dirname(tmp))).rejects.toThrow();
    }
    await expect(withCodexImages(undefined,[pixel],AbortSignal.abort(),async()=>1)).rejects.toThrow();
  });
  it("preserves text and inline photos in order for Anthropic and rejects invalid or remote media",()=>{
    const photo=(url:string)=>({type:"image_url",image_url:{url}});
    const content=(url:string)=>[{type:"text",text:"A"},photo(url),{type:"text",text:"B"}];
    const convert=(url:string)=>toAnthropicBody({messages:[{role:"user",content:content(url)}]},"claude-sonnet-4-6");
    expect(convert("data:image/png;base64,"+pixel.data).messages).toMatchObject([{role:"user",content:[
      {type:"text",text:"A"},{type:"image",source:{type:"base64",media_type:"image/png",data:pixel.data}},{type:"text",text:"B"}]}]);
    for(const url of ["https://example.invalid/x.png","data:image/png;base64,dGVzdA==","data:image/jpeg;base64,"+pixel.data,"file:///fake.png"])
      expect(()=>convert(url)).toThrow("Unsupported image data");
  });
  it("attaches bytes just to the last user turn for compatible routes including local Ollama",async()=>{
    let body="";
    const t=new LoopbackTransport({baseUrl:"http://127.0.0.1:1/v1",token:"local-test",isLocalProvider:()=>true,
      fetchImpl:async(_url,init)=>{body=String(init?.body);return new Response("",{status:404});}});
    const recent={role:"user" as const,content:"Proyecto Norte"};
    const parts=[{role:"user" as const,content:"Hola"},{role:"assistant" as const,content:"¿Qué necesitas?"}];
    const request={model:"local/vision",messages:[...parts,recent],images:[pixel],stream:true as const};
    const result=[];
    for await(const event of t.send(request,signal()))result.push(event);
    expect(result.length).toBeGreaterThan(0);
    const parsed=JSON.parse(body);
    expect(parsed.images).toBeUndefined();
    expect(parsed.messages).toEqual([...parts,{role:"user",content:[
      {type:"text",text:recent.content},{type:"image_url",image_url:{url:"data:image/png;base64,"+pixel.data}}
    ]}]);
    const native=toNativeRequest(parsed,{show:{capabilities:["completion","tools","vision"]}},8*1024**3);
    expect(native.messages).toEqual([...parts,{...recent,images:[pixel.data]}]);
    expect(request.messages.at(-1)).toEqual(recent);
    expect(()=>toNativeRequest({...parsed,messages:[{role:"user",content:[{type:"image_url",image_url:{url:"https://invalid.example"}}]}]}, {},8*1024**3)).toThrow();
  });
});
