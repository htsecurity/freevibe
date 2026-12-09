/**
 * The sandbox switch's rules over HTTP that the first S9 review found open (fix round 1):
 *  - S9a-R1-05: leaving the sandbox and changing its network are activities, like entering: a message
 *    sent meanwhile waits, then runs where the switch left the session (never in the old copy);
 *  - S9a-R1-07 (P58): leaving says "Has vuelto a tu ordenador · modo X" to every client as an info line;
 *  - S9a-R1-08 (SC-15, P7): the app port the sandbox must find closed is the app's own, never one a
 *    request's URL names (an unauthenticated absolute-form request cannot change it);
 *  - S9a-R1-10: exit, apply and reset take an empty body only, like the other routes (400 otherwise).
 * The sandbox is the fake persistent one (no engine, no VM); the model is the scripted mock upstream.
 */
import { connect } from "node:net";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { openPersistentSandbox } from "../src/agent/sandbox/manager.js";
import type { ProjectState } from "../src/web/protocol.js";
import { appHeaders } from "./helpers/app-plane.js";
import { fakePersistentSandbox, type FakePersistentSandbox } from "./helpers/fake-persistent-sandbox.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted, until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A gate a test opens by hand: the switch waits on it inside close() or setNetwork(). */
interface Gate {
  readonly wait: Promise<void>;
  readonly open: () => void;
}
function gate(): Gate {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

interface Rig {
  readonly made: ApiRig;
  readonly sandbox: FakePersistentSandbox;
  readonly pid: string;
  readonly root: string;
}

/** A project whose sandbox close and network change each wait for their gate when one is set. */
async function rig(gates: { close?: Gate; network?: Gate } = {}): Promise<Rig> {
  const sandbox = fakePersistentSandbox();
  cleanup.push(sandbox.cleanup);
  const slow: typeof openPersistentSandbox = async (options) => {
    const opened = await sandbox.open(options);
    if (!opened.ok) return opened;
    return {
      ...opened,
      close: async () => { await gates.close?.wait; await opened.close(); },
      setNetwork: async (mode) => { await gates.network?.wait; return opened.setNetwork(mode); },
    };
  };
  const made = await apiRig({ hub: { openSandbox: slow } });
  cleanup.push(made.close);
  const rel = "proyectos/reglas";
  const pid = await made.openTrusted(rel, { "a.txt": "a\n" });
  return { made, sandbox, pid, root: path.join(made.home, rel) };
}

const route = (r: Rig, name: string): string => `/app/api/projects/${r.pid}/sandbox/${name}`;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function service(r: Rig) {
  const live = r.made.plane.plane.hub.live(r.pid);
  if (live === undefined) throw new Error("the project is not live");
  return live.session.service;
}

async function enterOffline(r: Rig): Promise<void> {
  expect((await r.made.send("POST", route(r, "enter"), { network: "offline" })).status).toBe(202);
  await until(() => service(r).sandbox.current());
  await until(() => (service(r).activity() === undefined ? true : undefined));
}

const idle = (r: Rig): Promise<true> => until(async () => (service(r).activity() === undefined ? true : undefined), 15_000);
const fileIn = (root: string | undefined, name: string): Promise<string> => readFile(path.join(root ?? "/nonexistent", name), "utf8").catch(() => "(absent)");

describe("S9a-R1-05: exit and the network change are activities", () => {
  it("a message sent while the sandbox closes waits, then runs on the host, never in the old copy", async () => {
    const closing = gate();
    const r = await rig({ close: closing });
    await enterOffline(r);
    await service(r).setMode("auto-edit", { id: "test", kind: "web" });
    const copy = r.sandbox.copy();

    const exit = r.made.send("POST", route(r, "exit"), {});
    await until(() => (service(r).activity() === "sandbox-exit" ? true : undefined));
    r.made.setReply(scripted([{ name: "write_file", args: { path: "carrera.txt", content: "escrito\n" } }], "Hecho."));
    const input = await r.made.send("POST", `/app/api/projects/${r.pid}/input`, { text: "escribe carrera.txt", clientMsgId: "exit-race" });
    expect(input.status).toBe(202);
    await pause(200);
    // Nothing ran while the switch held the activity.
    expect(service(r).activity()).toBe("sandbox-exit");
    expect(await fileIn(copy, "carrera.txt")).toBe("(absent)");

    closing.open();
    expect((await exit).status).toBe(200);
    await until(async () => ((await fileIn(r.root, "carrera.txt")) === "escrito\n" ? true : undefined), 15_000);
    await idle(r);
    expect(await fileIn(copy, "carrera.txt")).toBe("(absent)");
  });

  it("a message sent while the network changes waits until the session runs on the new network", async () => {
    const switching = gate();
    const r = await rig({ network: switching });
    await enterOffline(r);
    await service(r).setMode("auto-edit", { id: "test", kind: "web" });
    const copy = r.sandbox.copy();

    const change = r.made.send("PUT", route(r, "network"), { network: "online" });
    await until(() => (service(r).activity() === "sandbox-network" ? true : undefined));
    r.made.setReply(scripted([{ name: "write_file", args: { path: "red.txt", content: "online\n" } }], "Hecho."));
    expect((await r.made.send("POST", `/app/api/projects/${r.pid}/input`, { text: "escribe red.txt", clientMsgId: "net-race" })).status).toBe(202);
    await pause(200);
    expect(service(r).activity()).toBe("sandbox-network");
    expect(await fileIn(copy, "red.txt")).toBe("(absent)");

    switching.open();
    expect((await change).status).toBe(200);
    await until(async () => ((await fileIn(copy, "red.txt")) === "online\n" ? true : undefined), 15_000);
    await idle(r);
    expect(service(r).sandbox.network()).toBe("online");
    expect(await fileIn(r.root, "red.txt")).toBe("(absent)");
  });

  it("exit and the network change are refused (409 busy) while another activity runs", async () => {
    const closing = gate();
    const r = await rig({ close: closing });
    await enterOffline(r);
    const exit = r.made.send("POST", route(r, "exit"), {});
    await until(() => (service(r).activity() === "sandbox-exit" ? true : undefined));
    expect((await r.made.send("PUT", route(r, "network"), { network: "online" })).status).toBe(409);
    closing.open();
    expect((await exit).status).toBe(200);
  });
});

describe("S9a-R1-07 (P58): leaving tells every client", () => {
  it("an info line 'Has vuelto a tu ordenador · modo X' reaches a second subscriber", async () => {
    const r = await rig();
    await enterOffline(r);
    const { lastSeq } = jsonOf(await r.made.get(`/app/api/projects/${r.pid}/state`) as never).data as ProjectState;
    const other = r.made.stream(`/app/api/projects/${r.pid}/events`, lastSeq, await r.made.signInAgain());
    expect((await r.made.send("POST", route(r, "exit"), {})).status).toBe(200);
    const info = await other.next((frame) => frame.e.type === "info" && JSON.stringify(frame.e).includes("Has vuelto"));
    expect(info.e).toMatchObject({ tone: "ok", text: { es: "Has vuelto a tu ordenador · modo Preguntar", en: "Back on your computer · Ask mode" } });
  });
});

describe("S9a-R1-10: exit, apply and reset take an empty body only", () => {
  it("an extra key is 400 before anything changes", async () => {
    const r = await rig();
    await enterOffline(r);
    for (const name of ["exit", "apply", "reset"]) {
      const response = await r.made.send("POST", route(r, name), { surprise: true });
      expect({ name, status: response.status }).toEqual({ name, status: 400 });
    }
    // Nothing moved: the sandbox is still on.
    expect(service(r).sandbox.current()).toBeDefined();
  });
});

function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(text));
    let got = "";
    socket.on("data", (chunk) => {
      got += chunk.toString();
      if (got.includes("\r\n\r\n")) {
        socket.destroy();
        resolve(got);
      }
    });
    socket.on("error", () => resolve(got));
    socket.on("close", () => resolve(got));
  });
}

