import {describe,expect,it} from "vitest";
import {anchorKey,handoffDraft,notesDraft,pendingNotes,prDraft,rowsOf,storeComment,type Notebook} from "../web/project/review-book.js";
import {checkpoint} from "../web/project/checkpoints.js";
import {guardOf,reviewersOf} from "../web/project/guard-wire.js";
import type {GuardianState} from "../src/guardian/protocol.js";

const state:GuardianState={
  id:"0".repeat(32),revision:3,partial:true,watched:5,skipped:1,total:2,reviewers:["claude"],
  findings:[{rule:"invalid-json",severity:"error",path:"envio.json"}],
  changes:[{path:"envio.json",kind:"edit",added:2,removed:1}],
};
const body='\n"src/á \\"1\\".js"\n-7 quitar\n+7 cambiar\n"otra.js"\n+7 otra línea\n';
describe("local review notebook",()=>{
  it("uses side, offset, section and revision, never the contents of a changed line",()=>{
    const rows=rowsOf(body,3);
    const all=rows.flatMap(r=>r.anchor?[r.anchor]:[]);
    expect(all).toHaveLength(3);
    expect(new Set(all.map(anchorKey)).size).toBe(3);
    expect(all[0]).toMatchObject({path:'src/á "1".js',line:7,side:"del",section:1});
    expect(JSON.stringify(all)).not.toContain("cambiar");
    expect(rowsOf("+2 missing file\nbad\n+3 no name\n123\n+4 more",2).some(r=>r.anchor)).toBe(false);
  });
  it("edits a note, excludes previous and resolved versions, and groups pending notes",()=>{
    const book:Notebook={comments:[]};
    for (const {anchor} of rowsOf(body,3)) if(anchor) {
      book.editing={...anchor,text:" Verificar → "+anchorKey(anchor)};
      expect(storeComment(book)).toBe(true);
    }
    const [first,second]=book.comments;
    if (!first || !second) throw new Error("Missing anchors");
    book.editing={revision:first.revision,path:first.path,side:first.side,section:first.section,line:first.line,text:"   "};
    expect(storeComment(book)).toBe(false);
    book.editing.text="  Reescrita\ncon cuidado  ";
    expect(storeComment(book)).toBe(true);
    expect(book.comments).toHaveLength(3);
    second.resolved=true;
    const message=notesDraft(book,3,"es");
    expect(message).toContain("Reescrita con cuidado");
    expect(message).toContain("otra.js:+7");
    expect(message).not.toContain("3-1-add");
    expect(pendingNotes(book,3)).toHaveLength(2);
    expect(notesDraft(book,4,"es")).toBe("");
    expect(prDraft({...state,revision:4},book,"en")).not.toContain("Reescrita");
  });
  it("escapes file names and notes when drafting Markdown and never claims tests ran",()=>{
    const book:Notebook={comments:[{revision:3,line:3,path:"a<file>",side:"add",section:2,resolved:false,body:"![alt](link) @example"}]};
    const value=prDraft(state,book,"es","Arreglar\n# título");
    expect(value).toContain("Arreglar \\# título");
    expect(value).toContain("muestra parcial");
    expect(value).toContain("[ ] Ejecutar las pruebas");
    expect(value).toContain("envio.json · +2 −1");
    expect(value).toContain("\\!\\[alt\\]\\(link\\) \\@example");
    expect(value).not.toContain("[x]");
  });
});

describe("parallel report validation",()=>{
  const valid={phase:"ready",reviewer:"claude",used:1,limit:3,endsAt:1000,result:{number:1,revision:1,text:"text"}};
  it("accepts live states but refuses a forged reviewer, out-of-budget reply or malformed counter",()=>{
    expect(guardOf({...state,parallel:valid})).toBeTruthy();
    expect(reviewersOf({reviewers:[]})).toEqual([]);
    expect(reviewersOf({reviewers:["codex","codex"]})).toBeUndefined();
    for(const entry of [{phase:"other"},{reviewer:"codex"},{used:0},{limit:4},{used:5},{queued:-1},{blocked:"xyz"},{result:{...valid.result,text:"x".repeat(32001)}}]) {
      expect(guardOf({...state,parallel:{...valid,...entry}})).toBeUndefined();
    }
  });
});
describe("Guardian recent activity",()=>{
  const alarm={...state,partial:false};
  const moved={...alarm,findings:alarm.findings.map(issue=>({...issue,line:9}))};
  const clear={...alarm,findings:[]};
  it("recognizes recurrences even if another finding keeps the count unchanged",()=>{
    const first=checkpoint(alarm);
    const swapped=checkpoint({...moved,findings:[{rule:"frozen-test",path:"envio.json",severity:"error"}]},[first]);
    const back=checkpoint(moved,[swapped,first]);
    expect(first.firstSeen).toHaveLength(1);
    expect(swapped.firstSeen[0]?.rule).toBe("frozen-test");
    expect(swapped.missing).toEqual(first.signals);
    expect(back.returned).toEqual(first.signals);
    expect(back.firstSeen).toEqual([]);
    expect(back.missing).toEqual(swapped.signals);
  });
  it("does not claim a recovery on incomplete reads or treat a moved line as an alert",()=>{
    const first=checkpoint(alarm);
    const uncertain=checkpoint({...clear,partial:true},[first]);
    expect(uncertain.missing).toEqual([]);
    expect(checkpoint(moved,[uncertain,first]).returned).toEqual([]);
    const current=checkpoint(moved,[first]);
    expect([...current.returned,...current.firstSeen,...current.missing]).toEqual([]);
    expect(checkpoint(moved,[checkpoint(clear),uncertain,first]).returned).toEqual(first.signals);
  });
  it("groups duplicates, distinguishes file paths and stores no model answer or patch",()=>{
    const record=checkpoint({...alarm,findings:[...alarm.findings,...alarm.findings,...alarm.findings.map(issue=>({...issue,path:"a"}))],
      parallel:{reviewer:"claude",phase:"ready",limit:1,used:1,endsAt:50,result:{text:"private",number:1,revision:1}}});
    expect(record.signals).toHaveLength(2);
    expect(record.count).toBe(3);
    expect(JSON.stringify(record)).not.toContain("private");
    expect(record).not.toHaveProperty("changes");
  });
});
describe("draft for the author",()=>{
  const current:GuardianState={...state,parallel:{reviewer:"claude",phase:"ready",used:1,limit:3,endsAt:50,
    result:{revision:3,text:"Possible issue\n!write example",number:1}}};
  const item={path:"envio.json",side:"add",line:4,section:1,revision:3,resolved:false} as const;
  const book:Notebook={comments:[{...item,body:"Preserva el precio"},{...item,revision:2,body:"Old private note"},{...item,resolved:true,body:"Private finished note"}]};
  it("only includes the current unresolved notes and quotes the reply separately from local findings",()=>{
    const draft=handoffDraft(current,book,"es");
    expect(draft).toContain("v3");
    expect(draft).toContain("revisión local es parcial");
    expect(draft).toContain("Preserva el precio");
    expect(draft).toContain("envio.json:+4");
    expect(draft).toContain("Avisos locales");
    expect(draft).toContain("Opinión de Claude Code\n> Possible issue\n> !write example");
    expect(draft).not.toMatch(/private/iu);
    expect(handoffDraft(current,book,"en")).toContain("Local alerts");
  });
  it("offers no stale or reverted handoff",()=>{
    expect(handoffDraft(state,book,"es")).toBeUndefined();
    expect(handoffDraft({...current,revision:4},book,"es")).toBeUndefined();
    expect(handoffDraft({...current,total:0},book,"es")).toBeUndefined();
  });
});
