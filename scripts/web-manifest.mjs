/**
 * Assembles the browser client (web spec D14, SC-8, SC-23) after `tsc -p tsconfig.web.json`:
 *   - copies the compiled `web/**.js` from dist/.client-build/web and `web/styles/*.css` to dist/client;
 *   - writes dist/client/manifest.json: every served file with its SRI (sha384), keys sorted, so the
 *     tracked output is deterministic;
 *   - renders dist/client/index.html from web/index.html, replacing each `{{SRI:<name>}}` with that file's
 *     integrity. `{{V}}` (the per-process path segment) and `<!--fv:meta-->` are left for the server.
 * The client lives in dist/client because dist/web already holds the server's src/web modules.
 * Fails when the shell names a file the build did not produce.
 */
import { createHash } from "node:crypto";
import { brandURI, brandVectors } from "./brand.mjs";
import { makePortable } from "./portable/build.mjs";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = join(root, "dist", ".client-build", "web");
const styles = join(root, "web", "styles");
const out = join(root, "dist", "client");

/** Every file under `dir`, as `/`-separated paths relative to `dir`, sorted. */
function walk(dir) {
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...walk(full).map((child) => `${name}/${child}`));
    else found.push(name);
  }
  return found;
}

function integrity(bytes) {
  return `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of walk(built).filter((file) => file.endsWith(".js"))) {
  mkdirSync(dirname(join(out, name)), { recursive: true });
  cpSync(join(built, name), join(out, name));
}
// Only the declared pure modules and imports ship to the browser, under the instance SRI path.
for (const [source, target, imports] of [
  ["direct/image-format.js", "project/image-format.js", []],
  ["arena/challenges.js", "arena/deck.js", []],
  ["guardian/protocol.js", "guardian/protocol.js", []],
  ["guardian/patch.js", "guardian/patch.js", ["./protocol.js"]],
]) {
  const shared = readFileSync(join(built, "..", "src", source), "utf8");
  if (ts.preProcessFile(shared, true, true).importedFiles.some(file => !imports.includes(file.fileName))) {
    throw new Error("Shared browser modules must be self-contained: " + source);
  }
  writeFileSync(join(out, target), shared);
}
mkdirSync(join(out, "styles"), { recursive: true });
for (const name of walk(styles).filter((file) => file.endsWith(".css"))) cpSync(join(styles, name), join(out, "styles", name));

// Use the very same filled outlines for the tiny provider glyph and the large mark.
const glyphModule = join(out,"dom.js");
const glyphCode = readFileSync(glyphModule,"utf8");
const glyphPaths = Array.from(brandVectors.markBlack.matchAll(/<path d="([^"]+)"\s*\/>/gu), match=>match[1]);
if (glyphPaths.length !== 2 || !glyphCode.includes('"{{FV_GLYPH}}"')) throw Error("Missing Freevibe glyph");
writeFileSync(glyphModule, glyphCode.replace('"{{FV_GLYPH}}"',()=>JSON.stringify(glyphPaths.join(" "))));

// A download should behave like the live preview, even without a connection or a Freevibe server.
const brand = brandURI("icon");
const pairedSource = ["math","mini"].map(name=>readFileSync(join(out,"create",name+".js"),"utf8")).join("");
const mini = pairedSource.replace(/^import \{ bills, turn, readMoney \} from "\.\/math\.js";\r?\n/mu,"").replace(/^export function /gmu,"function ").replace(/\r\n/gu,"\n");
const look = readFileSync(join(out,"styles","mini.css"),"utf8").replace(/\r\n/gu,"\n");
if (/\b(?:import|export)\s|<\/script/iu.test(mini) || /<\/style/iu.test(look)) throw new Error("Mini apps need self-contained sources");
const start = mini + '\nmountMini(document.getElementById("app"),JSON.parse(decodeURIComponent(document.querySelector("meta[name=freevibe-app]").content)));';
const hash = (text) => "'sha256-"+createHash("sha256").update(text).digest("base64")+"'";
const policy = "default-src 'none'; script-src "+hash(start)+"; style-src "+hash(look)+"; img-src data:; base-uri 'none'; form-action 'none'";
const place = join(out,"create","files.js");
let creator = readFileSync(place,"utf8");
for (const [name,text] of Object.entries({MINI_RUNTIME:start, MINI_POLICY:policy, MINI_CSS:look, BRAND_MARK:brand})) {
  const marker = '"{{'+name+'}}"';
  if (!creator.includes(marker)) throw new Error("Missing creator marker: "+name);
  creator = creator.replace(marker,()=>JSON.stringify(text));
}
writeFileSync(place,creator);

// The offline challenge and private review summaries always use the same fixed white logo.
// Never read the current page or project to build a shareable image.
const cardPath=join(out,"guardian","card.js");
const cardSource=readFileSync(cardPath,"utf8");
if (!cardSource.includes("{{CARD_WORDMARK}}")) throw new Error("Missing card wordmark");
writeFileSync(cardPath,cardSource.replace("{{CARD_WORDMARK}}",brandURI("white")));

// The static artifact is sealed by the same per-instance SRI map as every other module.
const portableModule = join(out,"portable-file.js");
const placeholder = '"{{PORTABLE_CONTENT}}"';
const portableSource = readFileSync(portableModule,"utf8");
if (!portableSource.includes(placeholder)) throw Error("Missing portable download marker");
const portable = await makePortable(out);
writeFileSync(portableModule, portableSource.replace(placeholder, () => JSON.stringify(portable)));

const files = {};
for (const name of walk(out).filter((file) => file.endsWith(".js") || file.endsWith(".css"))) {
  files[name.split(sep).join("/")] = { integrity: integrity(readFileSync(join(out, name))) };
}
writeFileSync(join(out, "manifest.json"), `${JSON.stringify({ version: 1, files }, null, 2)}\n`);

const template = readFileSync(join(root, "web", "index.html"), "utf8");
const poster = readFileSync(join(root,"web","art","guardian.webp")).toString("base64");
const shell = template.replaceAll("{{BRAND_MARK}}",brand)
  .replaceAll("{{BRAND_SYMBOL}}",brandURI("markBlack"))
  .replace("{{BRAND_LIGHT}}",brandURI("black"))
  .replace("{{BRAND_DARK}}",brandURI("white"))
  .replace("{{GUARDIAN_POSTER}}", "data:image/webp;base64," + poster).replace(/\{\{SRI:([a-z0-9/.-]+)\}\}/g, (_match, name) => {
  const entry = files[name];
  if (entry === undefined) throw new Error(`web/index.html names ${name}, which the build did not produce`);
  return entry.integrity;
});
writeFileSync(join(out, "index.html"), shell);
rmSync(join(root, "dist", ".client-build"), { recursive: true, force: true });
console.log(`web client: ${Object.keys(files).length} files in ${relative(root, out)}`);