describe("S9a-R1-08 (SC-15): the app port comes from the app, never from a request", () => {
  it("an unauthenticated absolute-form request during a project open does not change the port the sandbox must find closed", async () => {
    const sandbox = fakePersistentSandbox();
    cleanup.push(sandbox.cleanup);
    const made = await apiRig({ hub: { openSandbox: sandbox.open } });
    cleanup.push(made.close);
    const root = await made.folder("proyectos/puerto", { "a.txt": "a\n" });
    await made.trust(root);
    const body = JSON.stringify({ path: root });
    const headers = { ...appHeaders(made.plane, made.session), host: `127.0.0.1:${made.plane.port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) };
    // The user's open: the headers and part of the body now…
    const open = connect({ host: "127.0.0.1", port: made.plane.port });
    let response = "";
    open.on("data", (chunk) => { response += chunk.toString(); });
    await new Promise<void>((resolve) => open.once("connect", () => resolve()));
    open.write(`POST /app/api/projects/open HTTP/1.1\r\n${Object.entries(headers).map(([key, value]) => `${key}: ${value}`).join("\r\n")}\r\n\r\n${body.slice(0, 5)}`);
    await pause(200);
    // …an absolute-form request from any local process, without a session…
    const poisoned = await raw(made.plane.port, `GET http://127.0.0.1:1/app/api/nothing HTTP/1.1\r\nHost: 127.0.0.1:${made.plane.port}\r\n\r\n`);
    expect(poisoned.split("\r\n")[0]).toContain("404");
    // …then the rest of the user's body.
    open.write(body.slice(5));
    await until(() => (response.includes("\r\n\r\n") && response.includes("pid") ? response : undefined));
    open.destroy();
    const pid = /"pid":"([^"]+)"/u.exec(response)?.[1] ?? "";
    expect((await made.send("POST", `/app/api/projects/${pid}/sandbox/enter`, { network: "offline" })).status).toBe(202);
    await until(() => sandbox.calls()[0]);
    expect(sandbox.calls()[0]?.extraClosedPorts).toEqual([made.plane.port]);
  });
});
