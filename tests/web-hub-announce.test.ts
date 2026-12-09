/**
 * The hub stream's project list follows each project's work (web spec §5.1 sidebar): a turn that starts,
 * a card that opens and closes, and the turn's end each republish `projects`, so every tab's sidebar shows
 * "trabajando" and the amber "espera tu respuesta" without polling. Real embedded gateways, scripted model.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ClientRef } from "../src/agent/service/prompt-broker.js";
import type { ProjectSummary, WireFrame } from "../src/web/protocol.js";
import { hubRig, scripted, until, type HubRig } from "./helpers/web-hub.js";

const WEB: ClientRef = { id: "tab-1", kind: "web" };
const KEY_GUARD_PAST_MS = 300;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const listOf = (frame: WireFrame): readonly ProjectSummary[] => (frame.e["items"] as readonly ProjectSummary[] | undefined) ?? [];

function lastList(made: HubRig, pid: string): ProjectSummary | undefined {
  const frame = made.hubFrames.filter((candidate) => candidate.e.type === "projects").at(-1);
  return frame === undefined ? undefined : listOf(frame).find((summary) => summary.pid === pid);
}

describe("hub project list", () => {
  it("is republished when a turn starts, waits on a card, and ends", async () => {
    const made = await hubRig({ reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
    cleanup.push(made.close);
    const root = await made.folder("proyectos/app");
    await made.trust(root);
    const answer = await made.hub.open({ path: root });
    if (answer.status !== "open") throw new Error(`expected open, got ${answer.status}`);
    const project = await made.hub.project(answer.pid);
    project.session.service.input("crea hola.txt", WEB);
    await until(() => lastList(made, answer.pid)?.pendingPrompt === true);
    expect(lastList(made, answer.pid)).toMatchObject({ running: true, pendingPrompt: true });
    const prompt = project.session.service.pending()[0];
    if (prompt === undefined) throw new Error("no card");
    // Past the card's key guard (an answer inside it is refused as too early).
    await new Promise((resolve) => setTimeout(resolve, KEY_GUARD_PAST_MS));
    expect(project.session.service.answer(prompt.id, { value: "allow" }, WEB)).toEqual({ ok: true });
    await until(() => lastList(made, answer.pid)?.running === false);
    expect(lastList(made, answer.pid)).toMatchObject({ running: false, pendingPrompt: false });
  });
});
