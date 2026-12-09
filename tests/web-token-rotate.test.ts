/**
 * S4-R1-05, F11, T-SEC-TOKEN (rotation leg): "Cambiar la clave del gateway" opens `confirm/token-rotate`
 * (a hub ui prompt, Cancel preselected, §5.8 `card.tokenRotate`); only a confirming answer from an app
 * session rotates. Then the new `config.token` is saved, the old bearer gets 401 on `/v1`, the new one
 * works, and `/tools/connection/token` hands out the new one.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tokenRotateCard } from "../src/agent/service/cards-confirm.js";
import { createGatewayTokenHolder } from "../src/web/token-holder.js";
import { checks } from "../web/envelope.js";
import { appHeaders, bootPlane, GATEWAY_TOKEN, signIn, type PlaneRig, type SignedIn } from "./helpers/app-plane.js";
import { jsonOf, rawRequest } from "./helpers/raw-http.js";

let dir: string;
let rig: PlaneRig | undefined;
let saved: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-rotate-"));
  saved = [];
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<PlaneRig> {
  const holder = createGatewayTokenHolder(GATEWAY_TOKEN, async (token) => {
    saved = [...saved, token];
  });
  rig = await bootPlane(join(dir, "app-audit.jsonl"), { gatewayToken: holder.current, rotateGatewayToken: holder.rotate }, { gatewayToken: holder.current });
  return rig;
}

const json = (target: PlaneRig, session: SignedIn, path: string, body: string): ReturnType<typeof rawRequest> =>
  rawRequest(target.port, { method: "POST", path, headers: { ...appHeaders(target, session), "content-type": "application/json" }, body });

const models = (target: PlaneRig, token: string): Promise<number> =>
  rawRequest(target.port, { path: "/v1/models", headers: { authorization: `Bearer ${token}` } }).then((response) => response.status);

async function pageToken(target: PlaneRig, session: SignedIn): Promise<string> {
  const response = await json(target, session, "/app/api/tools/connection/token", '{"purpose":"page"}');
  return (jsonOf(response).data as { token: string }).token;
}

interface Opened {
  readonly status: string;
  readonly promptId: string;
  readonly prompt: { readonly id: string; readonly kind: string; readonly card: { readonly defaultValue: string; readonly cancelValue: string } };
}

async function openRotate(target: PlaneRig, session: SignedIn): Promise<Opened> {
  const response = await json(target, session, "/app/api/tools/connection/rotate", "{}");
  expect(response.status).toBe(200);
  return jsonOf(response).data as Opened;
}

describe("tokenRotateCard (§5.8 card.tokenRotate)", () => {
  it("asks with the spec's words, Cancel preselected and on Esc", () => {
    const card = tokenRotateCard();
    expect(card.title.es).toBe("¿Cambiar la clave del gateway?");
    expect(card.title.en).toBe("Change the gateway key?");
    expect(card.body.map((line) => line.es)).toEqual(["Las herramientas que ya configuraste dejarán de funcionar hasta que pulses «Configurar» otra vez."]);
    expect(card.body.map((line) => line.en)).toEqual(['Tools you already configured stop working until you press "Configure" again.']);
    expect(card.options.map((option) => option.value)).toEqual(["yes", "cancel"]);
    expect(card.defaultValue).toBe("cancel");
    expect(card.cancelValue).toBe("cancel");
    expect(card.tone).toBe("careful");
  });
});

describe("POST /app/api/tools/connection/rotate (T-SEC-TOKEN)", () => {
  it("opens confirm/token-rotate and changes nothing until it is confirmed", async () => {
    const target = await boot();
    const session = await signIn(target);
    const opened = await openRotate(target, session);
    expect(opened.status).toBe("awaiting-consent");
    expect(opened.prompt.id).toBe(opened.promptId);
    expect(opened.prompt.kind).toBe("confirm/token-rotate");
    expect(opened.prompt.card.defaultValue).toBe("cancel");
    expect(await models(target, GATEWAY_TOKEN)).toBe(200);
    expect(saved).toEqual([]);
  });

  it("Cancel keeps the old token", async () => {
    const target = await boot();
    const session = await signIn(target);
    const { promptId } = await openRotate(target, session);
    const answer = await json(target, session, `/app/api/prompts/${promptId}/answer`, '{"value":"cancel"}');
    expect(answer.status).toBe(200);
    expect(jsonOf(answer)).toEqual({ ok: true, data: { closed: true } });
    expect(await models(target, GATEWAY_TOKEN)).toBe(200);
    expect(saved).toEqual([]);
  });

  it("a confirm saves a new token; the old bearer gets 401 on /v1, the new one works, the page route hands out the new one", async () => {
    const target = await boot();
    const session = await signIn(target);
    const { promptId } = await openRotate(target, session);
    const answer = await json(target, session, `/app/api/prompts/${promptId}/answer`, '{"value":"yes"}');
    expect(answer.status).toBe(200);
    expect(saved).toHaveLength(1);
    const fresh = saved[0] ?? "";
    expect(fresh).toMatch(/^fv-local-[A-Za-z0-9_-]{32}$/u);
    expect(fresh).not.toBe(GATEWAY_TOKEN);
    expect(await models(target, GATEWAY_TOKEN)).toBe(401);
    expect(await models(target, fresh)).toBe(200);
    expect(await pageToken(target, session)).toBe(fresh);
    // The retired token is still redacted from the plane's logs.
    expect(target.plane.redact(`x ${GATEWAY_TOKEN} y`)).not.toContain(GATEWAY_TOKEN);
    await target.plane.flush();
  });

  it("the answer is single-use: a second answer gets 409, an unknown id 404, a value not offered 422", async () => {
    const target = await boot();
    const session = await signIn(target);
    const { promptId } = await openRotate(target, session);
    expect((await json(target, session, `/app/api/prompts/${promptId}/answer`, '{"value":"maybe"}')).status).toBe(422);
    expect((await json(target, session, `/app/api/prompts/${promptId}/answer`, '{"value":"yes"}')).status).toBe(200);
    expect((await json(target, session, `/app/api/prompts/${promptId}/answer`, '{"value":"yes"}')).status).toBe(409);
    expect((await json(target, session, `/app/api/prompts/${"A".repeat(22)}/answer`, '{"value":"yes"}')).status).toBe(404);
    expect(saved).toHaveLength(1);
  });

  it("needs an app session for both routes; the gateway token cannot open or answer it", async () => {
    const target = await boot();
    const session = await signIn(target);
    const { promptId } = await openRotate(target, session);
    const bearer = { authorization: `Bearer ${GATEWAY_TOKEN}`, origin: target.origin, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "content-type": "application/json" };
    expect((await rawRequest(target.port, { method: "POST", path: "/app/api/tools/connection/rotate", headers: bearer, body: "{}" })).status).toBe(401);
    expect((await rawRequest(target.port, { method: "POST", path: `/app/api/prompts/${promptId}/answer`, headers: bearer, body: '{"value":"yes"}' })).status).toBe(401);
    expect(saved).toEqual([]);
  });
});

describe("the page's check of an awaiting-consent answer", () => {
  it("accepts the rotate answer and refuses a card whose default or cancel is not offered, or a bad id", async () => {
    const target = await boot();
    const session = await signIn(target);
    const data = jsonOf(await json(target, session, "/app/api/tools/connection/rotate", "{}")).data;
    const checked = checks.consent(data);
    expect(checked?.prompt.card.options.map((option) => option.value)).toEqual(["yes", "cancel"]);
    const opened = data as Opened;
    expect(checks.consent({ ...opened, promptId: "../x" })).toBeUndefined();
    expect(checks.consent({ ...opened, prompt: { ...opened.prompt, card: { ...opened.prompt.card, defaultValue: "nope" } } })).toBeUndefined();
    expect(checks.consent({ ...opened, status: "applied" })).toBeUndefined();
  });
});
