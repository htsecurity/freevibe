/**
 * S4-R1-03 (P80): the language picked in the web is saved to `config.lang` through
 * `PUT /app/api/settings {lang}` (strict body, app session, audited), and `/meta` answers it at once.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appHeaders, bootPlane, signIn, type PlaneRig } from "./helpers/app-plane.js";
import { jsonOf, rawRequest } from "./helpers/raw-http.js";

let dir: string;
let rig: PlaneRig | undefined;
let previousHome: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-settings-"));
  previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = dir;
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = previousHome;
  await rm(dir, { recursive: true, force: true });
});

function put(target: PlaneRig, headers: Record<string, string>, body: string): ReturnType<typeof rawRequest> {
  return rawRequest(target.port, { method: "PUT", path: "/app/api/settings", headers: { ...headers, "content-type": "application/json" }, body });
}

describe("PUT /app/api/settings {lang} (P80)", () => {
  it("saves config.lang under the lock, audits the field name, and /meta follows", async () => {
    rig = await bootPlane(join(dir, "app-audit.jsonl"));
    const session = await signIn(rig);
    const response = await put(rig, appHeaders(rig, session), '{"lang":"en"}');
    expect(response.status).toBe(200);
    expect(jsonOf(response)).toEqual({ ok: true, data: { lang: "en", restart: "none" } });
    const saved = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as { lang?: string; token?: string };
    expect(saved.lang).toBe("en");
    const meta = await rawRequest(rig.port, { path: "/app/api/meta", headers: appHeaders(rig, session) });
    expect((jsonOf(meta).data as { lang: string }).lang).toBe("en");
    await rig.plane.flush();
    const audit = await readFile(join(dir, "app-audit.jsonl"), "utf8");
    expect(audit).toContain('"settings.change"');
    expect(audit).toContain('"lang"');
  });

  it("keeps every other saved setting", async () => {
    rig = await bootPlane(join(dir, "app-audit.jsonl"));
    const session = await signIn(rig);
    await put(rig, appHeaders(rig, session), '{"lang":"es"}');
    const first = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as Record<string, unknown>;
    await put(rig, appHeaders(rig, session), '{"lang":"en"}');
    const second = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as Record<string, unknown>;
    expect({ ...second, lang: "es" }).toEqual(first);
  });

  it("refuses other fields and values (strict), and needs an app session", async () => {
    rig = await bootPlane(join(dir, "app-audit.jsonl"));
    const session = await signIn(rig);
    expect((await put(rig, appHeaders(rig, session), '{"lang":"fr"}')).status).toBe(400);
    expect((await put(rig, appHeaders(rig, session), '{"lang":"en","token":"x"}')).status).toBe(400);
    expect((await put(rig, { origin: rig.origin, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" }, '{"lang":"en"}')).status).toBe(401);
  });
});
