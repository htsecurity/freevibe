import { execFileSync, spawnSync } from "node:child_process";
import { appendFile, chmod, link, lstat, open, lutimes, readFile, readdir, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSecretSet } from "../src/agent/fs/secret-set.js";
import {
  INTERRUPTED_RESULT,
  MAX_SESSION_BYTES,
  MAX_SESSION_LINES,
  SESSION_RETENTION_DAYS,
  SESSION_RETENTION_MS,
  answerUnanswered,
  createSessionStore,
  isSessionId,
  newSessionId,
  projectRootHash,
  type SessionStore,
} from "../src/agent/session-store.js";
import type * as SessionStoreModule from "../src/agent/session-store.js";
import type { HistoryEntry, Redactor } from "../src/agent/types.js";
import type * as FsModule from "node:fs";
import type * as FsPromisesModule from "node:fs/promises";
import { freevibePaths } from "../src/lib/paths.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const isWin = process.platform === "win32";
const DAY_MS = 24 * 60 * 60 * 1_000;
const NEWLINE = 0x0a;
/** Set in the child vitest that runs the heap-bounded case (see "damaged files"). */
const HEAP_CHILD_ENV = "FV_SESSIONS_HEAP_CHILD";
const HEAP_CHILD = process.env[HEAP_CHILD_ENV] === "1";
const HEAP_LIMIT_MB = 256;
const HEAP_CASE = "lists and loads a 48 MB same-project file of empty lines without exhausting the heap";

const plain: Pick<Redactor, "redact"> = { redact: (text) => text };

const user = (text: string): HistoryEntry => ({ role: "user", text });
const assistant = (text: string, calls: readonly { id: string; name: string; args: string }[] = []): HistoryEntry => ({
  role: "assistant",
  text,
  toolCalls: calls,
  origin: { provider: "kilo", model: "auto", served: "kilo/served-model" },
});
const tool = (callId: string, content: string): HistoryEntry => ({ role: "tool", callId, name: "read_file", content });

const sessionFile = (id: string): string => join(freevibePaths().sessions, `${id}.jsonl`);
const metaLine = (id: string, root: string): string =>
  `${JSON.stringify({ type: "meta", v: 1, id, projectRoot: root, rootHash: projectRootHash(root), createdAt: 1 })}\n`;
const rawLines = async (id: string): Promise<string[]> => (await readFile(sessionFile(id), "utf8")).split("\n").filter((line) => line.length > 0);

let project: TempProject;
let store: SessionStore;

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
  store = createSessionStore({ redactor: plain });
});

afterEach(async () => {
  await project.cleanup();
});

describe("round trip", () => {
  it("writes history entries and turn records as JSONL and reads them back unchanged", async () => {
    const writer = store.start(project.root);
    const entries: HistoryEntry[] = [
      user("Añade un test para slugify"),
      {
        role: "assistant",
        text: "",
        toolCalls: [{ id: "fv0000001", name: "read_file", args: '{"path":"src/a.ts"}' }],
        origin: { provider: "gemini", model: "gemini-x" },
        vendor: { extra_content: { google: { thought_signature: "abc" } }, reasoning_details: [{ type: "x", text: "y" }] },
      },
      tool("fv0000001", "1: export const a = 1;"),
      assistant("Hecho."),
    ];
    for (const entry of entries) await writer.append(entry);
    await writer.recordTurn({ requests: 3, byProvider: { gemini: 2, kilo: 1 }, stoppedBy: "done" });
    await writer.flush();

    const lines = await rawLines(writer.id);
    expect(lines).toHaveLength(6); // meta + 4 entries + turn
    for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow();

    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual(entries);
    expect(loaded.session.projectRoot).toBe(project.root);
    expect(loaded.session.requests).toBe(3);
    expect(loaded.session.skippedLines).toBe(0);
    expect(loaded.session.truncatedTail).toBe(false);
    expect(loaded.session.unansweredCallIds).toEqual([]);
  });

  it("writes no file until the first entry, so an empty session leaves nothing behind", async () => {
    const writer = store.start(project.root);
    await writer.flush();
    await expect(stat(sessionFile(writer.id))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the order of appends that were not awaited one by one", async () => {
    const writer = store.start(project.root);
    const pending = Array.from({ length: 50 }, (_, i) => writer.append(user(`m${i}`)));
    await Promise.all(pending);
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries.map((entry) => (entry.role === "user" ? entry.text : ""))).toEqual(
      Array.from({ length: 50 }, (_, i) => `m${i}`),
    );
  });

  it("refuses to start a session over an existing file", async () => {
    const first = store.start(project.root);
    await first.append(user("one"));
    const second = store.start(project.root, first.id);
    await expect(second.append(user("two"))).rejects.toThrow();
    // A writer that did not create the file never falls back to appending to it.
    await expect(second.append(user("three"))).rejects.toThrow();
    const loaded = await store.load(first.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("one")]);
  });

  it("a writer whose first write failed after creating the file writes the meta with its next record", async () => {
    const probe = await open(join(project.base, "probe"), "w");
    const handleProto = Object.getPrototypeOf(probe) as { write: (...args: unknown[]) => Promise<unknown> };
    await probe.close();
    const noSpace = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    const spy = vi.spyOn(handleProto, "write").mockRejectedValueOnce(noSpace);
    const writer = store.start(project.root);
    try {
      await expect(writer.append(user("first"))).rejects.toThrow("ENOSPC");
    } finally {
      spy.mockRestore();
    }
    await writer.append(user("second"));
    await writer.append(user("third"));
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("second"), user("third")]);
  });

  it("a record that fails to serialize leaves nothing on disk and later appends still work", async () => {
    let failing = true;
    const throwing = createSessionStore({
      redactor: {
        redact: (text) => {
          if (failing && text.includes("BOOM")) throw new Error("redactor failed");
          return text;
        },
      },
    });
    const writer = throwing.start(project.root);
    await expect(writer.append(user("BOOM"))).rejects.toThrow("redactor failed");
    await expect(stat(sessionFile(writer.id))).rejects.toMatchObject({ code: "ENOENT" });
    failing = false;
    await writer.append(user("after"));
    await writer.append(user("BOOM again"));
    const loaded = await throwing.load(writer.id);
    expect(loaded.ok && loaded.session.entries).toEqual([user("after"), user("BOOM again")]);
  });
});

