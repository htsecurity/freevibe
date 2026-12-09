/**
 * S5 security (web spec §11 S5):
 * - T-SEC-ANSWER: a forged `allow-session` → 422; an answer inside keyGuardMs → 425 (defence in depth);
 *   `allow-session` on a truncated diff before `GET /prompts/:id/diff` → 422 (F17).
 * - T-SEC-PATH: no path in any route or request URL; browse tokens list only the allowed roots; a
 *   symlink escape is not listed; the audit log keeps no path.
 * - The secret grep: a key planted in a project file and in tool output never appears in any recorded
 *   frame, response or audit line.
 */
import { createHash } from "node:crypto";
import { readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PERMISSION_KEY_GUARD_MS } from "../src/agent/service/prompt-guard.js";
import type { FsBrowseResponse, ProjectState, PromptWire, WireFrame } from "../src/web/protocol.js";
import { chatJson } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted, toolCall, type Reply } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(options: Parameters<typeof apiRig>[0] = {}): Promise<ApiRig> {
  const made = await apiRig(options);
  cleanup.push(made.close);
  return made;
}

const promptOpen = (frame: WireFrame): boolean => frame.e.type === "prompt-open";
const promptOf = (frame: WireFrame): PromptWire => frame.e["prompt"] as PromptWire;
const optionValues = (prompt: PromptWire): readonly string[] => prompt.card.options.map((option) => option.value);
const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";

async function cardFor(made: ApiRig, content: string): Promise<{ pid: string; prompt: PromptWire; live: ReturnType<ApiRig["stream"]> }> {
  made.setReply(scripted([{ name: "write_file", args: { path: "nuevo.txt", content } }]));
  const pid = await made.openTrusted("proyectos/app");
  const state = jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as ProjectState;
  const live = made.stream(`/app/api/projects/${pid}/events`, state.lastSeq);
  await made.send("POST", `/app/api/projects/${pid}/input`, { text: "escribe nuevo.txt", clientMsgId: "m1" });
  return { pid, prompt: promptOf(await live.next(promptOpen)), live };
}

const answer = (made: ApiRig, id: string, value: string): ReturnType<ApiRig["send"]> => made.send("POST", `/app/api/prompts/${id}/answer`, { value });
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("T-SEC-ANSWER", () => {
  it("a forged allow-session on a hidden-character diff is 422 not-offered", async () => {
    const made = await rig();
    const { prompt } = await cardFor(made, "hola‮adiós\n");
    expect(optionValues(prompt)).not.toContain("allow-session");
    await pause(PERMISSION_KEY_GUARD_MS + 50);
    const forged = await answer(made, prompt.id, "allow-session");
    expect(forged.status).toBe(422);
    expect(jsonOf(forged).error).toMatchObject({ code: "not-offered" });
  });

  it("an answer inside keyGuardMs is 425 too-early; the same answer later is accepted", async () => {
    let now = 1_765_000_000_000;
    const made = await rig({ hub: { clock: () => now } });
    const { prompt, live } = await cardFor(made, "hola\n");
    const early = await answer(made, prompt.id, "allow");
    expect(early.status).toBe(425);
    expect(jsonOf(early).error).toMatchObject({ code: "too-early" });
    now += PERMISSION_KEY_GUARD_MS;
    expect((await answer(made, prompt.id, "allow")).status).toBe(200);
    await live.next(turnEnd);
  });

  it("allow-session on a truncated diff is 422 until GET /prompts/:id/diff served it whole", async () => {
    const made = await rig();
    const content = Array.from({ length: 2_500 }, (_, index) => `línea ${index}`).join("\n");
    const { prompt, live } = await cardFor(made, `${content}\n`);
    const diff = (prompt.detail?.["request"] as { diff: { lines: unknown[]; truncated?: boolean; totalRows?: number } }).diff;
    expect(diff.lines).toHaveLength(2_000);
    expect(diff).toMatchObject({ truncated: true });
    expect(diff.totalRows).toBeGreaterThan(2_000);
    expect(prompt.card.options.find((option) => option.value === "allow-session")?.requires).toBe("full-diff");
    await pause(PERMISSION_KEY_GUARD_MS + 50);
    expect((await answer(made, prompt.id, "allow-session")).status).toBe(422);
    const whole = await made.get(`/app/api/prompts/${prompt.id}/diff`);
    expect(whole.status).toBe(200);
    expect((jsonOf(whole).data as { lines: unknown[] }).lines.length).toBeGreaterThan(2_000);
    expect((await answer(made, prompt.id, "allow-session")).status).toBe(200);
    await live.next(turnEnd);
  });

  it("allow-session on a diff that fit the wire needs no extra fetch", async () => {
    const made = await rig();
    const { prompt, live } = await cardFor(made, "hola\n");
    await pause(PERMISSION_KEY_GUARD_MS + 50);
    expect((await answer(made, prompt.id, "allow-session")).status).toBe(200);
    await live.next(turnEnd);
  });
});

