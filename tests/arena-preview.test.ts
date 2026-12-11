import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startPreviewServer, type PreviewServer, type RunRecord } from "../src/arena/index.js";
import { previewSegments } from "../src/arena/preview.js";
import { writeRunRecord } from "../src/arena/store.js";
import { rawRequest } from "./helpers/raw-http.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const RUN = "20261210-120000-abcdef";
const OTHER = "20261210-120001-abcdef";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function record(runId: string, copiesDir: string, copyPath: string): RunRecord {
  return {
    v: 1, runId, createdAt: 1, copiesDir,
    spec: { task: "t", models: ["a/x"], caps: { maxCostUsd: 1, maxCostPerLaneUsd: 1, maxRequests: 40, minutes: 10, checkSeconds: 120 } },
    lanes: [{ lane: 1, model: "a/x", provider: "a", status: "finished", costUsd: 0, promptTokens: 0, completionTokens: 0, requests: 1, elapsedMs: 1, activity: { kind: "done" }, servedBy: [], mismatch: false, copyPath }],
  };
}

/** A saved run whose lane 1 copy holds a page, a nested folder, a hidden file and a link out; plus a secret outside. */
async function setup(): Promise<{ readonly project: TempProject; readonly server: PreviewServer; readonly open: PreviewServer }> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const copies = join(project.base, "arena-copies");
  const lane = join(copies, RUN, "1-a-x");
  await mkdir(join(lane, "sub"), { recursive: true });
  await writeFile(join(lane, "index.html"), "<h1>lane one</h1>");
  await writeFile(join(lane, "app.js"), "console.log(1)");
  await writeFile(join(lane, "sub", "index.html"), "<p>sub</p>");
  await writeFile(join(lane, ".env"), "TOKEN=x");
  await writeFile(join(project.base, "secret.txt"), "outside secret");
  if (process.platform !== "win32") {
    await symlink(join(project.base, "secret.txt"), join(lane, "leak.txt"));
    await symlink(project.base, join(lane, "up"));
  }
  await writeRunRecord(record(RUN, join(copies, RUN), lane));
  const otherLane = join(copies, OTHER, "1-a-x");
  await mkdir(otherLane, { recursive: true });
  await writeFile(join(otherLane, "index.html"), "<h1>other run</h1>");
  await writeRunRecord(record(OTHER, join(copies, OTHER), otherLane));
  const server = await startPreviewServer({ runId: RUN });
  cleanup.push(server.close);
  const open = await startPreviewServer();
  cleanup.push(open.close);
  return { project, server, open };
}

/** `/<token>`: a run's secret first segment on this server, read from its own url(). */
const tokenOf = (server: PreviewServer, runId: string = RUN): string => `/${new URL(server.url(runId, 1)).pathname.split("/")[1] ?? ""}`;

/** GET `path` with the token of the run it names in front (`bare` sends the path as given). */
const get = (server: PreviewServer, path: string, extra: { readonly method?: string; readonly host?: string; readonly bare?: boolean } = {}) =>
  rawRequest(server.port, { path: extra.bare === true ? path : `${tokenOf(server, path.split("/")[1] === OTHER ? OTHER : RUN)}${path}`, ...(extra.method ? { method: extra.method } : {}), ...(extra.host ? { headers: { host: extra.host } } : {}) });