describe("file modes", () => {
  it.skipIf(isWin)("creates the folder 0700 and the file 0600", async () => {
    const writer = store.start(project.root);
    await writer.append(user("hola"));
    expect((await stat(freevibePaths().sessions)).mode & 0o777).toBe(0o700);
    expect((await stat(freevibePaths().home)).mode & 0o777).toBe(0o700);
    expect((await stat(sessionFile(writer.id))).mode & 0o777).toBe(0o600);
  });

  it.skipIf(isWin)("narrows a session file that was left wider to 0600 on the next append", async () => {
    const writer = store.start(project.root);
    await writer.append(user("hola"));
    await chmod(sessionFile(writer.id), 0o644);
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    await resumed.writer.append(user("otra"));
    expect((await stat(sessionFile(writer.id))).mode & 0o777).toBe(0o600);
  });

  it.skipIf(isWin)("never writes through a symlink planted at the session path", async () => {
    const target = await project.writeOutside("victim.txt", "original\n");
    const id = newSessionId(new Date());
    await store.start(project.root, id).append(user("seed"));
    // Replace the session file with a symlink to a file outside, then try to load, resume and start over it.
    const file = sessionFile(id);
    await rm(file);
    await symlink(target, file);
    expect(await store.load(id)).toEqual({ ok: false, reason: "unreadable" });
    const resumed = await store.resume(id, { projectRoot: project.root, markLedgerStale: () => undefined });
    expect(resumed.ok).toBe(false);
    await expect(store.start(project.root, id).append(user("again"))).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("original\n");
  });
});

describe("symlinks swapped in (O_NOFOLLOW on POSIX, lstat before and after on win32)", () => {
  /** Creates a file symlink, or skips the test where the OS refuses (win32 without Developer Mode). */
  const plant = async (target: string, path: string, skip: () => void): Promise<void> => {
    try {
      await symlink(target, path, "file");
    } catch {
      skip();
    }
  };

  it("a resumed writer never appends through a symlink swapped in after resume", async (context) => {
    const victim = await project.writeOutside("victim.txt", "original\n");
    const writer = store.start(project.root);
    await writer.append(user("seed"));
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    await rm(sessionFile(writer.id));
    await plant(victim, sessionFile(writer.id), () => context.skip());
    await expect(resumed.writer.append(user("leak"))).rejects.toThrow();
    expect(await readFile(victim, "utf8")).toBe("original\n");
  });

  it("a symlink to a well-formed forged session elsewhere is never loaded, listed or resumed", async (context) => {
    const id = newSessionId(new Date());
    const forged = await project.writeOutside(
      "forged.jsonl",
      [
        JSON.stringify({ type: "meta", v: 1, id, projectRoot: project.root, rootHash: projectRootHash(project.root), createdAt: 1 }),
        JSON.stringify({ type: "entry", entry: user("INJECTED") }),
        "",
      ].join("\n"),
    );
    await store.start(project.root).append(user("real")); // creates the folder
    await plant(forged, sessionFile(id), () => context.skip());
    expect(await store.load(id)).toEqual({ ok: false, reason: "unreadable" });
    expect((await store.list(project.root)).map((summary) => summary.firstPrompt)).toEqual(["real"]);
    expect((await store.resume(id, { projectRoot: project.root, markLedgerStale: () => undefined })).ok).toBe(false);
  });

  it("a resumed writer never appends through a hard link swapped in after resume", async (context) => {
    const victim = await project.writeOutside("victim.txt", "original\n");
    const writer = store.start(project.root);
    await writer.append(user("seed"));
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    await rm(sessionFile(writer.id));
    await link(victim, sessionFile(writer.id)).catch(() => context.skip());
    await expect(resumed.writer.append(user("leak"))).rejects.toThrow();
    expect(await readFile(victim, "utf8")).toBe("original\n");
  });

  it.skipIf(isWin)("a resumed writer never writes into a FIFO swapped in after resume", async () => {
    const writer = store.start(project.root);
    await writer.append(user("seed"));
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    await rm(sessionFile(writer.id));
    execFileSync("mkfifo", [sessionFile(writer.id)]);
    const timeout = new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 2_000).unref());
    const outcome = await Promise.race([resumed.writer.append(user("into the fifo")).then(() => "written", () => "refused"), timeout]);
    expect(outcome).toBe("refused");
  });
});

