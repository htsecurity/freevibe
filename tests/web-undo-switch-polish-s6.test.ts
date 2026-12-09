/**
 * S6-R3-04: a refused conversation switch (a resume of a conversation that does not exist, a /continuar
 * with nothing earlier) leaves an open «Deshacer» card alone, since nothing changed; a switch that really
 * opens another conversation still closes it. Real hub, scripted model, temp HOME; no paid call.
 */
import { access } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { updateAppState } from "../src/app/app-state.js";
import type { ProjectState, WireFrame } from "../src/web/protocol.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { chatJson } from "./helpers/fixtures.js";
import { scripted, toolCall, type ChatBody } from "./helpers/web-hub.js";
import { jsonOf } from "./helpers/raw-http.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;
const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";

async function pendingIds(made: ApiRig, pid: string): Promise<readonly string[]> {
  return dataOf<ProjectState>(await made.get(api(pid, "state"))).pending.map((prompt) => prompt.id);
}

describe("undo card and conversation switches (S6-R3-04)", () => {
  it("a refused resume keeps the undo card; a new conversation closes it", async () => {
    const made = await apiRig({ reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/app");
    await updateAppState((saved) => ({ ...saved, mode: "auto-edit" }));
    expect((await made.send("PUT", api(pid, "mode"), { mode: "auto-edit" })).status).toBe(200);
    const events = made.stream(api(pid, "events"), dataOf<ProjectState>(await made.get(api(pid, "state"))).lastSeq);
    expect((await made.send("POST", api(pid, "input"), { text: "crea hola.txt", clientMsgId: "m1" })).status).toBe(202);
    await events.next(turnEnd);
    events.close();
    const plan = dataOf<{ id: string }>(await made.get(api(pid, "undo")));
    const asked = dataOf<{ status: string; promptId: string }>(await made.send("POST", api(pid, "undo"), { turnId: plan.id }));
    expect(asked.status).toBe("awaiting-consent");

    const refused = dataOf<{ status: string; code?: string }>(await made.send("POST", api(pid, "resume"), { sessionId: "20260101-000000-deadbeef" }));
    expect(refused.status).toBe("refused");
    expect(await pendingIds(made, pid)).toContain(asked.promptId);

    expect(dataOf<{ status: string }>(await made.send("POST", api(pid, "new"))).status).toBe("applied");
    expect(await pendingIds(made, pid)).not.toContain(asked.promptId);
  });

  it("«Sí» on the undo card while another conversation opens says it was not undone, and undoes nothing (polish F1)", async () => {
    let slow = false;
    const lastUser = (body: ChatBody): string => String(body.messages.filter((message) => message.role === "user").at(-1)?.content ?? "");
    const made = await apiRig({
      reply: (body) => (lastUser(body).includes("crea") && !body.messages.some((message) => message.role === "tool")
        ? toolCall("w1", { name: "write_file", args: { path: "hola.txt", content: "hola\n" } })
        : chatJson("Hecho.")),
      hub: { discover: async () => { if (slow) await new Promise((resolve) => setTimeout(resolve, 800)); return []; } },
    });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/cambio");
    expect((await made.send("PUT", api(pid, "mode"), { mode: "auto-edit" })).status).toBe(200);
    const first = made.stream(api(pid, "events"), dataOf<ProjectState>(await made.get(api(pid, "state"))).lastSeq);
    expect((await made.send("POST", api(pid, "input"), { text: "primera conversación", clientMsgId: "a" })).status).toBe(202);
    await first.next(turnEnd);
    first.close();
    const firstId = dataOf<{ session: { id: string } }>(await made.get(api(pid, "state"))).session.id;
    expect(dataOf<{ status: string }>(await made.send("POST", api(pid, "new"))).status).toBe("applied");
    const second = made.stream(api(pid, "events"), dataOf<ProjectState>(await made.get(api(pid, "state"))).lastSeq);
    expect((await made.send("POST", api(pid, "input"), { text: "crea hola.txt", clientMsgId: "b" })).status).toBe(202);
    await second.next(turnEnd);
    second.close();
    const file = join(made.home, "proyectos/cambio/hola.txt");
    await access(file);
    const plan = dataOf<{ id: string }>(await made.get(api(pid, "undo")));
    const asked = dataOf<{ status: string; promptId: string }>(await made.send("POST", api(pid, "undo"), { turnId: plan.id }));
    expect(asked.status).toBe("awaiting-consent");

    const events = made.stream(api(pid, "events"), dataOf<ProjectState>(await made.get(api(pid, "state"))).lastSeq);
    slow = true;
    const resuming = made.send("POST", api(pid, "resume"), { sessionId: firstId });
    await events.next((frame) => frame.e.type === "activity" && frame.e["kind"] === "session" && frame.e["state"] === "start");
    const answer = await made.send("POST", `/app/api/prompts/${asked.promptId}/answer`, { value: "yes" });
    const info = await events.next((frame) => frame.e.type === "info", 3_000);
    expect(answer.status).toBe(200);
    expect(info.e["tone"]).toBe("warn");
    expect(info.e["text"]).toEqual({ es: "No se ha deshecho: hay otra acción en marcha.", en: "Not undone: another action is running." });
    expect(dataOf<{ status: string }>(await resuming).status).toBe("resumed");
    events.close();
    await access(file);
  });
});
