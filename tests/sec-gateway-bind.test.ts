/**
 * T-SEC-BIND (web spec D29, F6): `serve` and `start` bind their port on both 127.0.0.1 and ::1 and refuse
 * to start when either is taken, so no loopback family can be squatted while freevibe runs. The canonical
 * origin `appOrigin(config)` is the bound IP literal, never a host name, and a saved `host: "localhost"`
 * is read as 127.0.0.1 (the file is not rewritten). Embedded gateways bind 127.0.0.1 only.
 */
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serveCommand } from "../src/commands/gateway.js";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { appOrigin, gatewayBaseUrl, loadConfig } from "../src/lib/config.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

let held: Server[] = [];
let gateways: RunningGateway[] = [];

function hold(host: string, port: number): Promise<Server | undefined> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(undefined));
    server.listen({ host, port, exclusive: true }, () => {
      held = [...held, server];
      resolve(server);
    });
  });
}

async function freePort(): Promise<number> {
  const probe = await hold("127.0.0.1", 0);
  if (!probe) throw new Error("no free port");
  const { port } = probe.address() as { port: number };
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  held = held.filter((server) => server !== probe);
  return port;
}

/** Whether this machine can bind ::1 at all (some CI containers have no IPv6 loopback). */
async function ipv6Loopback(): Promise<boolean> {
  const server = await hold("::1", 0);
  if (!server) return false;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  held = held.filter((item) => item !== server);
  return true;
}

function health(host: string, port: number): Promise<number> {
  return new Promise((resolve) => {
    const req = request({ host, port, path: "/health", headers: { host: `127.0.0.1:${port}` } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", () => resolve(0));
    req.end();
  });
}

function boot(port: number, host: "127.0.0.1" | "::1" | "localhost" = "127.0.0.1", bothLoopbacks = true): Promise<RunningGateway> {
  return startGateway({
    catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }),
    config: testConfig({ port, host }),
    keys: {},
    version: "test",
    log: () => undefined,
    dashboardHtml: "<html></html>",
    bothLoopbacks,
  }).then((gateway) => {
    gateways = [...gateways, gateway];
    return gateway;
  });
}

afterEach(async () => {
  await Promise.all(gateways.map((gateway) => gateway.close()));
  await Promise.all(held.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  gateways = [];
  held = [];
});

describe("dual loopback bind (T-SEC-BIND)", () => {
  it("answers on both 127.0.0.1 and ::1", async () => {
    const port = await freePort();
    await boot(port);
    expect(await health("127.0.0.1", port)).toBe(200);
    if (await ipv6Loopback()) expect(await health("::1", port)).toBe(200);
  });

  it("refuses to start, naming the port, when [::1]:<port> is held by another socket", async (context) => {
    if (!(await ipv6Loopback())) context.skip();
    const port = await freePort();
    expect(await hold("::1", port)).toBeDefined();
    await expect(boot(port)).rejects.toMatchObject({ code: "EADDRINUSE", port, address: "::1" });
    expect(await health("127.0.0.1", port)).toBe(0);
  });

  it("refuses to start when 127.0.0.1:<port> is held", async () => {
    const port = await freePort();
    expect(await hold("127.0.0.1", port)).toBeDefined();
    await expect(boot(port)).rejects.toMatchObject({ code: "EADDRINUSE", port });
  });

  it("an embedded gateway (no dual bind) binds 127.0.0.1 only", async () => {
    const gateway = await boot(0, "127.0.0.1", false);
    expect(await health("127.0.0.1", gateway.port)).toBe(200);
    if (await ipv6Loopback()) expect(await health("::1", gateway.port)).toBe(0);
  });
});

describe("the canonical origin (D29)", () => {
  it("is the IP literal; a saved localhost reads as 127.0.0.1", async () => {
    expect(appOrigin({ host: "localhost", port: 4141 })).toBe("http://127.0.0.1:4141");
    expect(appOrigin({ host: "127.0.0.1", port: 4141 })).toBe("http://127.0.0.1:4141");
    expect(appOrigin({ host: "::1", port: 4141 })).toBe("http://[::1]:4141");
    expect(gatewayBaseUrl({ host: "localhost", port: 4141 })).toBe("http://127.0.0.1:4141/v1");
    const port = await freePort();
    const gateway = await boot(port, "localhost");
    expect(gateway.url).toBe(`http://127.0.0.1:${port}`);
    expect(gateway.baseUrl).toBe(`http://127.0.0.1:${port}/v1`);
  });

  it("loading a config with host localhost keeps the file as it is", async () => {
    const saved = process.env.FREEVIBE_HOME;
    const home = await mkdtemp(join(tmpdir(), "fv-bind-home-"));
    process.env.FREEVIBE_HOME = home;
    try {
      const text = `${JSON.stringify({ port: 4141, host: "localhost", token: "fv-local-test-token-0123456789" }, null, 2)}\n`;
      await writeFile(join(home, "config.json"), text, { mode: 0o600 });
      const config = await loadConfig();
      expect(appOrigin(config)).toBe("http://127.0.0.1:4141");
      expect(await readFile(join(home, "config.json"), "utf8")).toBe(text);
    } finally {
      if (saved === undefined) delete process.env.FREEVIBE_HOME;
      else process.env.FREEVIBE_HOME = saved;
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("freevibe serve with ::1 taken", () => {
  let home: string;
  let saved: string | undefined;
  beforeEach(async () => {
    saved = process.env.FREEVIBE_HOME;
    home = await mkdtemp(join(tmpdir(), "fv-serve-bind-"));
    process.env.FREEVIBE_HOME = home;
  });
  afterEach(async () => {
    if (saved === undefined) delete process.env.FREEVIBE_HOME;
    else process.env.FREEVIBE_HOME = saved;
    vi.restoreAllMocks();
    await rm(home, { recursive: true, force: true });
  });

  it("exits 1 and names the taken address and port", async (context) => {
    if (!(await ipv6Loopback())) context.skip();
    const port = await freePort();
    await hold("::1", port);
    await chmod(home, 0o755);
    await writeFile(join(home, "keys.env"), "", { mode: 0o644 });
    await chmod(join(home, "keys.env"), 0o644);
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const code = await serveCommand.run({ args: [], flags: { port: String(port) } });
    vi.restoreAllMocks();
    expect(code).toBe(1);
    expect(written.join("")).toContain(`[::1]:${port}`);
    // F18: the daemon re-tightened the home before it tried to bind.
    if (process.platform !== "win32") { // Windows has no POSIX modes
      expect((await stat(home)).mode & 0o777).toBe(0o700);
      expect((await stat(join(home, "keys.env"))).mode & 0o777).toBe(0o600);
    }
  });
});
