import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPinnedFetch, type ResolveAll } from "../src/agent/tools/pinned-fetch.js";

let server: Server;
let port = 0;
const seen: { host?: string; path?: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ host: req.headers.host, path: req.url });
    if (req.url === "/gz") {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(gzipSync("<p>compressed page</p>"));
      return;
    }
    if (req.url === "/moved") {
      res.writeHead(302, { location: "http://127.0.0.1/secret" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("hello from the pinned address");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// A name with no real DNS entry: only our resolver can make it reach the local server.
const HOST = "pinned-test.invalid";
const toLoopback: ResolveAll = async () => [{ address: "127.0.0.1", family: 4 }];
const isPublic = (address: string): boolean => !address.startsWith("127.") && address !== "::1";

describe("createPinnedFetch", () => {
  it("refuses before connecting when the name resolves to a private address", async () => {
    const before = seen.length;
    const pinned = createPinnedFetch(toLoopback, isPublic);
    await expect(pinned(`http://${HOST}:${port}/`)).rejects.toThrow(/private network address/);
    expect(seen.length).toBe(before);
  });

  it("connects to exactly the address its resolver returned (the socket never resolves again)", async () => {
    const pinned = createPinnedFetch(toLoopback, () => true);
    const res = await pinned(`http://${HOST}:${port}/page`, { headers: { "user-agent": "t" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello from the pinned address");
    expect(seen.at(-1)).toEqual({ host: `${HOST}:${port}`, path: "/page" });
  });

  it("asks for compression and returns the decoded body", async () => {
    const pinned = createPinnedFetch(toLoopback, () => true);
    const res = await pinned(`http://${HOST}:${port}/gz`);
    expect(await res.text()).toBe("<p>compressed page</p>");
    expect(res.headers.get("content-encoding")).toBeNull();
  });

  it("returns redirects instead of following them", async () => {
    const pinned = createPinnedFetch(toLoopback, () => true);
    const res = await pinned(`http://${HOST}:${port}/moved`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://127.0.0.1/secret");
    expect(seen.at(-1)?.path).toBe("/moved");
  });

  it("refuses when any of several addresses is private", async () => {
    const mixed: ResolveAll = async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }];
    const pinned = createPinnedFetch(mixed, (a) => !a.startsWith("10."));
    await expect(pinned(`http://${HOST}:${port}/`)).rejects.toThrow(/private network address/);
  });
});
