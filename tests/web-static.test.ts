/**
 * The shell and the client's static files (web spec §3.2 steps 0, 3.2 and 4, SC-7, SC-8, SC-23, D13, D29):
 * the SC-7 CSP and `no-store` on every response, SRI from the manifest, a per-process path segment so a
 * cache entry planted while freevibe was down never matches (also for nested module imports),
 * `Clear-Site-Data: "cache"` on the per-launch URL, the no-op unregistering worker for any
 * `Service-Worker: script` request, and an allow-list lookup that never joins a request path.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { clientDir, readClientManifest, SHELL_CSP } from "../src/web/static.js";
import { bootPlane, GATEWAY_TOKEN, type PlaneRig } from "./helpers/app-plane.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { rawRequest } from "./helpers/raw-http.js";

let dir: string;
let rigs: PlaneRig[] = [];
let plain: RunningGateway[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-static-"));
});
afterEach(async () => {
  await Promise.all([...rigs.map((rig) => rig.close()), ...plain.map((gateway) => gateway.close())]);
  rigs = [];
  plain = [];
  await rm(dir, { recursive: true, force: true });
});

/** A gateway with the app plane and the real built shell (no template override). */
async function boot(config: Record<string, unknown> = {}): Promise<PlaneRig> {
  const rig = await bootPlane(join(dir, "app-audit.jsonl"), {}, { dashboardHtml: undefined, config: testConfig({ port: 0, ...config }) });
  rigs = [...rigs, rig];
  return rig;
}

async function bootWithoutPlane(): Promise<RunningGateway> {
  const gateway = await startGateway({ catalog: testCatalog({ alpha: "http://127.0.0.1:9", beta: "http://127.0.0.1:9" }), config: testConfig({ port: 0 }), keys: keysFor(), version: "test", log: () => undefined });
  plain = [...plain, gateway];
  return gateway;
}

