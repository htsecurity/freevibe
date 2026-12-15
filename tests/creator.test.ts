import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {describe,expect,it} from "vitest";
import {bills,readMoney,turn} from "../web/create/math.js";
import {appName,createApp,defaults,maxBytes,recoverApp,specOf,validItems} from "../web/create/files.js";

describe("Freevibe mini apps",()=>{
  it("only accepts explicit decimal amounts and positive cents",()=>{
    expect(readMoney(" 0,01 ")).toBe(1);
    expect(readMoney("17.8")).toBe(1780);
    expect(readMoney("99999,99")).toBe(9999999);
    for(const text of ["-10","2e4","3+2","1.000,00","",",11","0.00","12.345","100000","0x20"]) {
      expect(readMoney(text)).toBeUndefined();
    }
  });

  it("preserves every cent with a difference of at most one cent",()=>{
    for(const total of [1,3,200,1010,4750,10003,9_999_999]) for(let n=2;n<=50;n++) {
      const shares=bills(total,n);
      expect(shares).toHaveLength(n);
      expect(shares.reduce((a,b)=>a+b,0)).toBe(total);
      expect(Math.max(...shares)-Math.min(...shares)).toBeLessThanOrEqual(1);
    }
    for(const n of [0,1,1.2,51,NaN]) expect(bills(100,n)).toEqual([]);
  });

  it("lands on the named slice after a full spin from any earlier choice",()=>{
    for(let n=2;n<=8;n++) for(let i=0;i<n;i++) for(let a=0;a<n;a++) {
      const from=360*a/n;
      const to=turn(from,i,n);
      expect(to-from).toBeGreaterThanOrEqual(1439.999);
      expect(to-from).toBeLessThanOrEqual(1800);
      const full=(to+i*360/n)/360;
      expect(full).toBeCloseTo(Math.round(full),7);
    }
  });

  it("rejects duplicate, excessive or invisible choices",()=>{
    for(const choices of [[],["one"],["name"," name "],["uno","UNO"],["a\u0301","á"],["a","b\u202e"],["a","b\nc"],
      ["ok",13],["ok","x".repeat(21)],Array.from({length:9},(_,i)=>String(i))]) expect(validItems(choices)).toBe(false);
    expect(validItems(["Parque","Café","Bolos"])).toBe(true);
  });

  it("round-trips both languages and keeps user text out of executable markup",()=>{
    const title='</title><script>window.paid=1</script>';
    for (const kind of ["plans","split","timer","booking"] as const) for(const lang of ["es","en"] as const) {
      const spec={...defaults(kind,lang,"mint"),title};
      const app=createApp(spec);
      expect(app).not.toContain(title);
      expect(app.match(/<script>/gu)).toHaveLength(1);
      expect(recoverApp(app)).toEqual(spec);
      expect(recoverApp(app+"<script>bad()</script>")).toEqual(spec);
      expect(appName(title)).toMatch(/^freevibe-[a-z0-9-]+\.html$/u);
    }
    expect(appName("🤔")).toBe("freevibe-app.html");
  });

  it("allows only non-overlapping hour slots and a real subset as taken times",()=>{
    const sample=defaults("booking","es");
    expect(specOf(sample)).toEqual(sample);
    expect(specOf({...sample,slots:["19:00","18:00"]})).toMatchObject({slots:["18:00","19:00"]});
    for(const slots of [["18:30","19:00"],["18:00","18:00"],["18:00","17:59"],["24:00","18:00"],["00:60","18:00"],["18:00"],["9:00","18:00"]])expect(specOf({...sample,slots})).toBeUndefined();
    for(const busy of [["21:00"],["18:00","18:00"],["18:00",3],null])expect(specOf({...sample,busy})).toBeUndefined();
  });

  it("reads a bounded data record only and never trusts a filename, extra keys or version",()=>{
    expect(recoverApp("<html>anything</html>")).toBeUndefined();
    expect(recoverApp('<meta name="freevibe-app" content="%xx">')).toBeUndefined();
    expect(recoverApp("a".repeat(maxBytes+1))).toBeUndefined();
    const base=defaults("timer","es");
    expect(specOf({...base,code:"alert()",endpoint:"/no"})).toEqual(base);
    for(const bad of [{minutes:0},{minutes:91},{minutes:1.75},{kind:"plugin"},{title:"\u202e"},{v:2},{skin:"#000"},{lang:"?"}]) {
      expect(specOf({...base,...bad})).toBeUndefined();
    }
  });
});
describe("portable web distribution",()=>{
  function artifact():string{
    const code=readFileSync(join(import.meta.dirname,"../dist/client/portable-file.js"),"utf8");
    const [,literal]=code.trim().match(/(?:^|\n)export const documentSource = (.+);$/us)??[];
    if(!literal)throw Error("Build the browser client before running this test.");
    return JSON.parse(literal) as string;
  }
  it("only ships the three offline tools with no remote endpoints, state or executable imports",()=>{
    const page=artifact();
    expect(page.startsWith('<!doctype html>\n<html lang="es"')).toBe(true);
    for(const id of ["crear","guardian","uso"]) expect(page).toContain('id="fv-'+id+'"');
    expect(Buffer.byteLength(page)).toBeLessThan(350_000);
    expect(page).not.toMatch(/\{\{[A-Z_]+\}\}|\/app\/api|\/app\/auth|\/app\/static|FREEVIBE_HOME|\.freevibe\/|freevibe\.app\b|\/Users\//u);
    const js=page.match(/<script>([\s\S]+?)<\/script>/u)?.[1];
    expect(js).toBeTruthy();
    expect(js).not.toMatch(/\bfetch\(|WebSocket|XMLHttpRequest|sendBeacon|EventSource|localStorage|sessionStorage|document\.cookie|\bimport\(|\beval\(/iu);
  });
  it("pins script and style hashes to the standalone bytes and blocks external resources",()=>{
    let markup=artifact();
    const policy=markup.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/u)?.[1];
    for(const kind of ["default","connect"])expect(policy).toContain(kind+"-src 'none'");
    expect(policy).toContain("form-action 'none'");
    for(const tag of ["script","style"]){
      const parts=[...markup.matchAll(new RegExp("<"+tag+">([\\s\\S]*?)</"+tag+">","gu"))];
      expect(parts).toHaveLength(1);
      const content=parts[0]?.[1]??"";
      const sha=createHash("sha256").update(content).digest("base64");
      expect(policy).toContain(tag+"-src 'sha256-"+sha+"'");
      markup=markup.replace(parts[0]?.[0]??"","");
    }
    expect(markup).not.toMatch(/<(?:iframe|script|embed|object|base)\b|\s(?:href|src)="(?!#|data:)[^"]+"/iu);
  });
});