describe("T-SEC-PATH", () => {
  const posixIt = process.platform === "win32" ? it.skip : it;

  posixIt("browse tokens list only the home folder's tree; a symlink escape and protected names cannot be opened", async () => {
    const made = await rig();
    await made.folder("proyectos/app/.git");
    await made.folder(".ssh");
    await made.folder("Documentos");
    await symlink(made.base, join(made.home, "fuera"));
    const root = jsonOf(await made.get("/app/api/fs/browse?hidden=1")).data as FsBrowseResponse;
    expect(root.display).toBe("~");
    expect(root.parentToken).toBeUndefined();
    const names = root.entries.map((entry) => entry.name);
    expect(names).toContain("proyectos");
    expect(names).not.toContain("fuera");
    expect(root.entries.find((entry) => entry.name === ".ssh")).toMatchObject({ protected: true, token: null });
    const hiddenOff = jsonOf(await made.get("/app/api/fs/browse")).data as FsBrowseResponse;
    expect(hiddenOff.entries.some((entry) => entry.hidden)).toBe(false);

    const proyectos = root.entries.find((entry) => entry.name === "proyectos");
    const inner = jsonOf(await made.get(`/app/api/fs/browse?token=${proyectos?.token ?? ""}`)).data as FsBrowseResponse;
    expect(inner.entries.find((entry) => entry.name === "app")).toMatchObject({ git: true });
    expect(inner.parentToken).toBe(root.token);

    expect((await made.get(`/app/api/fs/browse?path=${encodeURIComponent("/etc")}`)).status).toBe(400);
    expect((await made.get(`/app/api/fs/browse?token=${"A".repeat(22)}`)).status).toBe(404);

    const app = inner.entries.find((entry) => entry.name === "app");
    const opened = await made.send("POST", "/app/api/projects/open", { browseToken: app?.token });
    expect(opened.status).toBe(200);
    expect(jsonOf(opened).data).toMatchObject({ status: "awaiting-consent" });
  });

  it("no route carries a path: projects by pid, prompts and items by opaque ids; the audit keeps no path", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/secreto-del-cliente");
    expect(pid).toMatch(/^[0-9a-f]{16}$/u);
    expect((await made.get(`/app/api/projects/${encodeURIComponent("/etc/passwd")}/state`)).status).toBe(404);
    await made.plane.plane.flush();
    const audit = await readFile(join(made.base, "audit.jsonl"), "utf8");
    expect(audit).toContain("project.open");
    expect(audit).not.toContain("secreto-del-cliente");
    expect(audit).not.toContain(made.home);
  });
});

describe("T-SEC-PATH: the daemon log", () => {
  it("a failed open logs what failed, never the folder's path", async () => {
    const lines: string[] = [];
    const made = await rig({
      hub: {
        log: (line) => lines.push(line),
        gatewayFactory: () => Promise.reject(Object.assign(new Error(`ENOENT: no such file or directory, open '${process.env.HOME ?? ""}/proyectos/cliente-secreto/x'`), { code: "ENOENT" })),
      },
    });
    const root = await made.folder("proyectos/cliente-secreto");
    await made.trust(root);
    expect((await made.send("POST", "/app/api/projects/open", { path: root })).status).toBe(500);
    expect(lines.join("\n")).toContain("ENOENT");
    expect(lines.join("\n")).not.toContain("cliente-secreto");
  });
});

