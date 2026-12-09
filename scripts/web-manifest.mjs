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
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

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
mkdirSync(join(out, "styles"), { recursive: true });
for (const name of walk(styles).filter((file) => file.endsWith(".css"))) cpSync(join(styles, name), join(out, "styles", name));

const files = {};
for (const name of walk(out).filter((file) => file.endsWith(".js") || file.endsWith(".css"))) {
  files[name.split(sep).join("/")] = { integrity: integrity(readFileSync(join(out, name))) };
}
writeFileSync(join(out, "manifest.json"), `${JSON.stringify({ version: 1, files }, null, 2)}\n`);

const template = readFileSync(join(root, "web", "index.html"), "utf8");
const shell = template.replace(/\{\{SRI:([a-z0-9/.-]+)\}\}/g, (_match, name) => {
  const entry = files[name];
  if (entry === undefined) throw new Error(`web/index.html names ${name}, which the build did not produce`);
  return entry.integrity;
});
writeFileSync(join(out, "index.html"), shell);
rmSync(join(root, "dist", ".client-build"), { recursive: true, force: true });
console.log(`web client: ${Object.keys(files).length} files in ${relative(root, out)}`);