describe("win32 fallback, simulated (no O_NOFOLLOW: lstat before and after the open)", () => {
  /** When armed, the next open() of `file` swaps a symlink to `target` in, opens, and swaps the file back. */
  const swap: { armed?: { readonly file: string; readonly target: string } } = {};
  let sim: typeof SessionStoreModule;
  let simStore: SessionStore;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("node:fs", async (importOriginal) => {
      const real = await importOriginal<typeof FsModule>();
      const constants = { ...real.constants, O_NOFOLLOW: undefined, O_NONBLOCK: undefined };
      return { ...real, constants, default: { ...real, constants } };
    });
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const real = await importOriginal<typeof FsPromisesModule>();
      const swapped: typeof real.open = async (path, flags, mode) => {
        const armed = swap.armed;
        if (armed === undefined || String(path) !== armed.file) return real.open(path, flags, mode);
        swap.armed = undefined;
        await real.rename(armed.file, `${armed.file}.aside`);
        await real.symlink(armed.target, armed.file, "file");
        try {
          return await real.open(path, flags, mode);
        } finally {
          await real.rm(armed.file);
          await real.rename(`${armed.file}.aside`, armed.file);
        }
      };
      return { ...real, open: swapped, default: { ...real, open: swapped } };
    });
    sim = await import("../src/agent/session-store.js");
    simStore = sim.createSessionStore({ redactor: plain });
  });

  afterEach(() => {
    swap.armed = undefined;
    vi.doUnmock("node:fs");
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
  });

  /** Skips where the OS refuses a file symlink (win32 without Developer Mode). */
  const canSymlink = async (): Promise<boolean> => {
    const probe = join(project.base, "symlink-probe");
    return symlink(project.root, probe, "file").then(
      () => true,
      () => false,
    );
  };

  it("still writes, resumes and reads sessions", async () => {
    const writer = simStore.start(project.root);
    await writer.append(user("uno"));
    const resumed = await simStore.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    await resumed.writer.append(user("dos"));
    const loaded = await simStore.load(writer.id);
    expect(loaded.ok && loaded.session.entries).toEqual([user("uno"), user("dos")]);
  });

  it("refuses an append when a symlink is swapped in for the open and back out before the second lstat", async (context) => {
    if (!(await canSymlink())) context.skip();
    const victim = await project.writeOutside("victim.txt", "original\n");
    const writer = simStore.start(project.root);
    await writer.append(user("seed"));
    const resumed = await simStore.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    swap.armed = { file: sessionFile(writer.id), target: victim };
    await expect(resumed.writer.append(user("LEAKED-RECORD"))).rejects.toThrow();
    expect(await readFile(victim, "utf8")).toBe("original\n");
  });

  it("never loads a forged session swapped in for the open and back out", async (context) => {
    if (!(await canSymlink())) context.skip();
    const real = simStore.start(project.root);
    await real.append(user("real"));
    const forged = await project.writeOutside("forged.jsonl", metaLine(real.id, project.root) + JSON.stringify({ type: "entry", entry: user("INJECTED") }) + "\n");
    swap.armed = { file: sessionFile(real.id), target: forged };
    expect(await simStore.load(real.id)).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("redaction (global secret set, before anything is written)", () => {
  it("leaves no literal or pattern secret in the file bytes, in any field", async () => {
    const literal = "LiteralSecretValue12345";
    const skKey = "sk-abcdefghijklmnopqrstuvwxyz012345";
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAx7\nabc123\n-----END RSA PRIVATE KEY-----";
    const secrets = createSecretSet({ projectRoot: project.root, globalSecrets: [literal] });
    const redacting = createSessionStore({ redactor: secrets });
    const writer = redacting.start(project.root);
    await writer.append(user(`usa la clave ${literal} y ${skKey}`));
    await writer.append({
      role: "assistant",
      text: `te paso ${skKey}`,
      toolCalls: [{ id: "fv0000001", name: "write_file", args: JSON.stringify({ path: "k.txt", content: literal }) }],
      origin: { provider: "kilo", model: "auto" },
      vendor: { extra_content: { nested: [`x ${literal} y`], [literal]: 1 } },
    });
    await writer.append(tool("fv0000001", `key file:\n${pem}\nend`));
    await writer.flush();

    const raw = await readFile(sessionFile(writer.id), "utf8");
    expect(raw).not.toContain(literal);
    expect(raw).not.toContain(skKey);
    expect(raw).not.toContain("MIIEowIBAAKCAQEAx7");
    expect(raw).toContain("[redacted]");

    const loaded = await redacting.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toHaveLength(3);
    const summaries = await redacting.list(project.root);
    expect(summaries[0]?.firstPrompt).not.toContain(literal);
  });

  it("redacts a private key inside tool-call args, where its newlines are escaped JSON text", async () => {
    const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAE\nQUJDREVGR0hJSktMTU5PUA==\n-----END OPENSSH PRIVATE KEY-----\n";
    const quoted = 'Quote"And\\BackslashSecret99';
    const secrets = createSecretSet({ projectRoot: project.root, globalSecrets: [quoted] });
    const redacting = createSessionStore({ redactor: secrets });
    const writer = redacting.start(project.root);
    await writer.append(assistant("", [{ id: "fv0000001", name: "write_file", args: JSON.stringify({ path: "id.pem", content: pem }) }]));
    await writer.append(assistant("", [{ id: "fv0000002", name: "write_file", args: JSON.stringify({ path: "k.txt", content: quoted }) }]));
    await writer.flush();

    const raw = await readFile(sessionFile(writer.id), "utf8");
    expect(raw).not.toContain("b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAE");
    expect(raw).not.toContain("QUJDREVGR0hJSktMTU5PUA");
    expect(raw).not.toContain("BackslashSecret99");
    const loaded = await redacting.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    for (const entry of loaded.session.entries) {
      if (entry.role !== "assistant") continue;
      for (const call of entry.toolCalls) expect(() => JSON.parse(call.args) as unknown).not.toThrow();
    }
  });

  it("redacts a secret in the project root of the meta record, and still finds the session by the real root", async () => {
    const literal = "LiteralSecretValue12345";
    const root = join(project.base, `repo-${literal}`);
    const redacting = createSessionStore({ redactor: createSecretSet({ projectRoot: project.root, globalSecrets: [literal] }) });
    const writer = redacting.start(root);
    await writer.append(user("hola"));
    expect(await readFile(sessionFile(writer.id), "utf8")).not.toContain(literal);
    expect((await redacting.list(root)).map((summary) => summary.id)).toEqual([writer.id]);
    const loaded = await redacting.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.projectRoot).not.toContain(literal); // display only
  });

  it("keeps ids that look like secrets readable (the id is never redacted)", async () => {
    const redacting = createSessionStore({ redactor: createSecretSet({ projectRoot: project.root, globalSecrets: [] }) });
    for (const id of ["sk-abcdefghijklmnopqrst", "AKIAABCDEFGHIJKLMNOP", "run-ghp_abcdefghijklmnop12"]) {
      await redacting.start(project.root, id).append(user(`task ${id}`));
      expect((await redacting.load(id)).ok).toBe(true);
      expect((await redacting.resume(id, { projectRoot: project.root, markLedgerStale: () => undefined })).ok).toBe(true);
    }
    expect(await redacting.list(project.root)).toHaveLength(3);
  });

  it("does not match two project roots that redact alike", async () => {
    const redacting = createSessionStore({ redactor: createSecretSet({ projectRoot: project.root, globalSecrets: [] }) });
    const a = join(project.base, "sk-aaaaaaaaaaaaaaaaaaaaaaaa");
    const b = join(project.base, "sk-bbbbbbbbbbbbbbbbbbbbbbbb");
    const writer = redacting.start(a);
    await writer.append(user("project A"));
    expect(await redacting.resume(writer.id, { projectRoot: b, markLedgerStale: () => undefined })).toEqual({ ok: false, reason: "other-project" });
    expect(await redacting.list(b)).toEqual([]);
    expect((await redacting.list(a)).map((summary) => summary.id)).toEqual([writer.id]);
  });

  it("leaves no JSON-escaped secret in duplicate-key or cut-off tool-call args", async () => {
    const literal = "LiteralSecretValue12345";
    const redacting = createSessionStore({ redactor: createSecretSet({ projectRoot: project.root, globalSecrets: [literal] }) });
    const writer = redacting.start(project.root);
    const call = (id: string, args: string): HistoryEntry => ({ role: "assistant", text: "", toolCalls: [{ id, name: "write_file", args }], origin: { provider: "p", model: "m" } });
    await writer.append(call("fv1", '{"path":"a","content":"Lit\\u0065ralSecretValue12345","content":"x"}'));
    await writer.append(call("fv2", '{"path":"a","content":"Lit\\u0065ralSecretValue12345 and more'));
    // A private key cut off by the length limit: its newlines are still JSON escapes.
    await writer.append(call("fv3", '{"path":"id.pem","content":"-----BEGIN OPENSSH PRIVATE KEY-----\\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAE\\n-----END OPENSSH PRIVATE KEY-----\\n'));
    // Args encoded twice (§4.2 parses them once more): the escape sits one level down.
    await writer.append(call("fv4", JSON.stringify('{"path":"a","content":"Lit\\u0065ralSecretValue12345"}')));
    // A JSON string that is not JSON inside is redacted in place, not replaced whole.
    await writer.append(call("fv5", JSON.stringify("keep this LiteralSecretValue12345 text")));
    const raw = await readFile(sessionFile(writer.id), "utf8");
    expect(raw).not.toContain("ralSecretValue12345");
    expect(raw).not.toContain("b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAE");
    const loaded = await redacting.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toHaveLength(5);
    const fv5 = loaded.session.entries[4];
    expect(fv5?.role === "assistant" ? fv5.toolCalls[0]?.args : "").toBe(JSON.stringify("keep this [redacted] text"));
  });

  it("keeps canonical args byte for byte and Unicode, CR, NUL and escapes round-trip", async () => {
    const writer = store.start(project.root);
    const texts = ["ñ á 中文 😀", "a\rb\r\nc", "x\u2028y\u2029z", "nul\u0000end", "lone\uD800x", "\u001b]52;c;ZXZpbA==\u0007esc"];
    for (const text of texts) await writer.append(user(text));
    await writer.append(assistant("", [{ id: "fv1", name: "read_file", args: '{"path":"src/a.ts","offset":12345678901234567890}' }]));
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries.slice(0, texts.length)).toEqual(texts.map(user));
    const last = loaded.session.entries.at(-1);
    expect(last?.role === "assistant" ? last.toolCalls[0]?.args : "").toBe('{"path":"src/a.ts","offset":12345678901234567890}');
  });
});