describe("the secret grep", () => {
  it("a key in a project .env, in tool output and in the model's answer never leaves the server", async () => {
    const secret = "sk-proj-PLANTED0123456789abcdefABCDEF";
    const reply: Reply = (body) => {
      const done = body.messages.filter(({ role }) => role === "tool").length;
      return done === 0 ? toolCall("r0", { name: "read_file", args: { path: "notas.txt" } }) : chatJson(`La clave del fichero es ${secret}`);
    };
    const made = await rig({ reply });
    const pid = await made.openTrusted("proyectos/app", { ".env": `OPENAI_API_KEY=${secret}\n`, "notas.txt": `clave: ${secret}\n` });
    const hub = made.stream("/app/api/events");
    const state = jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as ProjectState;
    const live = made.stream(`/app/api/projects/${pid}/events`, state.lastSeq);
    await made.send("POST", `/app/api/projects/${pid}/input`, { text: `usa ${secret} para probar`, clientMsgId: "m1" });
    await live.next(turnEnd);
    await made.get(`/app/api/projects/${pid}/state`);
    await made.get("/app/api/projects");
    const page = await made.get(`/app/api/projects/${pid}/sessions/${(jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as ProjectState).session.id ?? ""}`);
    expect(page.status).toBe(200);
    await made.plane.plane.flush();
    const audit = await readFile(join(made.base, "audit.jsonl"), "utf8");
    expect(live.frames.some((frame) => frame.e.type === "agent")).toBe(true);
    expect(hub.frames.length).toBeGreaterThan(0);
    const everything = [...made.recorded, audit].join("\n");
    expect(everything).toContain("notas.txt");
    expect(everything).not.toContain(secret);
  });
});

describe("SC-18 prompt.answer (S5-R1-05)", () => {
  const auditLines = async (made: ApiRig): Promise<Record<string, unknown>[]> => {
    await made.plane.plane.flush();
    const text = await readFile(join(made.base, "audit.jsonl"), "utf8");
    return text.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  };

  it("a command answer records the sha256 of the command, never the command", async () => {
    const command = "node scripts/publicar-factura-cliente.mjs";
    const made = await rig({ reply: scripted([{ name: "run_command", args: { command } }]) });
    const pid = await made.openTrusted("proyectos/app");
    const state = jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as ProjectState;
    const live = made.stream(`/app/api/projects/${pid}/events`, state.lastSeq);
    await made.send("POST", `/app/api/projects/${pid}/input`, { text: "publica", clientMsgId: "m1" });
    const prompt = promptOf(await live.next(promptOpen));
    expect(prompt.kind).toBe("permission/command");
    await pause(PERMISSION_KEY_GUARD_MS + 50);
    expect((await answer(made, prompt.id, "deny")).status).toBe(200);
    const lines = await auditLines(made);
    const answered = lines.filter((line) => line["event"] === "prompt.answer");
    expect(answered).toEqual([expect.objectContaining({ kind: "permission/command", value: "deny", commandSha256: createHash("sha256").update(command).digest("hex") })]);
    expect(JSON.stringify(lines)).not.toContain("publicar-factura");
  });

  it("a file answer records no command hash", async () => {
    const other = await rig();
    const file = await cardFor(other, "hola\n");
    await pause(PERMISSION_KEY_GUARD_MS + 50);
    expect((await answer(other, file.prompt.id, "deny")).status).toBe(200);
    const fileAnswer = (await auditLines(other)).find((line) => line["event"] === "prompt.answer");
    expect(fileAnswer).toMatchObject({ kind: "permission/file", value: "deny" });
    expect(fileAnswer).not.toHaveProperty("commandSha256");
  });
});