it("serves the lane's files read-only with a sandbox CSP and nosniff", async () => {
  const { server } = await setup();
  const page = await get(server, `/${RUN}/1/`);
  expect(page.status).toBe(200);
  expect(page.text).toBe("<h1>lane one</h1>");
  expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
  expect(page.headers["x-content-type-options"]).toBe("nosniff");
  expect(page.headers["content-security-policy"]).toBe(`sandbox allow-scripts; connect-src http://127.0.0.1:${server.port} http://localhost:${server.port}; form-action 'none'; base-uri 'none'`);
  expect(page.headers["access-control-allow-origin"]).toBe("*");
  expect((await get(server, `/${RUN}/1/app.js`)).headers["content-type"]).toBe("text/javascript; charset=utf-8");
  expect((await get(server, `/${RUN}/1/sub/`)).text).toBe("<p>sub</p>");
  expect(await get(server, `/${RUN}/1/sub`)).toMatchObject({ status: 308, headers: { location: `${tokenOf(server)}/${RUN}/1/sub/` } });
  expect(await get(server, `/${RUN}/1`)).toMatchObject({ status: 308 });
  expect(server.url(RUN, 1, "index.html")).toBe(`http://127.0.0.1:${server.port}${tokenOf(server)}/${RUN}/1/index.html`);
  expect(tokenOf(server)).toMatch(/^\/[A-Za-z0-9_-]{32}$/u);
  expect((await get(server, `/${RUN}/1/index.html`, { method: "HEAD" })).status).toBe(200);
});

it.skipIf(process.platform === "win32")("refuses path traversal, encoded dots and slashes, hidden files and symlinks that leave the copy", async () => {
  const { server } = await setup();
  for (const path of [
    `/${RUN}/1/../../secret.txt`,
    `/${RUN}/1/%2e%2e/%2e%2e/secret.txt`,
    `/${RUN}/1/..%2f..%2fsecret.txt`,
    `/${RUN}/1/%2E%2E%5C%2E%2E%5Csecret.txt`,
    `/${RUN}/1/sub/%2e%2e/%2e%2e/%2e%2e/secret.txt`,
    `/${RUN}/1/.env`,
    `/${RUN}/1/%2eenv`,
    `/${RUN}/1/leak.txt`,
    `/${RUN}/1/up/secret.txt`,
    `/${RUN}/1/index.html%00.js`,
    `/${RUN}/2/index.html`,
    `/${RUN}/01/index.html`,
    `/../${RUN}/1/index.html`,
    `/%2e%2e/${RUN}/1/index.html`,
    "/etc/passwd",
    `/${RUN}/1/C:%5Cwindows`,
  ]) {
    const response = await get(server, path);
    expect([400, 404], path).toContain(response.status);
    expect(response.text, path).not.toContain("outside secret");
  }
});

it("serves only with its own token, only the run it was started for, only GET/HEAD, only to its own Host", async () => {
  const { server, open } = await setup();
  expect((await get(server, `/${RUN}/1/`, { bare: true })).status).toBe(404);
  expect((await get(server, `${tokenOf(open)}/${RUN}/1/`, { bare: true })).status).toBe(404);
  expect((await get(server, `/${OTHER}/1/`)).status).toBe(404);
  expect((await get(open, `/${OTHER}/1/`)).text).toBe("<h1>other run</h1>");
  // One run's token never opens another run, even on the server that serves both.
  expect((await get(open, `${tokenOf(open, RUN)}/${OTHER}/1/`, { bare: true })).status).toBe(404);
  expect(tokenOf(open, RUN)).not.toBe(tokenOf(open, OTHER));
  expect((await get(server, `/${RUN}/1/`, { method: "POST" })).status).toBe(405);
  expect((await get(server, `/${RUN}/1/`, { host: "evil.example" })).status).toBe(421);
  expect((await get(server, `/${RUN}/1/`, { host: `localhost:${server.port}` })).status).toBe(200);
  await expect(startPreviewServer({ runId: "../x" })).rejects.toThrow();
});

it("previewSegments decodes once and rejects anything ambiguous", () => {
  expect(previewSegments("/a/b/c.html?x=1")).toEqual(["a", "b", "c.html"]);
  expect(previewSegments("/a/b/")).toEqual(["a", "b"]);
  expect(previewSegments("/a//b")).toBeUndefined();
  expect(previewSegments("/a/%2e%2e")).toBeUndefined();
  expect(previewSegments("/a/%2fetc")).toBeUndefined();
  expect(previewSegments("/a/%E0%A4%A")).toBeUndefined();
  expect(previewSegments("a/b")).toBeUndefined();
});