describe("retention", () => {
  it("keeps sessions 30 days by mtime and deletes only older session files", async () => {
    expect(SESSION_RETENTION_DAYS).toBe(30);
    expect(SESSION_RETENTION_MS).toBe(30 * DAY_MS);
    const now = Date.now();
    const old = store.start(project.root);
    await old.append(user("vieja"));
    const recent = store.start(project.root);
    await recent.append(user("reciente"));
    const ago = (days: number): Date => new Date(now - days * DAY_MS);
    await utimes(sessionFile(old.id), ago(31), ago(31));
    await utimes(sessionFile(recent.id), ago(29), ago(29));
    const stranger = join(freevibePaths().sessions, "notes.txt");
    await writeFile(stranger, "keep me");
    await utimes(stranger, ago(90), ago(90));

    const pruning = createSessionStore({ redactor: plain, now: () => now });
    expect(await pruning.prune()).toEqual({ removed: 1, failed: 0 });
    const left = await readdir(freevibePaths().sessions);
    expect(left.sort()).toEqual([`${recent.id}.jsonl`, "notes.txt"].sort());
  });

  it("never deletes a symlink named like a session, however old", async (context) => {
    const target = await project.writeOutside("old.jsonl", "x\n");
    await store.start(project.root).append(user("make the folder"));
    const link = sessionFile(newSessionId(new Date(0)));
    try {
      await symlink(target, link, "file");
    } catch {
      context.skip();
    }
    const old = new Date(Date.now() - 90 * DAY_MS);
    await utimes(target, old, old);
    await lutimes(link, old, old);
    expect(await store.prune()).toEqual({ removed: 0, failed: 0 });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(target, "utf8")).toBe("x\n");
  });

  // chmod 0500 does not stop root from unlinking.
  it.skipIf(isWin || process.getuid?.() === 0)("counts session files it could not delete", async () => {
    const writer = store.start(project.root);
    await writer.append(user("vieja"));
    const old = new Date(Date.now() - 31 * DAY_MS);
    await utimes(sessionFile(writer.id), old, old);
    await chmod(freevibePaths().sessions, 0o500);
    try {
      expect(await store.prune()).toEqual({ removed: 0, failed: 1 });
    } finally {
      await chmod(freevibePaths().sessions, 0o700);
    }
  });

  it("resuming an old session refreshes its mtime, so a prune elsewhere cannot delete it under the writer", async () => {
    const writer = store.start(project.root);
    await writer.append(user("vieja"));
    const old = new Date(Date.now() - 31 * DAY_MS);
    await utimes(sessionFile(writer.id), old, old);
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    expect(await createSessionStore({ redactor: plain }).prune()).toEqual({ removed: 0, failed: 0 });
    await resumed.writer.append(user("nueva"));
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("vieja"), user("nueva")]);
  });

  it("returns 0 when the sessions folder does not exist yet", async () => {
    expect(await store.prune()).toEqual({ removed: 0, failed: 0 });
  });
});

