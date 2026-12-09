/**
 * Ajustes › Modelos "Actualizar catálogo" (web spec §2.6, P29, P100): `POST /system/catalog-update` opens
 * `confirm/catalog-update` and downloads nothing before "yes"; cancel downloads nothing; "yes" runs the update
 * once, and `GET /system/catalog-update` reports the outcome (verifiedAt before and after, or the failure)
 * and every live project's gateway restarts. The updater is a stub: no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { UpdateResult } from "../src/commands/update.js";
import type { PromptWire } from "../src/web/protocol.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { jsonOf } from "./helpers/raw-http.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface Awaiting { readonly status: "awaiting-consent"; readonly promptId: string; readonly prompt: PromptWire }
const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;

async function rig(update: () => Promise<UpdateResult>): Promise<{ made: ApiRig; calls: () => number }> {
  let count = 0;
  const made = await apiRig({ plane: { updateCatalog: async () => { count += 1; return update(); } } });
  cleanup.push(made.close);
  return { made, calls: () => count };
}

const RESULT: UpdateResult = { previous: "2026-12-01", next: "2026-12-08", active: "2026-12-08" };

describe("POST /system/catalog-update", () => {
  it("asks first: nothing is downloaded before yes, and cancel downloads nothing", async () => {
    const { made, calls } = await rig(async () => RESULT);
    const response = await made.send("POST", "/app/api/system/catalog-update", {});
    expect(response.status).toBe(200);
    const data = dataOf<Awaiting>(response);
    expect(data.status).toBe("awaiting-consent");
    expect(data.prompt.kind).toBe("confirm/catalog-update");
    expect(data.prompt.card.defaultValue).toBe("cancel");
    expect(calls()).toBe(0);
    expect((await made.send("POST", `/app/api/prompts/${data.promptId}/answer`, { value: "cancel" })).status).toBe(200);
    expect(calls()).toBe(0);
    expect(dataOf<{ last?: unknown }>(await made.get("/app/api/system/catalog-update")).last).toBeUndefined();
  });

  it("yes updates once, reports the versions and restarts every live project's gateway", async () => {
    const { made, calls } = await rig(async () => RESULT);
    const pid = await made.openTrusted("proyectos/app");
    const events = made.stream("/app/api/events");
    const data = dataOf<Awaiting>(await made.send("POST", "/app/api/system/catalog-update", {}));
    expect((await made.send("POST", `/app/api/prompts/${data.promptId}/answer`, { value: "yes" })).status).toBe(200);
    expect(calls()).toBe(1);
    const last = dataOf<{ last?: { ok: boolean; previous?: string; next?: string; active?: string } }>(await made.get("/app/api/system/catalog-update")).last;
    expect(last).toEqual({ ok: true, previous: "2026-12-01", next: "2026-12-08", active: "2026-12-08" });
    await events.next((frame) => frame.e.type === "restart" && frame.e.pid === pid && frame.e.when === "done");
    events.close();
    // A used prompt cannot run the update again.
    expect((await made.send("POST", `/app/api/prompts/${data.promptId}/answer`, { value: "yes" })).status).not.toBe(200);
    expect(calls()).toBe(1);
  });

  it("a failed download is reported in both languages", async () => {
    const { made } = await rig(async () => { throw new Error("no se ha podido descargar providers.json: HTTP 404"); });
    const data = dataOf<Awaiting>(await made.send("POST", "/app/api/system/catalog-update", {}));
    await made.send("POST", `/app/api/prompts/${data.promptId}/answer`, { value: "yes" });
    const last = dataOf<{ last?: { ok: boolean; reason?: { es: string; en: string } } }>(await made.get("/app/api/system/catalog-update")).last;
    expect(last?.ok).toBe(false);
    expect(last?.reason?.es).toContain("Tu catálogo actual no ha cambiado");
    expect(last?.reason?.en).toContain("Your current catalog was not changed");
  });

  it("refuses a body with extra fields", async () => {
    const { made, calls } = await rig(async () => RESULT);
    expect((await made.send("POST", "/app/api/system/catalog-update", { url: "https://evil.example/" })).status).toBe(400);
    expect(calls()).toBe(0);
  });
});
