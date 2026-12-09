/** The font route the web shell's styles use (moved from tests/dashboard.test.ts with the old dashboard). */
import { readdir } from "node:fs/promises";
import { request } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dashboardFontsDir, startGateway, type RunningGateway } from "../src/gateway/server.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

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