describe("resume", () => {
  it("marks the file ledger stale exactly once and continues the same file", async () => {
    const writer = store.start(project.root);
    await writer.append(user("primera"));
    await writer.append(assistant("vale"));
    await writer.recordTurn({ requests: 1, byProvider: { kilo: 1 } });

    const markLedgerStale = vi.fn();
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale });
    if (!resumed.ok) throw new Error(resumed.reason);
    expect(markLedgerStale).toHaveBeenCalledTimes(1);
    expect(resumed.session.entries).toEqual([user("primera"), assistant("vale")]);
    expect(resumed.writer.id).toBe(writer.id);

    await resumed.writer.append(user("segunda"));
    await resumed.writer.recordTurn({ requests: 2, byProvider: { kilo: 2 } });
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("primera"), assistant("vale"), user("segunda")]);
    expect(loaded.session.requests).toBe(3);
    expect((await rawLines(writer.id)).filter((line) => line.includes('"meta"'))).toHaveLength(1);
  });

  it("does not touch the ledger when the session is missing, invalid or from another project", async () => {
    const markLedgerStale = vi.fn();
    const writer = store.start(project.root);
    await writer.append(user("x"));
    const missing = await store.resume(newSessionId(new Date()), { projectRoot: project.root, markLedgerStale });
    const invalid = await store.resume("../escape", { projectRoot: project.root, markLedgerStale });
    const other = await store.resume(writer.id, { projectRoot: project.outside, markLedgerStale });
    expect(missing).toEqual({ ok: false, reason: "not-found" });
    expect(invalid).toEqual({ ok: false, reason: "invalid-id" });
    expect(other).toEqual({ ok: false, reason: "other-project" });
    expect(markLedgerStale).not.toHaveBeenCalled();
  });
});

describe("handoff (deterministic resume block)", () => {
  const handoff = {
    objective: "Haz un video de 30 s con el logo",
    files: ["src/app.ts", "src/video.ts"],
    failing: { command: "npm test", error: "Error: expected 1 to be 2" },
    ended: "step-cap",
  };

  it("stores one handoff record per turn and loads the last one", async () => {
    const writer = store.start(project.root);
    await writer.append(user("Haz un video de 30 s con el logo"));
    await writer.recordHandoff({ ...handoff, files: ["src/app.ts"], ended: "done" });
    await writer.recordTurn({ requests: 1, byProvider: { kilo: 1 } });
    await writer.recordHandoff(handoff);
    await writer.flush();

    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.handoff).toEqual({ ...handoff, at: expect.any(Number) as number });
    expect(loaded.session.skippedLines).toBe(0);
    expect(loaded.session.requests).toBe(1);
  });

  it("has no handoff when none was written, and redacts secrets inside it", async () => {
    const secretStore = createSessionStore({ redactor: { redact: (text) => text.replaceAll("hunter2", "[redacted]") } });
    const writer = secretStore.start(project.root);
    await writer.append(user("hola"));
    await writer.flush();
    const empty = await secretStore.load(writer.id);
    if (!empty.ok) throw new Error(empty.reason);
    expect(empty.session.handoff).toBeUndefined();

    await writer.recordHandoff({ ...handoff, failing: { command: "login --pass hunter2", error: "bad hunter2" } });
    await writer.flush();
    expect((await rawLines(writer.id)).join("\n")).not.toContain("hunter2");
    const loaded = await secretStore.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.handoff?.failing).toEqual({ command: "login --pass [redacted]", error: "bad [redacted]" });
  });
});

