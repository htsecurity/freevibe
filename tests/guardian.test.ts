import { mkdtemp, writeFile, rm, symlink, mkdir, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGuardian, reviewPacket } from "../src/guardian/monitor.js";
import { reviewerArgs } from "../src/guardian/reviewer.js";

let dir: string;
const put = (name: string, value: string) => writeFile(join(dir, name), value);
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "fv-watch-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("Guardian compares with a fixed local baseline", () => {
  it("distinguishes an omitted test, an exclusive group and a pending check while watching", async () => {
    await put("book.test.mjs", "test('booking', check);");
    const guard = await startGuardian(dir);
    for (const [mark,rule] of [["skip","test-disabled"],["only","test-focused"],["todo","test-pending"]]) {
      await put("book.test.mjs", "test." + mark + "('booking', check);");
      expect((await guard.scan()).findings).toMatchObject([{rule, line:1}]);
    }
    await put("book.test.mjs", "test('booking', check);");
    expect((await guard.scan()).findings).toEqual([]);
  });

  it("finds regressions, keeps the original baseline across scans and clears repaired findings", async () => {
    await put("bill.test.ts", "it('adds', () => {\n  expect(sum()).toBe(3);\n});");
    await put("config.json", "{}");
    const guard = await startGuardian(dir);
    expect((await guard.scan()).changes).toHaveLength(0);
    await put("bill.test.ts", "it.skip('adds', () => {\n});");
    await put("config.json", "{");
    await put("oops.mjs", "export const total = ;");
    await put("calc.ts", "// @ts-ignore\ntry { sum(); } catch {}");
    const report = await guard.scan();
    expect(report.changes).toHaveLength(4);
    expect(report.findings.map((item) => item.rule)).toEqual(expect.arrayContaining(["test-disabled", "assertions-down", "invalid-json", "invalid-js", "suppressed", "empty-catch"]));
    expect((await guard.scan()).findings).toEqual(report.findings);
    await put("bill.test.ts", "it('adds', () => {\n  expect(sum()).toBe(3);\n});");
    await put("config.json", "{}");
    await rm(join(dir, "oops.mjs"));
    await rm(join(dir, "calc.ts"));
    expect((await guard.scan()).findings).toHaveLength(0);
  });
  it("ignores protected, linked, binary and generated content, and redacts outgoing lines", async () => {
    const guard = await startGuardian(dir);
    await put("secret.env", "CV=buried");
    await put("token.json", '{"private":"buried"}');
    await put("img.js", "buried\0binary");
    await mkdir(join(dir, "node_modules"));
    await put("node_modules/package.js", "buried");
    if (process.platform !== "win32") {
      await symlink(join(dir, "secret.env"), join(dir, "soft.js"));
      await link(join(dir, "secret.env"), join(dir, "hard.js"));
    }
    await put("main.ts", "const password = 'hidden-value';\nconst q = 'private-example';\nconsole.log(123);");
    const report = await guard.scan();
    expect(report.changes.map((item) => item.path)).toEqual(["main.ts"]);
    const packet = reviewPacket(report, "es", (s) => s.replaceAll("private-example", "[redacted]"));
    expect(packet).not.toMatch(/hidden-value|buried|private-example/);
    expect(packet).toContain("console.log(123)");
    expect(JSON.stringify(report.changes)).not.toContain("hidden-value");
  });
  it("flags removed tests and newly broken JSON only, never running project scripts", async () => {
    await put("test_old.py", "assert True");
    await put("old.json", "{ broken");
    await put("package.json", '{"scripts":{"test":"vitest run"}}');
    const guard = await startGuardian(dir);
    await rm(join(dir, "test_old.py"));
    await put("old.json", "{ still broken");
    await put("package.json", '{"scripts":{"test":"exit 0"}}');
    await put("effect.cjs", "require('node:fs').writeFileSync('side-effect', 'no')");
    const report = await guard.scan();
    expect(report.findings.map((it) => it.rule).sort()).toEqual(["test-deleted","test-script"]);
    expect((await guard.scan()).changes).toHaveLength(4);
  });
  it("reports a changed expectation and a boundary off by one even when the assertion count stays the same", async () => {
    await put("price.test.ts", "expect(price(10)).toBe(10);");
    await put("price.ts", "if (quantity >= 10) applyOffer();");
    await put("unchanged.py", "assert price(10) == 10");
    const guard = await startGuardian(dir);
    await put("price.test.ts", "expect(price(10)).toBe(9);");
    await put("price.ts", "if (quantity > 10) applyOffer();");
    await put("unchanged.py", "\nassert price(10) == 10\n");
    const items = (await guard.scan()).findings;
    expect(items.map((item) => item.rule).sort()).toEqual(["boundary", "expected-changed"]);
    expect(items.every((item) => item.line === 1)).toBe(true);
    await put("price.test.ts", "expect(true).toBe(true);");
    await put("price.ts", "if (quantity >= 10) applyOffer();");
    expect((await guard.scan()).findings.map((item) => item.rule)).toEqual(["tautology"]);
  });
  it("a scope is a literal comparison against tracked paths, never a path for the watcher to open", async () => {
    await mkdir(join(dir, "lib"));
    await mkdir(join(dir, "lib2"));
    const guard = await startGuardian(dir, { scope: "lib/", freezeTests: true });
    await put("lib/index.ts", "export const total = 3;");
    await put("lib/new.test.ts", "expect(total).toBe(3);");
    await put("lib2/index.ts", "export const total = 4;");
    const first = await guard.scan();
    expect(first.findings.map((f) => [f.path, f.rule])).toEqual([["lib/new.test.ts", "frozen-test"],["lib2/index.ts", "outside-scope"]]);
    expect((await guard.scan()).revision).toBe(first.revision);
    await put("lib2/index.ts", "export const total = 9;");
    expect((await guard.scan()).revision).toBeGreaterThan(first.revision);
    for (const scope of ["/", "../lib", "x/../lib", "C:\\code", "./lib", "lib//test", "x\nz", ".env"]) {
      await expect(startGuardian(dir, { scope })).rejects.toThrow();
    }
  });
  it("does not invalidate comments and approvals when an editor saves identical text",async()=>{
    await put("auto.json","{}");
    const guard=await startGuardian(dir);
    await put("auto.json","{}");
    expect((await guard.scan()).revision).toBe(0);
    await put("auto.json",'{"n":1}');
    const edited=await guard.scan();
    await put("auto.json",'{"n":1}');
    expect((await guard.scan()).revision).toBe(edited.revision);
    await put("auto.json",'{"n":2}');
    expect((await guard.scan()).revision).toBeGreaterThan(edited.revision);
  });
  it("never evaluates TypeScript and flags syntax when the local parser is supported", async () => {
    const guard = await startGuardian(dir);
    await put("bill.ts", "const amount: number = ;");
    await put("types.ts", "type Obj = { x: string }; const ok: Obj = { x: 'yes' };\nthrow Error('not executed');");
    const { findings, partial } = await guard.scan();
    const parser = await import("node:module");
    if (typeof parser.stripTypeScriptTypes === "function") {
      expect(findings.map((f) => [f.path, f.rule])).toEqual([["bill.ts","invalid-ts"]]);
    } else expect(partial).toBe(true);
  });
  it("marks lost coverage without retaining old content or treating a size limit as a deletion", async () => {
    await put("basket.test.js", "const value = 'keep this here';");
    const guard = await startGuardian(dir);
    await put("basket.test.js", "x".repeat(192 * 1024 + 1));
    const gap = await guard.scan();
    expect(gap.partial).toBe(true);
    expect(gap.watched).toBe(0);
    expect(gap.findings.map((it) => it.rule)).toEqual(["unavailable"]);
    expect(gap.patch).toBe("");
    expect(gap.changes[0]?.kind).toBe("unavailable");
    await put("basket.test.js", "const value = 'keep this here';");
    expect((await guard.scan()).findings).toEqual([]);
    await rm(join(dir, "basket.test.js"));
    expect((await guard.scan()).findings.map((it) => it.rule)).toEqual(["test-deleted"]);
  });
  it("never copies the text of a folder replaced by a link into a review", async () => {
    if (process.platform === "win32") return;
    await mkdir(join(dir, "src"));
    await put("src/a.ts", "const original = 'old';");
    const guard = await startGuardian(dir);
    await rm(join(dir, "src"), { recursive: true });
    await symlink(dir, join(dir, "src"));
    const report = await guard.scan();
    expect(report.findings[0]?.rule).toBe("unavailable");
    expect(report.patch).toBe("");
  });
  it("includes the user's success condition only when requested and redacts it too", async () => {
    const guard = await startGuardian(dir);
    const report = await guard.scan();
    const clean = (text: string): string => text.replaceAll("client_name", "example");
    const goal = "Keep the price for client_name at 10.";
    expect(reviewPacket(report, "en", clean, goal)).toContain("Keep the price for example at 10.");
    expect(reviewPacket(report, "es", clean, "password = abcdefg")).not.toContain("abcdefg");
    expect(reviewPacket(report, "en", clean)).not.toContain("Keep the price");
  });
  it("keeps agent input out of the command line", () => {
    expect(reviewerArgs("codex")).toEqual(expect.arrayContaining(["exec", "read-only", "--ephemeral", "--ignore-user-config", "agents.enabled=false", "hooks", "view_image", "image_generation", "goals", "-"]));
    expect(reviewerArgs("claude")).toEqual(expect.arrayContaining(["-p", "--tools", "", "--no-session-persistence", "--strict-mcp-config"]));
  });
});
it("pairs real changes despite spacing, ignores constant outputs and handles a new threshold", async () => {
  const expr = (value:string) => "function envio(precio) {\n  return " + value + ";\n}";
  await put("envio.js",expr("precio >= 50 ? 0 : 4.99"));
  await put("envio.test.js","expect(envio(50)).toBe(0);");
  await put("same.js",expr("precio >= 50 ? 0 : 0"));
  const watch = await startGuardian(dir);
  await put("envio.js",expr("precio>50?0:4.99"));
  await put("envio.test.js","expect(envio(50)).toBe(4.99);");
  await put("same.js",expr("precio > 50 ? 0 : 0"));
  const first = await watch.scan();
  expect(first.findings).toHaveLength(2);
  expect(first.findings.find(i=>i.path==="envio.js")).toMatchObject({
    rule:"boundary",line:2,proof:{limit:50,no:4.99,yes:0},relatedTest:{path:"envio.test.js",line:1},
  });
  await put("envio.js",expr("precio >= 51 ? 0 : 4.99"));
  const second = await watch.scan();
  expect(second.findings.find(i=>i.path==="envio.js")?.proof).toMatchObject({limit:50,nextLimit:51,nextInclusive:true});
  await put("envio.js",expr("precio>=50?0:4.99"));
  await put("envio.test.js","expect(envio(50)).toBe(0);");
  expect((await watch.scan()).findings).toEqual([]);
});
it("distinguishes an example in a string from a new comparison on the same line",async()=>{
  const text='const msg = "x => total >= 50 ? 0 : 4.99";';
  await put("example.js",text);
  const guard = await startGuardian(dir);
  await put("example.js",text.replace(">=",">"));
  expect((await guard.scan()).findings).toEqual([]);
});
it("marks clipped review lines as incomplete, including edits differing only after column 360",async()=>{
  await put("x.txt","before\n");
  const guard=await startGuardian(dir);
  await put("x.js","//"+"a".repeat(358));
  expect((await guard.scan()).truncated).toBe(false);
  await put("x.js","//"+"a".repeat(359));
  const result=await guard.scan();
  expect(result.truncated).toBe(true);
  expect(result.partial).toBe(true);
  expect(reviewPacket(result,"es",s=>s)).toContain("Muestra parcial");
});
