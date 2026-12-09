/**
 * Opening a recent or closed project by its pid (web spec D20, §5.1 [Abrir proyecto], §6.1 Recientes): the
 * page holds pids only, so `POST /projects/open {pid}` resolves the pid to a folder the hub already knows
 * (live, parked or a recent) and runs the same gate. An unknown pid is 404; no path is ever sent back.
 */
import { afterEach, describe, expect, it } from "vitest";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<ApiRig> {
  const made = await apiRig();
  cleanup.push(made.close);
  return made;
}

describe("open by pid", () => {
  it("reopens a closed recent project, and chat-only by pid opens its own card", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    const reopened = await made.send("POST", "/app/api/projects/open", { pid });
    expect(reopened.status).toBe(200);
    expect(jsonOf(reopened).data).toEqual({ status: "open", pid });
    const chat = await made.send("POST", "/app/api/projects/open", { pid, chatOnly: true });
    expect(jsonOf(chat).data).toMatchObject({ status: "awaiting-consent" });
  });

  it("an unknown pid is 404 and a malformed one is 400", async () => {
    const made = await rig();
    expect((await made.send("POST", "/app/api/projects/open", { pid: "0123456789abcdef" })).status).toBe(404);
    expect((await made.send("POST", "/app/api/projects/open", { pid: "../etc" })).status).toBe(400);
  });
});