describe("damaged files", () => {
  it("drops a truncated last line on load and ends it with a newline on resume, so later appends stay valid", async () => {
    const writer = store.start(project.root);
    await writer.append(user("uno"));
    await writer.append(assistant("dos"));
    await appendFile(sessionFile(writer.id), '{"type":"entry","entry":{"role":"user","te');

    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.truncatedTail).toBe(true);
    expect(loaded.session.entries).toEqual([user("uno"), assistant("dos")]);

    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    await resumed.writer.append(user("tres"));

    const again = await store.load(writer.id);
    if (!again.ok) throw new Error(again.reason);
    expect(again.session.entries).toEqual([user("uno"), assistant("dos"), user("tres")]);
    // The fragment is never cut (another writer's bytes could be behind it): it stays as one skipped line.
    expect(again.session.skippedLines).toBe(1);
    expect(again.session.truncatedTail).toBe(false);
    expect((await readFile(sessionFile(writer.id), "utf8")).endsWith("\n")).toBe(true);
  });

  it("terminates a fragment left by another process before its own next record (no resume)", async () => {
    const writer = store.start(project.root);
    await writer.append(user("uno"));
    await appendFile(sessionFile(writer.id), '{"type":"entry","entry":{"role":"user","te');
    await writer.append(user("dos"));
    await writer.append(user("tres"));
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("uno"), user("dos"), user("tres")]);
    expect(loaded.session.skippedLines).toBe(1);
  });

  it("returns the session as it is on disk when resume terminates a complete unterminated record", async () => {
    const writer = store.start(project.root);
    await writer.append(user("uno"));
    await appendFile(sessionFile(writer.id), JSON.stringify({ type: "entry", entry: user("dos") }));
    const resumed = await store.resume(writer.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(resumed.session.entries).toEqual(loaded.session.entries);
    expect(resumed.session.truncatedTail).toBe(false);
  });

  it.skipIf(isWin)("treats a session file over MAX_SESSION_BYTES as unreadable without reading it, in load and list", async () => {
    const good = store.start(project.root);
    await good.append(user("normal"));
    const sparse = async (id: string, root: string): Promise<void> => {
      // Sparse on APFS and ext4; NTFS would allocate the whole length, hence the skip.
      const meta = `${JSON.stringify({ type: "meta", v: 1, id, projectRoot: root, rootHash: projectRootHash(root), createdAt: 1 })}\n`;
      await writeFile(sessionFile(id), meta);
      await truncate(sessionFile(id), MAX_SESSION_BYTES + 1);
      await appendFile(sessionFile(id), "\n");
    };
    const ownHuge = newSessionId(new Date(0));
    const otherHuge = newSessionId(new Date(1_000));
    await sparse(ownHuge, project.root);
    await sparse(otherHuge, project.outside);
    expect(await store.load(ownHuge)).toEqual({ ok: false, reason: "unreadable" });
    expect((await store.list(project.root)).map((summary) => summary.id)).toEqual([good.id]);
    expect((await store.latest(project.root))?.id).toBe(good.id);
  });

  it.skipIf(isWin)("a FIFO named like a session neither hangs nor breaks list and load", async () => {
    const good = store.start(project.root);
    await good.append(user("normal"));
    const fifoId = newSessionId(new Date(0));
    execFileSync("mkfifo", [sessionFile(fifoId)]);
    const timeout = new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 2_000).unref());
    const listed = await Promise.race([store.list(project.root), timeout]);
    expect(listed).not.toBe("hung");
    expect(listed === "hung" ? [] : listed.map((summary) => summary.id)).toEqual([good.id]);
    expect(await Promise.race([store.load(fifoId), timeout])).toEqual({ ok: false, reason: "unreadable" });
  });

  it("caps session files at a size whose worst-case parse fits a default heap", () => {
    // JSON as dense as `[{},{},…]` in vendor data costs about 22 bytes of heap per file byte: a 64 MiB
    // file of it needed 1–1.5 GB of heap (measured), so 512 MiB could abort a default (~4 GB) heap.
    expect(MAX_SESSION_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024);
  });

  it("refuses a file with more than MAX_SESSION_LINES lines, empty ones included", async () => {
    const id = newSessionId(new Date());
    await store.start(project.root).append(user("folder"));
    const head = metaLine(id, project.root) + JSON.stringify({ type: "entry", entry: user("uno") }) + "\n";
    await writeFile(sessionFile(id), Buffer.concat([Buffer.from(head), Buffer.alloc(MAX_SESSION_LINES - 2, NEWLINE)]));
    const atCap = await store.load(id);
    expect(atCap.ok && atCap.session.entries).toEqual([user("uno")]);
    await appendFile(sessionFile(id), "\n");
    expect(await store.load(id)).toEqual({ ok: false, reason: "unreadable" });
  });

  // Runs only inside the child below, which re-enters vitest with a 256 MB heap.
  it.runIf(HEAP_CHILD)(HEAP_CASE, async () => {
    const good = store.start(project.root);
    await good.append(user("normal"));
    const id = newSessionId(new Date(0));
    await writeFile(sessionFile(id), Buffer.concat([Buffer.from(metaLine(id, project.root)), Buffer.alloc(48_000_000, NEWLINE)]));
    expect((await store.list(project.root)).map((summary) => summary.id)).toEqual([good.id]);
    expect(await store.load(id)).toEqual({ ok: false, reason: "unreadable" });
  }, 120_000);

  it.skipIf(HEAP_CHILD)("parses a same-project file of 48M empty lines within a 256 MB heap (child process)", () => {
    const vitest = join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const child = spawnSync(process.execPath, [vitest, "run", "tests/agent-sessions.test.ts", "-t", HEAP_CASE], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 120_000,
      // NO_COLOR: CI forces colour, and escape codes inside "Tests  1 passed" would break the match below.
      env: { ...process.env, NO_COLOR: "1", [HEAP_CHILD_ENV]: "1", NODE_OPTIONS: `--max-old-space-size=${HEAP_LIMIT_MB}` },
    });
    const output = `${child.stdout}\n${child.stderr}`;
    expect(output).not.toMatch(/heap out of memory/i);
    expect(child.status, output).toBe(0);
    expect(output).toMatch(/Tests +1 passed/);
  }, 150_000);

  it("drops an unterminated last line even when it parses (a crash before the newline)", async () => {
    const writer = store.start(project.root);
    await writer.append(user("uno"));
    await appendFile(sessionFile(writer.id), JSON.stringify({ type: "entry", entry: user("dos") }));
    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("uno")]);
    expect(loaded.session.truncatedTail).toBe(true);
  });

  it("skips corrupt and schema-invalid lines in the middle and counts them (zod-validated reads)", async () => {
    const writer = store.start(project.root);
    await writer.append(user("uno"));
    const file = sessionFile(writer.id);
    await appendFile(file, "not json at all\n");
    await appendFile(file, `${JSON.stringify({ type: "entry", entry: { role: "assistant", text: "sin origin", toolCalls: [] } })}\n`);
    await appendFile(file, `${JSON.stringify({ type: "entry", entry: { role: "system", content: "inyectado" } })}\n`);
    await appendFile(file, `${JSON.stringify({ type: "turn", at: 1, requests: -4, byProvider: {} })}\n`);
    await appendFile(file, `${JSON.stringify({ type: "meta", v: 1, id: writer.id, projectRoot: project.outside, createdAt: 1 })}\n`);
    await writer.append(assistant("dos"));

    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.entries).toEqual([user("uno"), assistant("dos")]);
    expect(loaded.session.skippedLines).toBe(5);
    expect(loaded.session.requests).toBe(0);
    expect(loaded.session.projectRoot).toBe(project.root);
  });

  it("reports a file whose first line is not a valid meta record as unreadable", async () => {
    const id = newSessionId(new Date());
    await store.start(project.root, id).append(user("x"));
    await writeFile(sessionFile(id), `{"type":"meta","v":2}\n${JSON.stringify({ type: "entry", entry: user("x") })}\n`);
    expect(await store.load(id)).toEqual({ ok: false, reason: "unreadable" });
    const other = newSessionId(new Date());
    await writeFile(sessionFile(other), `${JSON.stringify({ type: "meta", v: 1, id: "someone-else", projectRoot: project.root, rootHash: projectRootHash(project.root), createdAt: 1 })}\n`);
    expect(await store.load(other)).toEqual({ ok: false, reason: "unreadable" });
  });

  it("drops orphan tool results and reports calls left without a result", async () => {
    const writer = store.start(project.root);
    await writer.append(user("uno"));
    await writer.append(assistant("", [{ id: "fvA", name: "read_file", args: "{}" }, { id: "fvB", name: "grep", args: "{}" }]));
    await writer.append(tool("fvA", "ok"));
    await writer.append(tool("fvZ", "orphan"));
    await writer.append(tool("fvA", "duplicate"));
    await writer.append(user("dos"));
    await writer.append(assistant("", [{ id: "fvC", name: "read_file", args: "{}" }]));

    const loaded = await store.load(writer.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.unansweredCallIds).toEqual(["fvB", "fvC"]);
    expect(loaded.session.entries.filter((entry) => entry.role === "tool")).toEqual([tool("fvA", "ok")]);

    const answered = answerUnanswered(loaded.session.entries, INTERRUPTED_RESULT);
    expect(answered.map((entry) => (entry.role === "tool" ? `${entry.callId}:${entry.content}` : entry.role))).toEqual([
      "user",
      "assistant",
      "fvA:ok",
      `fvB:${INTERRUPTED_RESULT}`,
      "user",
      "assistant",
      `fvC:${INTERRUPTED_RESULT}`,
    ]);
    expect(answered.find((entry) => entry.role === "tool" && entry.callId === "fvB")).toMatchObject({ name: "grep" });
    expect(loaded.session.entries).toHaveLength(5); // the input is not changed (2 orphans already dropped)
  });

  it("pairs a step of many tool calls in linear time on load", async () => {
    const calls = 40_000; // quadratic pairing took about 25 s here
    const id = newSessionId(new Date());
    await store.start(project.root).append(user("folder"));
    const call = (i: number): { id: string; name: string; args: string } => ({ id: `c${i}`, name: "read_file", args: "{}" });
    const lines = [
      JSON.stringify({ type: "entry", entry: assistant("", Array.from({ length: calls }, (_, i) => call(i))) }),
      ...Array.from({ length: calls - 1 }, (_, i) => JSON.stringify({ type: "entry", entry: tool(`c${i}`, "ok") })),
    ];
    await writeFile(sessionFile(id), `${metaLine(id, project.root)}${lines.join("\n")}\n`);
    const started = performance.now();
    const loaded = await store.load(id);
    expect(performance.now() - started).toBeLessThan(5_000);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.unansweredCallIds).toEqual([`c${calls - 1}`]);
  }, 60_000);

  it("answers the calls of a step of many tool calls in linear time", () => {
    const calls = 100_000; // a filter per result is about 5e9 comparisons here
    const step: HistoryEntry[] = [
      assistant("", Array.from({ length: calls }, (_, i) => ({ id: `c${i}`, name: "read_file", args: "{}" }))),
      ...Array.from({ length: calls - 1 }, (_, i) => tool(`c${i}`, "ok")),
    ];
    const started = performance.now();
    const answered = answerUnanswered(step, INTERRUPTED_RESULT);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(answered).toHaveLength(calls + 1);
    expect(answered.at(-1)).toEqual(tool(`c${calls - 1}`, INTERRUPTED_RESULT));
  }, 60_000);
});

