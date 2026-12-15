// Disposable projects and local protocol substitutes only. Clipboard events never touch macOS.
import {expect} from "@playwright/test";
import {writeFile,readFile,access} from "node:fs/promises";
import {join,dirname,basename} from "node:path";
import {createHash} from "node:crypto";
import {workspace as testBase} from "./prepare.mjs";
import {testClient,workspace} from "./sesion.mjs";
import {testCodex} from "./codex-prueba.mjs";

export const exists=file=>access(file).then(()=>true,()=>false);
export const sha=data=>createHash("sha256").update(data).digest("hex");
export const isolated=home=>dirname(home)===join(testBase,"qa")&&/^Perfil de prueba [A-Za-z0-9]{6}$/u.test(basename(home))&&!process.env.QA_HOME;
export const readFixture=async(home,who)=>JSON.parse(await readFile(join(home,who+".json"),"utf8"));
const codex=String.raw`
const paths=args.flatMap((v,k)=>v==="--image"?[args[k+1]]:[]);
const images=paths.map(file=>({hash:require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex"),mode:fs.statSync(file).mode&511,directoryMode:fs.statSync(path.dirname(file)).mode&511,file}));
fs.writeFileSync(path.join(home,"codex.json"),JSON.stringify({input,images,cwd:process.cwd()}),{mode:0o600});
if(fs.existsSync(path.join(home,"fail-turn")))process.exit(1);
emit({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({answer:"He recibido la referencia del calendario."})}});
emit({type:"turn.completed",usage:{input_tokens:3400,output_tokens:100}});
`;
const claude=String.raw`
 const info={input,images,cwd:process.cwd()};
 fs.appendFileSync(path.join(home,"requests.jsonl"),JSON.stringify(info)+"\n",{mode:0o600});
 fs.writeFileSync(path.join(home,"claude.json"),JSON.stringify(info),{mode:0o600});
 emit({type:"status",context_window:{context_window_size:100000,used_percentage:12},rate_limits:{seven_day:{used_percentage:37}}});
 if(fs.existsSync(path.join(home,"hold-response"))){
   emit({type:"system",subtype:"task_started",task_id:"bookings",task_type:"local_agent",description:"Revisar el diseño de las reservas"});
   const until=Date.now()+26000;
   while(fs.existsSync(path.join(home,"hold-response"))&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,65);
 }
 emit({type:"result",subtype:"success",result:JSON.stringify({answer:"La vista del viernes muestra las pistas disponibles. Puedes reservar la pista Norte a las siete."})});
`;
export async function setupEditor(qa,title="Pistas Norte"){
 const {home,context,page}=qa;
 if(!isolated(home))throw Error("New QA profile required");
 await testClient(home,"const images=[];\n"+claude);
 const bin=join(home,".local","bin","claude");
 const mock=await readFile(bin,"utf8");
 const guard='if(request.type!=="control_request")process.exit(8);';
 expect(mock).toContain(guard);
 const imageInput=String.raw`
  if(request.type==="user"){
    if(request.message.role!=="user"||request.parent_tool_use_id!==null||args[args.indexOf("--input-format")+1]!=="stream-json")process.exit(5);
    const images=request.message.content.filter(block=>block.type==="image").map(({source})=>{
      if(source.type!=="base64"||!source.media_type.startsWith("image/"))process.exit(7);
      return {mime:source.media_type,hash:require("node:crypto").createHash("sha256").update(Buffer.from(source.data,"base64")).digest("hex")};
    });
    const input=request.message.content.filter(v=>v.type==="text").map(v=>v.text).join("\n");
    `+claude+"\nreturn;\n}";
 await writeFile(bin,mock.replace(guard,imageInput+guard));
 await testCodex(home,codex);
 const other=join(home,".local","bin","codex");
 const fixture=(await readFile(other,"utf8")).replace('model:"gpt-small"','model:"gpt-small",inputModalities:["text"]');
 await writeFile(other,fixture);
 const cdp=await context.newCDPSession(page);
 const size=(width=1240,height=800)=>cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
 const loc=s=>page.locator(s);
 const choose=async who=>{
   await loc("#agent-trigger").click();
   if(who!=="freevibe")await expect(loc("#proj-agent-"+who+" .choice-state")).toHaveAttribute("data-checked","ready");
   await loc("#proj-agent-"+who).click();
   await expect(loc("#proj-composer")).toHaveAttribute("data-agent",who);
 };
 const model=async name=>{
   await loc("#proj-agent-model").click();
   await loc('#agent-model-list [data-model="'+name+'"]').click();
   await loc("#agent-model-apply").click();
   await expect(loc("#agent-models")).toBeHidden();
 };
 const editor=loc("#proj-prompt");
 const post=[];
 page.on("request",r=>{if(r.method()==="POST"&&/\/input(?:-rich)?$/.test(new URL(r.url()).pathname))post.push(new URL(r.url()).pathname.split("/").pop());});
 await page.emulateMedia({colorScheme:"dark"});
 await size();
 const root=await workspace(qa,title);
 const transfer=(files=[],text="",mode="paste",selector="#proj-prompt")=>page.evaluate(({files,text,mode,selector})=>{
   const data=new globalThis.DataTransfer();
   if(text)data.setData("text/plain",text);
   for(const {data64,name,mimeType,oversize} of files){
     const bytes=oversize?new Uint8Array(4*1024*1024+1):Uint8Array.from(globalThis.atob(data64),x=>x.charCodeAt(0));
     data.items.add(new globalThis.File([bytes],name,{type:mimeType}));
   }
   const opts={bubbles:true,cancelable:true};
   const e=mode==="paste"?new globalThis.ClipboardEvent(mode,{...opts,clipboardData:data}):new globalThis.DragEvent(mode,{...opts,dataTransfer:data});
   return !globalThis.document.querySelector(selector).dispatchEvent(e);
 },{files,text,mode,selector});
 const find=async who=>{await expect.poll(()=>exists(join(home,who+".json")),{timeout:8500}).toBe(true);return readFixture(home,who);};
 const done=async()=>await expect(loc("#proj-work")).toHaveAttribute("data-status","done",{timeout:8000});
 return {loc,choose,model,root,editor,size,post,transfer,find,done};
}
export function illustrations(page){
 return page.evaluate(()=>["png","jpeg","webp"].map((kind,index)=>{
   const c=globalThis.document.createElement("canvas");
   c.width=820;c.height=460;const g=c.getContext("2d");
   g.fillStyle=["#f0f3e7","#ecdacb","#e0e9fa"][index];g.fillRect(0,0,820,460);
   const accent=["#164e40","#a83f15","#164184"][index];
   g.fillStyle=accent;g.font="bold 22px -apple-system, system-ui";
   g.fillText("NORTE   /   PÁDEL",46,64);
   g.fillStyle="#15181a";g.font="bold 43px -apple-system, system-ui";
   g.fillText(["Viernes, 18 de junio","Sábado, 19 de junio","Domingo, 20 de junio"][index],44,135);
   for(let i=0;i<3;i++){
     g.beginPath();g.roundRect(45+247*i,190,228,203,22);
     g.fillStyle=i===index?accent:"#ffffff";g.fill();
     g.fillStyle=i===index?"#ffffff":"#676c6b";g.font="bold 24px -apple-system,system-ui";g.fillText(["Pista Norte","Pista Sur","Pista Este"][i],68+247*i,242);
     g.font="bold 38px -apple-system,system-ui";g.fillText((18+i)+":00",68+247*i,305);
     g.font="21px -apple-system,system-ui";g.fillText(i===index?"Reservada":"Disponible",68+247*i,359);
   }
   const mimeType="image/"+kind;
   return {name:"synthetic-"+index+"."+kind,mimeType,data64:c.toDataURL(mimeType,.93).split(",")[1]};
 }));
}
