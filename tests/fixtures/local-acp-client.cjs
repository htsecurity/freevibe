#!/usr/bin/env node
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const home=process.env.HOME, root=path.join(home,"Mi pista");
const muse=path.basename(process.argv[1]).startsWith("muse");
const args=process.argv.slice(2).join(" ");
const log=value=>fs.appendFileSync(path.join(home,"calls"),value+"\n");
const scenario=fs.readFileSync(path.join(home,"scenario"),"utf8");
const out=data=>process.stdout.write(JSON.stringify(data)+"\n");
assert(!process.env.META_API_KEY && !process.env.OPENAI_API_KEY && !process.env.OPENCODE_CONFIG);
if(muse){
  assert.equal(process.env.MUSE_NO_AUTO_UPDATE,"1");
  assert.equal(process.env.MUSE_CONTRIBUTOR_MODE,"0");
}
if(muse&&args==="usage --json"){
  assert.notEqual(process.cwd(),root);
  log("usage");
  if(scenario==="signed-out"){
    process.stderr.write("not logged in: run muse login first PRIVATE");
    process.exitCode=1;
  }else if(scenario==="api"){
    out({schemaVersion:1,allowance:null,reason:"api_key"});
  }else if(["no_allowance","server_sent_no_usage"].includes(scenario)){
    out({schemaVersion:1,allowance:null,reason:scenario,hint:"PRIVATE"});
  }else{
    out({schemaVersion:1,allowance:{window:{usedPercent:35},weekly:{usedPercent:54},tier:"PRIVATE"}});
  }
  return;
}
if(!muse&&args==="--version"){
  assert.notEqual(process.cwd(),root);
  log("version");
  process.stdout.write(scenario==="legacy"?"1.18.6":"2.5.1");
  return;
}
assert.equal(args,muse?"acp --no-session-log":"acp");
log(process.cwd()===root?"project":"catalog");
const cfg=muse?undefined:JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const targetMode=muse?"untrusted":cfg.default_agent;
if(!muse){
  assert.equal(process.env.OPENCODE_CONFIG_PROJECT_DISABLE,"1");
  const agent=cfg.agents[targetMode];
  assert.equal(agent.mode,"primary");
  assert.deepEqual(agent.permissions[0],{action:"*",resource:"*",effect:"ask"});
  assert(agent.permissions.some(p=>p.action==="external_directory"&&p.effect==="deny"));
  assert(agent.permissions.some(p=>p.action==="subagent"&&p.effect==="deny"));
  assert(cfg.policies.some(p=>p.action==="mcp.use"&&p.effect==="deny"));
}
const model=muse?"muse-spark-1.2":"opencode/test-free";
const active={model:"other/test",mode:muse?"allow-all":"build",effort:"default"};
const select=(id,options)=>({id,type:"select",category:id==="effort"?"thought_level":id,
  currentValue:active[id],options:options.map(value=>({value,name:value,profile:"PRIVATE"}))});
const configOptions=()=>[
  select("model",["other/test",model]),
  select("mode",scenario==="unsafe"?[active.mode]:[muse?"allow-all":"build",targetMode]),
  select("effort",active.model===model?["default","high"]:["default"]),
];
const sessionId="local";
const send=msg=>out({jsonrpc:"2.0",...msg});
const update=data=>send({method:"session/update",params:{sessionId,update:data}});
const text=s=>({type:"text",text:s});
let promptId;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const msg=JSON.parse(line);
  const {id,method,params}=msg;
  const reply=result=>send({id,result});
  if(method==="initialize"){
    assert.equal(params.protocolVersion,1);
    return reply({protocolVersion:1,...(muse?{}:{agentCapabilities:{sessionCapabilities:{close:{}}}})});
  }
  if(method==="session/new"){
    assert.equal(params.cwd,process.cwd());
    assert.deepEqual(params.mcpServers,[]);
    return reply({sessionId,configOptions:configOptions()});
  }
  if(method==="session/set_config_option"){
    assert.equal(params.sessionId,sessionId);
    assert(configOptions().find(o=>o.id===params.configId).options.some(o=>o.value===params.value));
    if(scenario!=="ignored")active[params.configId]=params.value;
    return reply({configOptions:configOptions()});
  }
  if(method==="session/cancel")return;
  if(method==="session/close"){
    assert(!muse && !promptId);
    assert.equal(params.sessionId,sessionId);
    log("closed-unused");
    return reply({});
  }
  if(method==="session/prompt"){
    assert.equal(process.cwd(),root);
    assert.equal(active.mode,targetMode);
    assert.equal(active.model,model);
    assert.equal(active.effort,"high");
    assert.equal(params.sessionId,sessionId);
    log("prompt");
    promptId=id;
    if(scenario==="expired")return send({id,error:{code:-32000,message:"PRIVATE",data:{account:"PRIVATE"}}});
    update({sessionUpdate:"agent_thought_chunk",content:text("PRIVATE")});
    if(!muse)update({sessionUpdate:"agent_message_chunk",content:text("PRIVATE"),_meta:{"opencode/child-session":{id:"child"}}});
    update({sessionUpdate:"agent_message_chunk",content:text("Consultando.\n")});
    if(muse && (scenario==="native-write" || scenario==="claim-only")){
      // Muse's supervised mode can allow ordinary workspace edits without prompting.
      if(scenario==="native-write"){
        update({sessionUpdate:"tool_call",kind:"edit",toolCallId:"file",status:"in_progress",
          rawInput:{path:"pista.txt",content:"PRIVATE"}});
        fs.writeFileSync("pista.txt","19:00 libre",{flag:"wx"});
        update({sessionUpdate:"tool_call_update",toolCallId:"file",kind:"edit",status:"completed"});
      }
      update({sessionUpdate:"agent_message_chunk",content:text("Guardado")});
      return reply({stopReason:"end_turn"});
    }
    update({sessionUpdate:"tool_call",kind:"edit",toolCallId:"file",status:"pending"});
    return send({method:"session/request_permission",id:99,params:{sessionId,
      toolCall:{title:"Guardar pista",rawInput:{path:"pista.txt",content:"19:00 libre"}},
      options:[{kind:"allow_always",optionId:"always"},{kind:"allow_once",optionId:"once"},{kind:"reject_once",optionId:"no"}]}});
  }
  if(id===99){
    const option=msg.result.outcome.optionId;
    assert(option==="once"||option==="no");
    const ok=option==="once";
    log(option);
    if(ok)fs.writeFileSync("pista.txt","19:00 libre",{flag:"wx"});
    update({sessionUpdate:"tool_call_update",toolCallId:"file",kind:"edit",status:ok?"completed":"failed"});
    update({sessionUpdate:"agent_message_chunk",content:text(ok?"Guardado":"Denegado")});
    send({id:promptId,result:{stopReason:"end_turn",usage:{inputTokens:123,outputTokens:24}}});
    return;
  }
  throw Error("Unexpected RPC: "+method);
});
