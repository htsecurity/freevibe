/**
 * D3 load test (web spec §11 S5, R2): three live projects in one process, each on its own embedded
 * gateway, run scripted turns at the same time against one mock upstream. Each turn reads its project's
 * marker file and echoes it with the token of its own message; nothing may cross: every project's text,
 * tool output and interceptor feed (request-done events) belong to it alone, and the upstream really saw
 * overlapping requests.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { ClientRef } from "../src/agent/service/prompt-broker.js";
import type { SeqEvent } from "../src/agent/service/service-event.js";
import type { LiveProject } from "../src/web/live-project.js";
import { chatJson } from "./helpers/fixtures.js";
import { hubRig, toolCall, until, type HubRig, type Reply } from "./helpers/web-hub.js";

const WEB: ClientRef = { id: "tab", kind: "web" };
const ROUNDS = 3;
const NAMES = ["uno", "dos", "tres"] as const;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

let inFlight = 0;
let maxInFlight = 0;

/** Turn: read marca.txt, then answer `eco <token> <marker>` from the user's token and the tool result. */
const reply: Reply = async (body) => {
  inFlight += 1;
  maxInFlight = Math.max(maxInFlight, inFlight);
  await new Promise((resolve) => setTimeout(resolve, 40));
  inFlight -= 1;
  const user = [...body.messages].reverse().find(({ role }) => role === "user");
  const token = /token-[a-z]+-\d+/u.exec(String(user?.content ?? ""))?.[0] ?? "none";
  const tool = body.messages.at(-1);
  if (tool?.role !== "tool") return toolCall(`read-${token}`, { name: "read_file", args: { path: "marca.txt" } });
  const marker = /marca-[a-z]+/u.exec(String(tool.content ?? ""))?.[0] ?? "none";
  return chatJson(`eco ${token} ${marker}`);
};

async function open(made: HubRig, name: string): Promise<LiveProject> {
  const root = await made.folder(`proyectos/${name}`, { "marca.txt": `marca-${name}\n` });
  await made.trust(root);
  const answer = await made.hub.open({ path: root });
  if (answer.status !== "open") throw new Error("expected open");
  return made.hub.project(answer.pid);
}

const textOf = (frames: readonly SeqEvent[]): string => frames.map((frame) => JSON.stringify(frame.e)).join("\n");
const turnEnds = (frames: readonly SeqEvent[]): number => frames.filter((frame) => frame.e.type === "activity" && frame.e.kind === "turn" && frame.e.state === "end").length;

describe("D3: three projects in parallel in one process", () => {
  it("run scripted turns at once with no cross-talk", async () => {
    const made = await hubRig({ reply });
    cleanup.push(made.close);
    const projects = await Promise.all(NAMES.map((name) => open(made, name)));
    const frames = new Map<string, SeqEvent[]>(NAMES.map((name) => [name, []]));
    projects.forEach((project, index) => project.watch((frame) => frames.get(NAMES[index] ?? "")?.push(frame)));

    for (let round = 0; round < ROUNDS; round += 1) {
      projects.forEach((project, index) => project.session.service.input(`lee marca.txt y repite token-${NAMES[index] ?? ""}-${round}`, WEB));
      await until(() => NAMES.every((name) => turnEnds(frames.get(name) ?? []) === round + 1), 30_000);
    }

    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    for (const [index, name] of NAMES.entries()) {
      const own = frames.get(name) ?? [];
      const text = textOf(own);
      for (let round = 0; round < ROUNDS; round += 1) expect(text).toContain(`eco token-${name}-${round} marca-${name}`);
      for (const other of NAMES.filter((candidate) => candidate !== name)) {
        expect(text).not.toContain(`marca-${other}`);
        expect(text).not.toContain(`token-${other}-`);
      }
      const requests = own.filter((frame) => frame.e.type === "agent" && frame.e.event.type === "request-done");
      expect(requests).toHaveLength(ROUNDS * 2);
      expect(projects[index]?.session.service.activity()).toBeUndefined();
    }
  }, 60_000);
});
