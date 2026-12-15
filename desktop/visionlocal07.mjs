// Receipt test through the *real* embedded gateway, without provider keys.
// Temporary HTTP server only on loopback. Keep bytes in memory until the test ends.
import {createServer} from "node:http";
import {once} from "node:events";
import {expect} from "@playwright/test";
import {setupEditor,illustrations,isolated,sha} from "./editor07-fixture.mjs";

function sse(anthropic,model,answer) {
 if(anthropic)return [
  {type:"message_start",message:{id:"msg_local",model,usage:{input_tokens:22}}},
  {type:"content_block_start",index:0,content_block:{type:"text",text:""}},
  {type:"content_block_delta",index:0,delta:{type:"text_delta",text:answer}},
  {type:"content_block_stop",index:0},{type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:8}},
  {type:"message_stop"},
 ].map(row=>"event: "+row.type+"\ndata: "+JSON.stringify(row)+"\n\n").join("");
 const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({id:"local",object:"chat.completion.chunk",model,choices:[{index:0,delta,finish_reason}]})+"\n\n";
 return part({role:"assistant",content:answer})+part({},"stop")+"data: [DONE]\n\n";
}
export async function startFixture(home){
 if(!isolated(home))throw Error("Fresh synthetic profile required.");
 const sent=[];
 const server=createServer(async(req,res)=>{
   try {
    const path=req.url.split("?")[0];
    if(path==="/v1/models"){
      res.writeHead(200,{"Content-Type":"application/json"});
      return res.end(JSON.stringify({data:[{id:"vista"}]}));
    }
    const anthropic=path==="/v1/messages";
    if(req.method!=="POST"||(!anthropic&&path!=="/v1/chat/completions")){
      res.writeHead(404);return res.end();
    }
    let body="";
    for await(const chunk of req){body+=chunk;if(body.length>14*1024*1024)throw Error();}
    const {model,messages}=JSON.parse(body);
    const turn=messages.at(-1),parts=Array.isArray(turn.content)?turn.content:[],image=parts.find(b=>b.type===(anthropic?"image":"image_url"));
    const data=anthropic?image?.source.data:image?.image_url.url.split(",")[1];
    sent.push({protocol:anthropic?"anthropic":"openai",model,role:turn.role,text:parts.find(p=>p.type==="text")?.text,hash:data?sha(Buffer.from(data,"base64")):"",count:messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(p=>p.type==="image"||p.type==="image_url").length});
    res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-store"});
    res.end(sse(anthropic,model,anthropic?"Primera captura recibida.":"Segunda captura recibida."));
   } catch {res.writeHead(400);res.end();}
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");server.unref();
 const baseUrl="http://127.0.0.1:"+server.address().port+"/v1";
 const providers=["anthropic","openai"].map((protocol,i)=>({id:i?"bosque":"norte",name:i?"Bosque local":"Norte local",protocol,baseUrl,tier:"local",models:[{id:"vista",tags:["coder","tools","vision"]},{id:"texto",tags:["coder","tools"]}]}));
 return {providers,sent,close:()=>{server.close();server.closeAllConnections();}};
}

export default async function test(qa) {
 const {page,fixture,home,status,capture}=qa;
 if(!fixture||!isolated(home))throw Error("No test fixture");
 const loc=s=>page.locator(s);
 if(process.env.QA_PROJECT_LOCAL==="1"){
   const welcome=new URL(page.url());welcome.hash="/bienvenida";await page.goto(welcome.href);
   const {editor,post,transfer,choose}=await setupEditor(qa,"Estudio del norte");
   const [png,jpeg]=await illustrations(page);
   for(const [i,p] of [png,jpeg].entries()){
    const provider=fixture.providers[i],ref=provider.id+"/vista";
    if(await loc("#ctl-model").isVisible())await loc("#ctl-model").click({timeout:3000});
    else await choose("freevibe");
    const option=loc('#mp-body .mp-opt[data-ref="'+ref+'"]').first();
    await expect(loc("#mp-body .mp-opt").first()).toBeVisible();
    if(!await option.isVisible()&&await loc("#mp-see-all").isVisible())await loc("#mp-see-all").click();
    await expect(option).toBeVisible();
    await option.click();
    await expect(loc("#model-picker")).toBeHidden();
    await expect(loc("#ctl-model")).toContainText(/vista/iu);
    const text=i?"Ahora compara esta segunda pantalla.":"Analiza el diseño del calendario.";
    await editor.fill(text);expect(await transfer([p])).toBe(true);
    await expect(loc("#attachment-tray .attachment-image")).toHaveCount(1);
    expect(fixture.sent.length).toBe(i);
    const preview=await loc("#attachment-tray img").getAttribute("src");
    const hash=sha(Buffer.from(preview.split(",")[1],"base64"));
    await capture("43-Local-"+provider.protocol);
    await editor.press("Enter");
    await expect.poll(()=>fixture.sent.length).toBe(i+1);
    expect(fixture.sent[i]).toMatchObject({protocol:provider.protocol,model:"vista",role:"user",hash,count:1});
    expect(fixture.sent[i].text).toContain(text);
    expect(post.at(-1)).toBe("input-rich");
    await expect(loc("#attachment-tray .attachment-image")).toHaveCount(0);
    await expect(loc("#page-project")).toContainText(i?"Segunda captura recibida.":"Primera captura recibida.");
   }
   status.checks.push({localProject:fixture.sent.map(({protocol,model,hash,count})=>({protocol,model,hash,count})),simulatedModels:true});
   return;
 }
 const form=loc("#prompt"),old=loc("#model"),tray=loc("#quick-attachment-tray .attachment-image");
 await loc('a[data-route="chat"]').first().click();
 await expect(form).toBeVisible();
 const [first,second]=await illustrations(page);
 for(const [i,p] of [first,second].entries()){
   const provider=fixture.providers[i],ref=provider.id+"/vista";
   await expect(old.locator('option[value="'+ref+'"]')).toContainText("Imágenes");
   await expect(old.locator('option[value="'+provider.id+'/texto"]')).not.toContainText("Imágenes");
   await old.selectOption(ref);
   const text=i?"Ahora compara esta segunda pantalla.":"Analiza el diseño del calendario.";
   await form.fill(text);
   await form.evaluate((field,file)=>{
    const data=new globalThis.DataTransfer();
    data.items.add(new globalThis.File([Uint8Array.from(globalThis.atob(file.data64),c=>c.charCodeAt(0))],file.name,{type:file.mimeType}));
    field.dispatchEvent(new globalThis.ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
   },p);
   await expect(tray).toHaveCount(1);expect(fixture.sent.length).toBe(i);
   const preview=await tray.locator("img").getAttribute("src");
   const hash=sha(Buffer.from(preview.split(",")[1],"base64"));
   await form.press("Enter");
   await expect.poll(()=>fixture.sent.length).toBe(i+1);
   expect(fixture.sent[i]).toEqual({protocol:provider.protocol,model:"vista",role:"user",text,hash,count:1});
   await expect(loc("#log .msg-ai").last()).toContainText(i?"Segunda captura recibida.":"Primera captura recibida.");
   await expect(tray).toHaveCount(0);
 }
 await capture("42-Chat-local-comprobado");
 status.checks.push({loopbackGateway:fixture.sent.map(({protocol,model,hash,count})=>({protocol,model,hash,count})),simulatedModels:true});
}
