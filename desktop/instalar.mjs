import {expect} from "@playwright/test";
import {readFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {workspace} from "./sesion.mjs";

export default async function trial(qa){
 const {home,status,capture,page}=qa;
 if(process.env.QA_HOME||!home.includes("Perfil de prueba ")||!process.env.QA_APP?.includes("/qa/Cliente local QA ")||!process.env.QA_TEST_SHA)throw Error("Requires offline clone");
 const loc=s=>page.locator(s);
 const hits=[];
 page.on("request",r=>{
   if(r.url().endsWith("/input")||r.url().endsWith("/direct")&&r.postDataJSON()?.action==="signin")hits.push(1);
 });
 await workspace(qa,"Mi club");
 const text="Enséñame las pistas libres de hoy.";
 await loc("#proj-prompt").fill(text);await loc("#agent-trigger").click();
 await expect(loc("#proj-agent-claude .choice-state")).toHaveAttribute("data-checked","missing");
 await loc("#proj-agent-claude").click();
 const button=loc("#client-setup [data-install-client]");
 const note=loc("#client-setup .install-caption");
 const root=join(home,"Library","Application Support","Freevibe","Clients");
 await button.click();
 await expect(button).toContainText("Cancelar instalación");
 await expect(note).toContainText("Descargando");
 await button.click();
 await expect(note).toContainText("cancelada");
 await expect(readdir(root)).resolves.toEqual([]);
 await button.click();
 await expect(note).toContainText("No se pudo verificar");
 await expect(readdir(root)).resolves.toEqual([]);
 await capture("integridad");
 await button.click();
 await expect(loc("#client-setup")).toHaveAttribute("data-state","signed-out");
 const file=join(root,"claude","current","bin","claude");
 expect(createHash("sha256").update(await readFile(file)).digest("hex")).toBe(process.env.QA_TEST_SHA);
 await expect(readFile(join(home,"checked"),"utf8")).resolves.toBe("status\n");
 await expect(loc("#proj-prompt")).toHaveValue(text);
 await expect(loc("#client-setup").getByRole("button",{name:"Iniciar sesión con Claude"})).toBeVisible();
 await capture("comprobar");
 await loc("#client-setup footer button").click();
 await expect(loc("#proj-prompt")).toHaveValue(text);
 expect(hits.length).toBe(0);
 status.checks.push({installer:"local inert test client, signature check stubbed",realDigest:true,cancel:true,rejectedTampering:true,automaticStatus:true,signInStarted:false,sent:0});
}
