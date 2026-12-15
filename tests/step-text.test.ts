import { describe, expect, it } from "vitest";
import { createEventPipeline, EventLog } from "../src/agent/service/event-pipeline.js";
import { stepText } from "../src/agent/service/step-text.js";
import { createSecretSet } from "../src/agent/fs/secret-set.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

function setup() {
  const redactor = createSecretSet({projectRoot:join(tmpdir(),randomUUID()),globalSecrets:["GLOBAL-PRIVATE-12345","MULTI-LINE\n\nNOT-PUBLIC"]});
  const wire=createEventPipeline({redactor:()=>redactor,log:new EventLog()});
  const plain:string[]=[];
  const frames:string[]=[];
  const stream=stepText(redactor,frame=>{
    plain.push(frame.text);
    for(const entry of wire.agent(frame))if(entry.e.type==="text")frames.push(entry.e.text);
    expect(Object.isFrozen(frame)).toBe(true);
    // An untrusted JSON clone still passes through the usual hold-back.
    const other=createEventPipeline({redactor:()=>redactor,log:new EventLog()});
    if(frame.text.length<100)expect(other.agent({...frame})).toEqual([]);
  });
  return {stream,wire,frames,text:()=>frames.join(""),raw:()=>plain.join("")};
}
describe("public native message steps",()=>{
  it("releases the complete line before a long tool, not at the end of the task",()=>{
    const {stream,wire,text}=setup();
    const first="Voy a comprobar si el navegador puede abrir esta vista. Haré una comprobación local y revisaré cómo funciona el botón de continuar al guardar.";
    stream.add(first.slice(0,22));
    stream.add(first.slice(22));
    stream.boundary();
    expect(text()).toBe(first);
    stream.boundary();
    stream.add("\n\nHecho.");
    stream.end();
    expect(text()).toBe(first+"\n\nHecho.");
    expect(wire.flush()).toEqual([]);
  });
  it("streams a single long line, holds split secrets, flushes a broken stream just once",()=>{
    const {stream,wire,text,raw}=setup();
    const lead="Revisando el formulario. ".repeat(45);
    stream.add(lead+"GLOBAL-PRIV");
    expect(text().length).toBeGreaterThan(900);
    expect(text()).not.toContain("GLOBAL-");
    stream.add("ATE-12345 · vista 🏁");
    stream.end();
    expect(raw()).toEqual(text());
    expect(text()).toEqual(lead+"[redacted] · vista 🏁");
    expect(wire.flush()).toEqual([]);
  });
  it("holds an open PEM and a multiline literal across tool calls",()=>{
    const {stream,text,raw}=setup();
    stream.add("nota MULTI-LINE");
    stream.boundary();
    expect(text()).toBe("");
    stream.add("\n\nNOT-PUBLIC. Clave:\n-----BEGIN PRIVATE KEY-----\nabc");
    stream.boundary();
    stream.add("\n\ndef\n-----END PRIVATE KEY-----\nFin.");
    stream.boundary();
    expect(raw()+text()).not.toMatch(/MULTI-LINE|NOT-PUBLIC|abc|def/);
    expect(text()).toContain("Fin.");
    stream.end();
    expect(text().match(/Fin\./gu)).toHaveLength(1);
  });
});
