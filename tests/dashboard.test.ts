import { readFile, readdir } from "node:fs/promises";
import { request } from "node:http";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dashboardFontsDir, dashboardPath, startGateway, type RunningGateway } from "../src/gateway/server.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

let html: string;

beforeAll(async () => {
  html = await readFile(dashboardPath(), "utf8");
});

describe("dashboard HTML", () => {
  it("has the token meta placeholder and nonce placeholders", () => {
    expect(html).toContain('<meta name="freevibe-token" content="{{FREEVIBE_TOKEN}}">');
    expect(html).toContain('<style nonce="{{NONCE}}">');
    expect(html).toContain('<script nonce="{{NONCE}}">');
  });

  it("has no inline style attributes or inline event handlers", () => {
    expect(html).not.toContain('style="');
    expect(html).not.toMatch(/ on[a-z]+=/i);
  });

  it("puts the nonce on every <script> and <style> tag", () => {
    const tags = html.match(/<(script|style)\b[^>]*>/gi) ?? [];
    expect(tags.length).toBeGreaterThanOrEqual(2);
    for (const tag of tags) expect(tag).toContain('nonce="{{NONCE}}"');
  });

  it("loads nothing from other hosts", () => {
    expect(html).not.toMatch(/\b(src|href)="https?:/i);
    expect(html).not.toMatch(/url\(["']?https?:/i);
  });

  it("only references fonts that ship in the fonts folder", async () => {
    const shipped = new Set(await readdir(dashboardFontsDir()));
    const referenced = [...html.matchAll(/\/assets\/fonts\/([^"')]+)/g)].map((match) => match[1]);
    expect(referenced.length).toBeGreaterThan(0);
    for (const name of referenced) expect(shipped.has(name ?? "")).toBe(true);
  });
});

const TOKEN = "fv-local-test-token-0123456789";
let gateway: RunningGateway;

function rawGet(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: gateway.port, path, method: "GET", headers: { host: `127.0.0.1:${gateway.port}`, ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("font route", () => {
  beforeEach(async () => {
    gateway = await startGateway({
      catalog: testCatalog({ alpha: "http://127.0.0.1:9", beta: "http://127.0.0.1:9", gamma: "http://127.0.0.1:9" }),
      config: testConfig({ port: 0, token: TOKEN }),
      keys: {},
      version: "test",
      log: () => undefined,
    });
  });

  afterEach(async () => {
    await gateway?.close();
  });

  it("serves a shipped woff2 with the font type and a day of caching", async () => {
    const name = (await readdir(dashboardFontsDir())).find((file) => file.endsWith(".woff2"));
    expect(name).toBeDefined();
    const response = await rawGet(`/assets/fonts/${name ?? ""}`);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("font/woff2");
    expect(response.headers["cache-control"]).toBe("public, max-age=86400");
    // Every woff2 file starts with the "wOF2" signature.
    expect(response.body.subarray(0, 4).toString("latin1")).toBe("wOF2");
  });

  it("rejects traversal and unknown names with 404", async () => {
    for (const path of [
      "/assets/fonts/..%2f..%2fpackage.json",
      "/assets/fonts/..%2F..%2Fsrc%2Fgateway%2Fserver.ts",
      "/assets/fonts/..%5c..%5cpackage.json",
      "/assets/fonts/OFL.txt",
      "/assets/fonts/nope.woff2",
      "/assets/fonts/",
    ]) {
      const response = await rawGet(path);
      expect(response.status, path).toBe(404);
    }
  });

  it("keeps the Host check in front of fonts", async () => {
    const name = (await readdir(dashboardFontsDir())).find((file) => file.endsWith(".woff2")) ?? "";
    const response = await rawGet(`/assets/fonts/${name}`, { host: `evil.example:${gateway.port}` });
    expect(response.status).toBe(421);
  });
});
