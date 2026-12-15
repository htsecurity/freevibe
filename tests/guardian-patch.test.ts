import { describe, expect, it } from "vitest";
import { atBoundary, boundaryNote, inspectBoundary, witness } from "../src/guardian/protocol.js";
import { checkPatch, MAX_PASTE } from "../src/guardian/patch.js";
import { SHIPPING_EXAMPLE } from "../web/guardian/shipping-example.js";
import { guardOf } from "../web/project/guard-wire.js";

const header = "--- a/foo.test.ts\n+++ b/foo.test.ts\n";
const simple = "-return n >= 50 ? 0 : 4.99;\n+return n > 50 ? 0 : 4.99;";
const change = (a: string,b: string) => checkPatch("-" + a + "\n+" + b);
const rules = (s: string) => checkPatch(s).issues.map(i=>i.rule);

describe("offline patch checks use the same rules as the live watcher", () => {
  it("explains a skipped test without confusing it with running just one or expecting failure", () => {
    expect(rules("+test.skip('duplicate', check)")).toEqual(["test-disabled"]);
    expect(rules("+describe . only ('booking', check)")).toEqual(["test-focused"]);
    expect(rules("+@pytest.mark.xfail")).toEqual(["test-pending"]);
    expect(rules('+const note = "it.todo()";\n+// test.only()\n+other.skip()')).toEqual([]);
  });

  it("finds the price and the test for the very same call, independent of file order", () => {
    const reverse = SHIPPING_EXAMPLE.split(/(?=diff --git)/u).reverse().map(v=>v.trim()).join("\n");
    for (const patch of [SHIPPING_EXAMPLE,reverse, SHIPPING_EXAMPLE.replaceAll("\n","\r\n")]) {
      const report = checkPatch(patch);
      expect(report).toMatchObject({files:2,added:2,removed:2,partial:false,gaps:[]});
      expect(report.issues).toHaveLength(2);
      const item = report.issues.find(it=>it.rule==="boundary");
      expect(item).toMatchObject({path:"envio.js",line:2,relatedTest:{path:"envio.test.js",line:6}});
      expect(item?.proof && boundaryNote(item.proof,"es")).toContain("0 → 4,99");
      expect(item?.proof && boundaryNote(item.proof,"en")).toContain("0 → 4.99");
      expect(report.issues.find(it=>it.rule==="expected-changed")).toMatchObject({line:6});
    }
  });

  it.each([
    ["name","expect(envio(","expect(another("],
    ["input","expect(envio(50","expect(envio(49"],
    ["old","toBe(0)","toBe(1)"],
    ["new","toBe(4.99)","toBe(10)"],
    ["test role","envio.test.js","envio.post.js"],
    ["parameter","function envio(total)","function envio(other)"],
  ])("does not link a coincidental match when %s differs", (_,from,to) => {
    const report = checkPatch(SHIPPING_EXAMPLE.replaceAll(from,to));
    expect(report.issues.find(it=>it.rule==="boundary")?.relatedTest).toBeUndefined();
  });

  it("does not pair unrelated hunks, infer a price from a function or execute pasted content", () => {
    expect(rules(header+"@@ -1 +1 @@\n-hello\n+expect(cost(50)).toBe(0);\n@@ -3 +3 @@\n-expect(cost(50)).toBe(4.99);\n+hello")).toEqual([]);
    const patch = change("return n >= 9 ? ideal() : old();","return n > 9 ? ideal() : old();");
    expect(patch.issues[0]?.rule).toBe("boundary");
    expect(patch.issues[0]?.proof).toBeUndefined();
    expect(inspectBoundary("return total >= 9 ? 0 : other();","return total > 9 ? 0 : other();")).toBeUndefined();
    expect(rules("-// x > 9\n+// x >= 9")).toEqual([]);
    expect(rules("+test('ok',()=>expect(x).toBe(1))")).toEqual([]);
    expect(checkPatch("+globalThis.neverRun = true;").issues).toHaveLength(0);
    expect("neverRun" in globalThis).toBe(false);
  });

  it.each([
    ["return t >= 50 ? 0 : 4.99;", "return t > 50 ? 0 : 4.99;",50,0,4.99],
    ["const low = x => x < 0;","const low = x => x <= 0;",0,false,true],
    ["if (n <= -2.5) {","if (n < -2.5) {",-2.5,true,false],
    ["x>1","x>=1",1,false,true],
    ["return x <= 0.00001","return x < 0.00001",0.00001,true,false],
    ["export function bill(n) { return n > 15 ? 3 : 1; }","export function bill(n) { return n >= 15 ? 3 : 1; }",15,1,3],
  ] as const)("probes both sides and the client-visible counterexample for %s", (a,b,n,was,now) => {
    const value = change(a,b).issues[0]?.proof;
    if (!value) throw Error("missing comparison");
    expect(atBoundary(value,n,"before")).toBe(was);
    expect(atBoundary(value,n,"after")).toBe(now);
    for(const i of [n-.01,n+.01]) expect(atBoundary(value,i,"before")).toBe(atBoundary(value,i,"after"));
  });

  it("respects headers, hunk offsets, deleted test files and metadata", () => {
    const text = header+"@@ -41,2 +41,2 @@ context\n x\n-it('a')\n+it.skip('a')\n\\ No newline at end of file\n@@ -71,0 +72 @@\n+debugger;\n--- a/test_a.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-assert a\n";
    const r=checkPatch(text);
    expect(r).toMatchObject({files:2,added:2,removed:2,partial:false});
    expect(r.issues).toMatchObject([{rule:"test-disabled",line:42},{rule:"debugger",line:72},{path:"test_a.py",rule:"test-deleted"}]);
    expect(checkPatch("+++ foo\n--- bar\n")).toMatchObject({files:1,added:1,removed:1});
    expect(checkPatch(header+"@@ -1 +1 @@\n--- old text\n+++ new text\n")).toMatchObject({files:1,added:1,removed:1,partial:false});
    expect(checkPatch(header+"@@ -1 +1 @@\n-abc\n+\u001b[32mdebugger;\u001b[0m\n").issues[0]?.line).toBe(1);
    expect(checkPatch("diff --git a/x b/x\nold mode 100644\nnew mode 100755").partial).toBe(true);
  });

  it("reports a missing file body even if another file in the patch is complete", () => {
    const ok = header + "@@ -1 +1 @@\n-hello\n+world\n";
    const start = "diff --git a/cart.js b/cart.js\n";
    const names = "--- a/cart.js\n+++ b/cart.js\n";
    for (const cut of [start, start + names, names]) {
      expect(checkPatch(ok + cut)).toMatchObject({files:1,partial:true,gaps:["incomplete"],issues:[]});
      expect(checkPatch(cut + "diff --git a/foo.test.ts b/foo.test.ts\n" + ok).partial).toBe(true);
    }
    expect(checkPatch(ok + start + names + "@@ -1 +1 @@\n-a\n+b\n")).toMatchObject({files:2,partial:false,gaps:[]});
  });

  it("reads Git's UTF-8 byte escapes without confusing literal backslashes or emitting control characters", () => {
    const review = (file: string) => checkPatch('--- "a/' + file + '"\n+++ "b/' + file + '"\n@@ -12 +12 @@\n-it("a")\n+it.skip("a")');
    const good = review("env\\303\\255o/ma\\303\\261ana.test.js");
    expect(good).toMatchObject({partial:false,issues:[{path:"envío/mañana.test.js",rule:"test-disabled",line:12}]});
    expect(review("ok\\\\303.test.js").issues[0]?.path).toBe("ok\\303.test.js");
    expect(review("mal\\377.test.js").partial).toBe(true);
    for(const encoded of ["\\n", "\\u000a", "\\033", "\\342\\200\\256"]) {
      const bad = review("a" + encoded + ".test.js");
      expect(bad.partial).toBe(true);
      expect(bad.issues[0]?.path).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
    }
  });

  it("keeps explicit bounds and avoids deriving claims from omitted or ambiguous input", () => {
    expect(checkPatch(("+"+"x".repeat(1998)+"\n").repeat(MAX_PASTE/2000)).partial).toBe(false);
    expect(checkPatch(simple+"x".repeat(MAX_PASTE))).toMatchObject({files:0,gaps:["size"],issues:[]});
    expect(checkPatch("+ok\n".repeat(6000)).partial).toBe(false);
    expect(checkPatch("+ok\n".repeat(6000)+"+debugger;")).toMatchObject({added:6000,gaps:["lines"],issues:[]});
    expect(checkPatch("+"+"a".repeat(2048)).partial).toBe(false);
    expect(checkPatch("+debugger;"+" ".repeat(2048))).toMatchObject({gaps:["long"],issues:[]});
    expect(checkPatch("+debugger;\n".repeat(80)).partial).toBe(false);
    const many=checkPatch("+debugger;\n".repeat(81));
    expect(many.gaps).toContain("findings");
    expect(many.issues).toHaveLength(80);
    expect(checkPatch(header+"@@ -1,2 +1,2 @@\n-a\n+b").gaps).toContain("incomplete");
    expect(checkPatch(header+"@@ -1 +1 @@\n-a\n+b\n+test.skip('oops')")).toMatchObject({partial:true,issues:[]});
    expect(checkPatch("@@ -1 +10000000000 @@\n+debugger;")).toMatchObject({partial:true,issues:[]});
    expect(checkPatch("GIT binary patch\n+test.skip('oops')")).toMatchObject({gaps:["binary"],issues:[]});
    expect(checkPatch("Binary files a and b differ\n+debugger;")).toMatchObject({partial:true,issues:[]});
    expect(checkPatch("abc\0+test.skip(1)")).toMatchObject({gaps:["binary"],issues:[]});
    expect(checkPatch("I am not a patch").files).toBe(0);
  });

  it("checks alert and proof shapes before the browser trusts the server", () => {
    const items = checkPatch(SHIPPING_EXAMPLE).issues;
    const valid = {id:"a".repeat(32),revision:0,watched:2,skipped:0,total:2,partial:false,reviewers:[],changes:[],findings:items};
    expect(guardOf(valid)).toBeDefined();
    for(const bad of [{proof:{limit:Infinity,above:true,inclusive:true}},{proof:{...items[0]?.proof,no:null}},{proof:[]},{relatedTest:{path:[],line:"x"}},{rule:"__proto__"}]){
      expect(guardOf({...valid,findings:[{...items[0],...bad}]})).toBeUndefined();
    }
  });
});
describe("numeric witness never relies on formatting or reports identical values", () => {
  it("detects whitespace, shifted and mixed thresholds, ignoring formatting alone and constant returns", () => {
    const sample = "return precio >= 50 ? 0 : 4.99;";
    for (const [other,n] of [["return precio>50?0:4.99;",50],["return precio>=51?0:4.99;",50],
      ["return precio > 49 ? 0 : 4.99;",49.5],["return precio>=49?0.0:4.990;",49]] as const) {
      const proof = change(sample,other).issues[0]?.proof;
      if (!proof) throw new Error("Missing proof: " + other);
      expect(witness(proof)).toBe(n);
      expect(atBoundary(proof,n,"before")).not.toBe(atBoundary(proof,n,"after"));
    }
    expect(change(sample,"return precio>=50?0:4.99;").issues).toEqual([]);
    expect(inspectBoundary("return n >= 10000000000;","return n > 10000000000;")).toBeUndefined();
    expect(change("return n >= 50 ? 0 : 0;","return n > 50 ? 0 : 0;").issues).toEqual([]);
    expect(change("return n >= 50 ? 0 : 0;","return n>51?0.00:0;").issues).toEqual([]);
    expect(change("return n >= 50 ? 0 : 1;","return amount>50?0:1;").issues).toEqual([]);
  });

  it("computes differing inputs in each direction and checks all observations against a separate truth table", () => {
    let count = 0;
    for (const order of [">","<"] as const) for (const a of [-123.52,-1,0,0.00001,3,49.99,50,9999999998.11451]) {
      for (const b of [a-1,a,a+1]) for (const old of [true,false]) for (const now of [true,false]) {
        if (a===b && old===now) continue;
        const proof = change("return n "+order+(old?"=":"")+" "+a+" ? -11 : 4.99;",
          "return n"+order+(now?"=":"")+b.toFixed(5)+"?-11:4.99;").issues[0]?.proof;
        if(!proof) throw new Error("Missing proof: "+a+" "+b);
        const point=witness(proof);
        const expected=(x:number,limit:number,inclusive:boolean) => (order===">" ? (inclusive ? x>=limit : x>limit) : (inclusive ? x<=limit : x<limit)) ? -11 : 4.99;
        for (const x of [point,a,Number(b.toFixed(5)),a-.01,a+.01]) {
          expect(atBoundary(proof,x,"before")).toBe(expected(x,a,old));
          expect(atBoundary(proof,x,"after")).toBe(expected(x,Number(b.toFixed(5)),now));
          count+=2;
        }
        expect(atBoundary(proof,point,"before")).not.toBe(atBoundary(proof,point,"after"));
      }
    }
    expect(count).toBe(1600);
  });
});
it("ignores examples inside literals and comments but keeps real changes on mixed lines", () => {
  for(const sample of [
    'const msg = "x => total >= 50 ? 0 : 4.99";',
    "const hint = 'total >= 50';",
    "const msg = " + String.fromCharCode(96) + "total >= 50" + String.fromCharCode(96),
    "log('that\\'s total >= 50');",
    "doSomething(); // total >= 50",
    "/* total >= 50 */ return x;",
    "if enabled: # total >= 50",
  ])expect(change(sample,sample.replace(">=",">")).issues).toEqual([]);
  const actual = 'if (kind === "ok" && amount >= 50) applyOffer();';
  expect(change(actual,actual.replace(">=",">")).issues[0]?.rule).toBe("boundary");
  expect(rules('+const x = "it.skip()";\n+// test.only()\n+log("catch {}");\n+const x = "@ts-ignore";')).toEqual([]);
  expect(rules("+// @ts-ignore\n+it.skip('actual',()=>{})")).toEqual(["suppressed","test-disabled"]);
  expect(rules("-expect(n).toBe(5)\n+// expect(n).toBe(5)")).toEqual(["assertions-down"]);
});
