/**
 * S4-R2-02, F11: several daemons can serve one FREEVIBE_HOME (one per port, S4-R1-02). A rotation from one
 * panel saves a new `config.token`, and the card says the old key no longer works, so every daemon of that
 * home must follow the saved token: before this, only the rotating process swapped, and a daemon on another
 * port kept the old key working and refused the new one.
 */
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveConfig, updateConfig, userConfigSchema } from "../src/lib/config.js";
import { createGatewayTokenHolder, savedTokenReader, type GatewayTokenHolder } from "../src/web/token-holder.js";
import { bootPlane, type PlaneRig } from "./helpers/app-plane.js";
import { rawRequest } from "./helpers/raw-http.js";

const FIRST = "fv-local-first-token-0000000000000000";

let dir: string;
let previousHome: string | undefined;
let rigs: PlaneRig[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-token-follow-"));
  previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = dir;
  await saveConfig(userConfigSchema.parse({ token: FIRST }));
  rigs = [];
});
afterEach(async () => {
  await Promise.all(rigs.map((rig) => rig.close()));
  if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = previousHome;
  await rm(dir, { recursive: true, force: true });
});

/** As `serve` builds it: saves through updateConfig and follows config.json. */
function daemonHolder(): GatewayTokenHolder {
  return createGatewayTokenHolder(FIRST, async (token) => void (await updateConfig({ token })), savedTokenReader(join(dir, "config.json")));
}

describe("two token holders on one config.json (S4-R2-02)", () => {
  it("the holder that did not rotate switches to the saved token and retires the old one", async () => {
    const rotating = daemonHolder();
    const other = daemonHolder();
    expect(other.current()).toBe(FIRST);
    const fresh = await rotating.rotate();
    expect(rotating.current()).toBe(fresh);
    expect(other.current()).toBe(fresh);
    expect(other.retired()).toEqual([FIRST]);
    expect(rotating.retired()).toEqual([FIRST]);
  });

  it("a second rotation from the other holder is followed back", async () => {
    const first = daemonHolder();
    const second = daemonHolder();
    const a = await first.rotate();
    expect(second.current()).toBe(a);
    const b = await second.rotate();
    expect(first.current()).toBe(b);
    expect(first.retired()).toEqual([FIRST, a]);
    expect(second.retired()).toEqual([FIRST, a]);
  });

  it("keeps the last good token when config.json is unreadable, invalid or gone, and never creates it", async () => {
    const holder = daemonHolder();
    const fresh = await daemonHolder().rotate();
    expect(holder.current()).toBe(fresh);
    await writeFile(join(dir, "config.json"), "{ not json");
    expect(holder.current()).toBe(fresh);
    await writeFile(join(dir, "config.json"), JSON.stringify({ token: "short" }));
    expect(holder.current()).toBe(fresh);
    await unlink(join(dir, "config.json"));
    expect(holder.current()).toBe(fresh);
    expect(holder.retired()).toEqual([FIRST]);
  });

  it("without a reader (tests with a fake persist) the holder only follows its own rotations", async () => {
    let saved: string[] = [];
    const holder = createGatewayTokenHolder(FIRST, async (token) => {
      saved = [...saved, token];
    });
    await updateConfig({ token: "fv-local-from-elsewhere-000000000000" });
    expect(holder.current()).toBe(FIRST);
    const fresh = await holder.rotate();
    expect(saved).toEqual([fresh]);
    expect(holder.current()).toBe(fresh);
  });
});

describe("two gateways on one home (S4-R2-02, the reviewer's 4341/4342 run)", () => {
  const models = (rig: PlaneRig, token: string): Promise<number> =>
    rawRequest(rig.port, { path: "/v1/models", headers: { authorization: `Bearer ${token}` } }).then((response) => response.status);

  async function boot(holder: GatewayTokenHolder, name: string): Promise<PlaneRig> {
    const rig = await bootPlane(join(dir, `${name}-audit.jsonl`), { gatewayToken: holder.current, rotateGatewayToken: holder.rotate }, { gatewayToken: holder.current });
    rigs = [...rigs, rig];
    return rig;
  }

  it("after a rotation on one, the old key gets 401 and the new one 200 on both", async () => {
    const rotating = daemonHolder();
    const one = await boot(rotating, "one");
    const two = await boot(daemonHolder(), "two");
    expect([await models(one, FIRST), await models(two, FIRST)]).toEqual([200, 200]);
    const fresh = await rotating.rotate();
    expect([await models(one, FIRST), await models(two, FIRST)]).toEqual([401, 401]);
    expect([await models(one, fresh), await models(two, fresh)]).toEqual([200, 200]);
  });
});
