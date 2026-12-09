/**
 * `POST /app/api/projects/:pid/files` (web spec §2.4, P02): the composer's `@` completion runs the TUI's
 * completeFile on the server. The text travels in the body, never the URL (F13); the answer is what to
 * replace and the candidates, protected names marked; nothing outside the project is listed; a chat-only
 * workspace has no files (409); the request is strict; the typed text never reaches the audit.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import type { FileCompleteResponse } from "../src/web/protocol.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<{ made: ApiRig; pid: string }> {
  const made = await apiRig();
  cleanup.push(made.close);
  const pid = await made.openTrusted("proyectos/archivos", { "notas.md": "n\n", ".env": "X=1\n", "docs/guia.md": "g\n", "con espacio.txt": "e\n" });
  return { made, pid };
}

const complete = async (made: ApiRig, pid: string, text: string, cursor = text.length) => made.send("POST", `/app/api/projects/${pid}/files`, { text, cursor });

describe("@ file completion", () => {
  it("lists matching entries with what to replace; protected names are marked", async () => {
    const { made, pid } = await rig();
    const one = jsonOf(await complete(made, pid, "mira @no")).data as FileCompleteResponse;
    expect(one).toEqual({ replace: { from: 5, to: 8 }, items: [{ label: "notas.md", value: "@notas.md", protected: false }] });
    const all = jsonOf(await complete(made, pid, "@")).data as FileCompleteResponse;
    expect(all.items).toEqual(expect.arrayContaining([
      { label: ".env", value: "@.env", protected: true },
      { label: "docs/", value: "@docs/", protected: false },
      { label: "con espacio.txt", value: '@"con espacio.txt"', protected: false },
    ]));
    const nested = jsonOf(await complete(made, pid, "@docs/")).data as FileCompleteResponse;
    expect(nested.items).toEqual([{ label: "docs/guia.md", value: "@docs/guia.md", protected: false }]);
  });

  it("lists nothing outside the project and nothing without an @ word", async () => {
    const { made, pid } = await rig();
    for (const text of ["@../", "@/etc/", "@~/", "sin arroba"]) {
      expect((jsonOf(await complete(made, pid, text)).data as FileCompleteResponse).items).toEqual([]);
    }
  });

  it("is strict, keeps the text out of the URL and the audit, and a chat-only workspace has no files", async () => {
    const { made, pid } = await rig();
    expect((await made.send("POST", `/app/api/projects/${pid}/files`, { text: "@", cursor: 1, extra: true })).status).toBe(400);
    expect((await complete(made, pid, "@", 5)).status).toBe(400);
    expect((await made.get(`/app/api/projects/${pid}/files`)).status).toBeGreaterThanOrEqual(400);
    await complete(made, pid, "@notas-secretas");
    const audit = await readFile(join(made.base, "audit.jsonl"), "utf8").catch(() => "");
    expect(audit).not.toContain("notas-secretas");

    const root = await made.folder("proyectos/otra");
    const waiting = jsonOf(await made.send("POST", "/app/api/projects/open", { path: root, chatOnly: true })).data as { promptId: string };
    const hub = made.stream("/app/api/events");
    await made.send("POST", `/app/api/prompts/${waiting.promptId}/answer`, { value: "trust" });
    const chat = String((await hub.next((frame) => frame.e.type === "project-opened")).e["pid"]);
    expect((await complete(made, chat, "@")).status).toBe(409);
  });
});
