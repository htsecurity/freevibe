import {expect} from "@playwright/test";
import {writeFile,readFile,unlink,readdir} from "node:fs/promises";
import {join} from "node:path";
import {setupEditor,illustrations,exists} from "./editor07-fixture.mjs";

export default async function drafts(qa) {
 const {home,capture,page,status}=qa;
 const {loc,choose,post,editor,transfer,find,done}=await setupEditor(qa);
 const board=loc("#proj-work"),queue=loc("#proj-queue-list .queue-item"),tray=loc(".attachment-image");
 const note=loc("#attachment-status"),desk=loc("#composer-desk");
 const hold=join(home,"hold-response");
 const first="Ordena las pistas por hora.";
 const second="Ahora revisa las del sábado.";
 await choose("claude");await writeFile(hold,"1");
 await editor.fill(first);await editor.press("Enter");
 await find("claude");await expect(board).toHaveAttribute("data-status","running");
 const enqueue=async body=>{
   await editor.fill(body);await editor.press("Enter");
   const q=queue.filter({hasText:body});
   await expect(q).toBeVisible();
   return q;
 };
 const next=await enqueue(second);
 const take=next.locator(".queue-edit");
 await capture("41-Editar-en-cola");
 await page.route(/\/queue\/[A-Za-z0-9_-]+$/u,async route=>{
   await route.fulfill({status:404,json:{ok:false,error:{code:"not-found"}}});
 },{times:1});
 await take.click();
 await expect(note).toContainText("No se pudo retirar");
 await expect(editor).toHaveValue("");
 await expect(next).toBeVisible();
 await take.click();
 await expect(editor).toHaveValue(second);
 await expect(next).toBeHidden();
 await expect(note).toContainText("Fuera de la cola");
 await editor.fill("");
 const pending="Marca las horas punta.";
 const waiting=await enqueue(pending);
 const draft="Mi nota posterior";
 await editor.fill(draft);
 await waiting.locator(".queue-edit").click();
 await expect(waiting).toBeHidden();
 await expect(editor).toHaveValue(draft);
 await expect(loc("#desk-open .note-count")).toHaveText("1");
 await loc("#desk-open").click();await expect(desk).toContainText(pending);
 await desk.locator(".note-remove").first().click();await page.keyboard.press("Escape");
 await expect(loc("#desk-open .note-count")).toBeHidden();
 const remove=await enqueue("Quiero descartar este texto");
 await remove.locator(".queue-del").click();
 await expect(queue).toHaveCount(0);
 await unlink(hold);await done();
 expect(post).toEqual(["input","input","input","input"]);
 expect((await readFile(join(home,"requests.jsonl"),"utf8")).trim().split("\n").length).toBe(1);
 status.checks.push({queue:true,edit:true,failedWithdrawalNoCopy:true,preserveTyped:true,removed:true,agentCalls:1});
 // Local Codex process exits after consuming the image. Never retry by default.
 await writeFile(join(home,"fail-turn"),"1");
 await choose("codex");
 const [p]=await illustrations(page);
 const text="Comprueba los huecos en la pista Norte.";
 await editor.fill(text);await transfer([p]);await expect(tray).toHaveCount(1);
 await editor.press("Enter");
 const result=await find("codex");await expect(board).toHaveAttribute("data-status","error",{timeout:18000});
 expect(await exists(result.images[0].file)).toBe(false);
 await expect(note).toContainText("Recuperar petición");
 await editor.fill(draft);
 await capture("42-Recuperar-si-falla");
 await note.locator(".attachment-action").filter({hasText:"Recuperar"}).click();
 await expect(editor).toHaveValue(text);await expect(tray).toHaveCount(1);
 await expect(loc("#desk-open .note-count")).toHaveText("1");
 await loc("#desk-open").click();await expect(desk).toContainText(draft);
 await page.keyboard.press("Escape");
 await capture("43-Revisar-antes-de-enviar");
 expect(post.length).toBe(5);
 const seen=await page.evaluate(key=>JSON.stringify([globalThis.localStorage,globalThis.sessionStorage]).includes(key),p.data64.slice(100,300));
 expect(seen).toBe(false);
 const storage=join(home,".freevibe");
 const names=await readdir(storage,{recursive:true});
 for(const name of names.filter(n=>/\.(?:json|jsonl|txt|log)$/u.test(n))){
   const contents=await readFile(join(storage,name),"utf8");
   expect(contents.includes(p.data64.slice(120,320))).toBe(false);
   expect(contents.includes(p.name)).toBe(false);
 }
 expect((await readdir(join(home,"tmp"))).some(n=>n.startsWith("fv-input-"))).toBe(false);
 status.checks.push({simulation:true,localExit:true,retainedTextAndImage:true,noRetry:true,privateFileReleased:true,noImageInBrowserStorageOrHistory:true});
}