describe("concurrent writers", () => {
  it("two writers on the same session interleave whole lines only", async () => {
    const first = store.start(project.root);
    await first.append(user("seed"));
    const resumed = await store.resume(first.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    const second = resumed.writer;
    const big = "x".repeat(20_000);
    const per = 300;
    const writes = Array.from({ length: per }, (_, i) => [
      first.append(user(`a${i} ${big}`)),
      second.append(tool(`fv${i}`, `b${i} ${big}`)),
    ]).flat();
    await Promise.all(writes);
    await Promise.all([first.flush(), second.flush()]);

    const lines = await rawLines(first.id);
    expect(lines).toHaveLength(1 + 1 + 2 * per);
    for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow();
    const loaded = await store.load(first.id);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.skippedLines).toBe(0);
    const firsts = loaded.session.entries.filter((entry) => entry.role === "user").map((entry) => (entry.role === "user" ? entry.text.split(" ")[0] : ""));
    expect(firsts).toEqual(["seed", ...Array.from({ length: per }, (_, i) => `a${i}`)]);
  });

  it("records larger than one write chunk (a 1 MB write_file) still land as whole lines", async () => {
    const first = store.start(project.root);
    await first.append(user("seed"));
    const resumed = await store.resume(first.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(resumed.reason);
    const huge = (tag: string): string => `${tag}${"y".repeat(1_500_000)}`;
    const per = 6;
    await Promise.all(
      Array.from({ length: per }, (_, i) => [
        first.append(assistant("", [{ id: `fvA${i}`, name: "write_file", args: JSON.stringify({ path: "a", content: huge(`a${i}`) }) }])),
        resumed.writer.append(tool(`fvB${i}`, huge(`b${i}`))),
      ]).flat(),
    );
    const lines = await rawLines(first.id);
    expect(lines).toHaveLength(2 + 2 * per);
    for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow();
  });

  it("two sessions in the same folder write separate files", async () => {
    const a = store.start(project.root);
    const b = store.start(project.root);
    expect(a.id).not.toBe(b.id);
    await Promise.all([a.append(user("a")), b.append(user("b"))]);
    expect((await readdir(freevibePaths().sessions)).sort()).toEqual([`${a.id}.jsonl`, `${b.id}.jsonl`].sort());
  });
});

describe("picker and ids", () => {
  it("lists this project's sessions newest first with date, first prompt and request count", async () => {
    const older = store.start(project.root);
    await older.append(user("  primera   tarea\ncon salto  "));
    await older.recordTurn({ requests: 4, byProvider: { kilo: 4 } });
    const elsewhere = store.start(project.outside);
    await elsewhere.append(user("otro proyecto"));
    const newer = store.start(project.root);
    await newer.append(user("x".repeat(300)));
    const now = Date.now();
    await utimes(sessionFile(older.id), new Date(now - DAY_MS), new Date(now - DAY_MS));

    const listed = await store.list(project.root);
    expect(listed.map((summary) => summary.id)).toEqual([newer.id, older.id]);
    expect(listed[1]).toMatchObject({ firstPrompt: "primera tarea con salto", requests: 4 });
    expect(listed[1]?.updatedAt).toBeLessThan(listed[0]?.updatedAt ?? 0);
    expect(listed[0]?.firstPrompt.length).toBeLessThanOrEqual(80);
    expect((await store.latest(project.root))?.id).toBe(newer.id);
    expect(await store.latest(join(project.base, "nowhere"))).toBeUndefined();
  });

  it("lists a session whose meta line is longer than 64 KiB (a very long project root)", async () => {
    const root = join(project.base, "x".repeat(70_000));
    const writer = store.start(root);
    await writer.append(user("long root"));
    expect((await store.list(root)).map((summary) => summary.id)).toEqual([writer.id]);
  });

  it("cuts the first prompt by code point, never inside a surrogate pair", async () => {
    const writer = store.start(project.root);
    await writer.append(user(`${"a".repeat(78)}😀😀😀`));
    const first = (await store.list(project.root))[0]?.firstPrompt ?? "";
    expect(first).toBe(`${"a".repeat(78)}😀…`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(first)).toBe(false);
  });

  it("accepts only ids that cannot leave the sessions folder", () => {
    expect(isSessionId(newSessionId(new Date()))).toBe(true);
    expect(isSessionId("run-01HZX")).toBe(true);
    for (const bad of ["", "../x", "a/b", "a\\b", ".hidden", "x".repeat(65), "a b", "a.jsonl"]) expect(isSessionId(bad)).toBe(false);
    // Windows device names (CON.jsonl opens the console there).
    for (const reserved of ["CON", "con", "PRN", "AUX", "aux", "NUL", "COM1", "com9", "LPT1", "lpt9"]) expect(isSessionId(reserved)).toBe(false);
    for (const fine of ["CONX", "con-1", "COM10", "nulls"]) expect(isSessionId(fine)).toBe(true);
    expect(() => store.start(project.root, "../escape")).toThrow();
  });

  it("returns not-found and invalid-id without touching the disk", async () => {
    expect(await store.load(newSessionId(new Date()))).toEqual({ ok: false, reason: "not-found" });
    expect(await store.load("../../etc/passwd")).toEqual({ ok: false, reason: "invalid-id" });
    expect(await store.list(project.root)).toEqual([]);
  });
});
