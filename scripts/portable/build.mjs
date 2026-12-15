/** Compile only static browser code. No session, project or user input reaches this artifact. */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { brandURI } from "../brand.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const read = (dir, name) => readFileSync(resolve(dir, name), "utf8").replace(/\r\n?/ug, "\n");
const hash = (s) => "'sha256-" + createHash("sha256").update(s).digest("base64") + "'";

export async function makePortable(client) {
  const input = resolve(client, "offline-freevibe.js");
  // These adapters have no credentials, network implementation, project state or storage.
  const substitutions = new Map([
    ["storage.js", "export const sessionGet=()=>null,sessionSet=()=>false;"],
    ["api.js", "export const hasAppSession=()=>false,onSessionLost=()=>{},planePost=()=>{throw Error('Offline')};"],
    ["i18n.js", "export const lang=()=>document.documentElement.lang;"],
    ["project/pair-ui.js", "export const tr=(es,en)=>document.documentElement.lang==='es'?es:en;"],
    ["direct/clients.js", "export const connections=()=>({}),clientLabel=()=>'';"],
    ["direct/cards.js", "export const link=()=>null,copy=()=>null;"],
    ["direct/panel.js", read(client,"direct/panel.js").replaceAll("/app/api/panel","offline")],
  ]);
  const bundle = await rolldown({
    input,
    plugins: [{
      name: "freevibe-portable",
      resolveId(id) { return id === input ? id : null; },
      load(id) {
        if (id === input) return read(here,"shell.js");
        const path = relative(client,id).split(sep).join("/");
        if (path.startsWith("../") || path === "portable-file.js") throw Error("Unexpected offline module: " + path);
        return substitutions.get(path) ?? null;
      },
    }],
  });
  let output;
  try {
    ({output} = await bundle.generate({format:"iife",minify:true}));
  } finally { await bundle.close(); }
  assert.ok(output.length === 1 && output[0].type === "chunk");
  const js = output[0].code.replace(/<\/script/giu, "<\\/script");
  assert.doesNotMatch(js, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\/app\/api|localStorage|sessionStorage|innerHTML|\beval\(/iu);

  const css = [
    "/* Embedded font licenses\n" + read(root,"assets/dashboard/fonts/OFL.txt").replaceAll("*/","* /") + "\n*/",
    ...["tokens","guard-lab","mini","creator","usage"].map(k => read(client,"styles/"+k+".css")),
    read(here,"shell.css"),
  ].join("\n").replace(/\/assets\/fonts\/([\w-]+\.woff2)/gu, (_,name) =>
    "data:font/woff2;base64," + readFileSync(resolve(root,"assets/dashboard/fonts",name)).toString("base64"));
  const policy = "default-src 'none'; script-src "+hash(js)+"; style-src "+hash(css)+
    "; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const values = {POLICY:policy, ICON:brandURI("icon"), LOGO:brandURI("white"), STYLE:css, SCRIPT:js};
  const result = read(here,"shell.html").replace(/\{\{([A-Z]+)\}\}/g, (_,name) => {
    assert.ok(values[name]);
    return values[name];
  });
  assert.doesNotMatch(result, /\{\{[A-Z_]+\}\}/u);
  assert.ok(Buffer.byteLength(result) < 350_000, "The portable file should stay small enough to share.");
  return result;
}