const tags = (html: string, name: string): string[] => html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];
const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const sri = (bytes: Buffer): string => `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

describe("the shell (GET /)", () => {
  it("is served with the SC-7 CSP and no-store, without the gateway token by default (D13)", async () => {
    const rig = await boot();
    const page = await rawRequest(rig.port, { path: "/" });
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["content-security-policy"]).toBe(SHELL_CSP);
    expect(SHELL_CSP).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; worker-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
    );
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.text).not.toContain(GATEWAY_TOKEN);
    expect(page.text).not.toContain("fv-gateway-token");
    expect(page.text).not.toContain("{{");
    expect(page.headers["clear-site-data"]).toBeUndefined();
  });

  it("names the canonical origin (D29) so the client knows it without a session", async () => {
    const rig = await boot();
    const page = await rawRequest(rig.port, { path: "/" });
    expect(page.text).toContain(`<meta name="fv-app-origin" content="${rig.origin}">`);
  });

  it("has no inline script (T-CSP-1) and SRI plus the per-process path on every script and style (SC-23)", async () => {
    const rig = await boot();
    const page = await rawRequest(rig.port, { path: "/" });
    const scripts = tags(page.text, "script");
    const styles = tags(page.text, "link").filter((tag) => attr(tag, "rel") === "stylesheet");
    expect(scripts.length).toBeGreaterThan(0);
    expect(styles.length).toBeGreaterThan(0);
    expect(page.text).not.toMatch(/<script\b[^>]*>[^<]+<\/script>/i);
    expect(page.text).not.toMatch(/<style\b/i);
    expect(page.text).not.toMatch(/\sstyle="/i);
    expect(page.text).not.toMatch(/\son[a-z]+=/i);
    const prefix = `/app/static/${rig.plane.instanceId}/`;
    for (const tag of [...scripts, ...styles]) {
      const url = attr(tag, "src") ?? attr(tag, "href") ?? "";
      expect(url.startsWith(prefix), url).toBe(true);
      const served = await rawRequest(rig.port, { path: url });
      expect(served.status, url).toBe(200);
      expect(attr(tag, "integrity"), url).toBe(sri(Buffer.from(served.text, "utf8")));
    }
  });

  it("purges the HTTP cache on the per-launch URL only (SC-23 step 3)", async () => {
    const rig = await boot();
    const launch = await rawRequest(rig.port, { path: "/?l=AAAAAAAAAAAAAAAAAAAAAA" });
    expect(launch.status).toBe(200);
    expect(launch.headers["clear-site-data"]).toBe('"cache"');
    const plainPage = await rawRequest(rig.port, { path: "/index.html" });
    expect(plainPage.headers["clear-site-data"]).toBeUndefined();
  });

  it("puts the token back only with the opt-in (D13)", async () => {
    const rig = await boot({ dashboardTokenInPage: true });
    const page = await rawRequest(rig.port, { path: "/" });
    expect(page.text).toContain(`<meta name="fv-gateway-token" content="${GATEWAY_TOKEN}">`);
  });

  it("without the app plane keeps the token in the page and names no app origin", async () => {
    const gateway = await bootWithoutPlane();
    const page = await rawRequest(gateway.port, { path: "/" });
    expect(page.status).toBe(200);
    expect(page.text).toContain('<meta name="fv-gateway-token" content="fv-local-');
    expect(page.text).not.toContain("fv-app-origin");
    expect(page.headers["content-security-policy"]).toBe(SHELL_CSP);
  });

  it("is served on another allowed loopback Host too, while the API there answers 421 (D29)", async () => {
    const rig = await boot();
    const host = { host: `localhost:${rig.port}` };
    expect((await rawRequest(rig.port, { path: "/", headers: host })).status).toBe(200);
    const page = await rawRequest(rig.port, { path: "/", headers: host });
    const script = attr(tags(page.text, "script")[0] ?? "", "src") ?? "";
    expect((await rawRequest(rig.port, { path: script, headers: host })).status).toBe(200);
    expect((await rawRequest(rig.port, { path: "/app/api/meta", headers: host })).status).toBe(421);
  });
});

describe("static files (/app/static/<instance>/<name>)", () => {
  it("serves exactly the manifest's files with their type, CSP and no-store, and HEAD too", async () => {
    const rig = await boot();
    const manifest = await readClientManifest(clientDir());
    const names = Object.keys(manifest.files);
    expect(names).toContain("boot.js");
    expect(names.some((name) => name.startsWith("views/"))).toBe(true);
    expect(names.some((name) => name.endsWith(".css"))).toBe(true);
    for (const name of names) {
      const response = await rawRequest(rig.port, { path: `/app/static/${rig.plane.instanceId}/${name}` });
      expect(response.status, name).toBe(200);
      expect(response.headers["content-type"], name).toBe(name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8");
      expect(response.headers["cache-control"], name).toBe("no-store");
      expect(response.headers["content-security-policy"], name).toBe(SHELL_CSP);
      const bytes = await readFile(join(clientDir(), name));
      expect(manifest.files[name]?.integrity, name).toBe(sri(bytes));
    }
    const head = await rawRequest(rig.port, { method: "HEAD", path: `/app/static/${rig.plane.instanceId}/boot.js` });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
  });

  it("refuses another instance, unknown names, traversal and the server's own modules (SC-8)", async () => {
    const rig = await boot();
    const v = rig.plane.instanceId;
    for (const path of [
      "/app/static/AAAAAAAAAAAAAAAAAAAAAA/boot.js",
      `/app/static/${v}/nope.js`,
      `/app/static/${v}/../plane.js`,
      `/app/static/${v}/%2e%2e/plane.js`,
      `/app/static/${v}/plane.js`,
      `/app/static/${v}/manifest.json`,
      `/app/static/${v}/index.html`,
      `/app/static/${v}/`,
      "/app/static/boot.js",
    ]) {
      expect((await rawRequest(rig.port, { path })).status, path).toBe(404);
    }
    expect((await rawRequest(rig.port, { method: "OPTIONS", path: `/app/static/${v}/boot.js` })).status).toBe(403);
    expect((await rawRequest(rig.port, { method: "POST", path: `/app/static/${v}/boot.js` })).status).toBe(404);
  });

  it("uses one instance id per process for the shell, the static path and app-mint.json", async () => {
    const one = await boot();
    const two = await boot();
    expect(one.plane.instanceId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(one.plane.instanceId).not.toBe(two.plane.instanceId);
    expect((await rawRequest(one.port, { path: "/" })).text).toContain(`/app/static/${one.plane.instanceId}/boot.js`);
  });
});

describe("SC-23 step 0: the worker check", () => {
  it("answers any Service-Worker: script request with the no-op unregistering worker, before the Host check", async () => {
    const rig = await boot();
    for (const [path, host] of [["/sw.js", `127.0.0.1:${rig.port}`], ["/app/api/meta", `127.0.0.1:${rig.port}`], ["/", "evil.example:80"]] as const) {
      const response = await rawRequest(rig.port, { path, headers: { host, "service-worker": "script" } });
      expect(response.status, path).toBe(200);
      expect(response.headers["content-type"], path).toBe("text/javascript; charset=utf-8");
      expect(response.headers["clear-site-data"], path).toBe('"cache"');
      expect(response.headers["cache-control"], path).toBe("no-store");
      expect(response.text).toContain("registration.unregister()");
      expect(response.text).toContain("clients.claim()");
      expect(response.text).toContain("skipWaiting");
    }
  });

  it("does the same without the app plane", async () => {
    const gateway = await bootWithoutPlane();
    const response = await rawRequest(gateway.port, { path: "/worker.js", headers: { "service-worker": "script" } });
    expect(response.headers["clear-site-data"]).toBe('"cache"');
    expect(response.text).toContain("registration.unregister()");
      expect(response.text).toContain("clients.claim()");
  });
});
