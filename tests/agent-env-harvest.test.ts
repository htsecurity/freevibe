import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_EXTRA_USERINFOS, MAX_USERINFO_LENGTH, PATTERN_HOLD_BACK, REDACTED, createSecretSet, keptSecrets, redactWith } from "../src/agent/fs/secret-set.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const totalLength = (secrets: readonly string[]): number => secrets.reduce((sum, secret) => sum + secret.length, 0);

describe("URL userinfo harvesting stays linear and bounded", () => {
  it.each([
    ["only '/' after a user:", `x://u:${"/".repeat(64_000)}`],
    ["only '?' after a user:", `x://u:${"?".repeat(64_000)}`],
    ["'@/' pairs after a user:", `x://u:${"@/".repeat(32_000)}`],
    ["'a@#' after a user:", `x://u:${"a@#".repeat(21_000)}`],
  ])("keeps few, short candidates for a 64 KB value (%s)", (_name, value) => {
    const started = performance.now();
    const kept = keptSecrets(value);
    expect(performance.now() - started).toBeLessThan(100);
    // Each candidate gives `user:pass@` and the password, so at most two secrets per candidate.
    expect(kept.length).toBeLessThanOrEqual(2 * (MAX_EXTRA_USERINFOS + 1));
    expect(Math.max(0, ...kept.map((secret) => secret.length))).toBeLessThanOrEqual(MAX_USERINFO_LENGTH + 1);
    expect(totalLength(kept)).toBeLessThanOrEqual(2 * (MAX_EXTRA_USERINFOS + 1) * (MAX_USERINFO_LENGTH + 1));
  });

  it("always keeps the authority's own userinfo, however long", () => {
    const password = `p4ss-${"w0rd".repeat(100)}`;
    expect(keptSecrets(`postgres://admin:${password}@db:5432/app`)).toEqual([`admin:${password}@`, password]);
  });

  it("keeps a raw password with '/' while the userinfo is within the cap", () => {
    const password = `p4ss/${"x1".repeat(60)}`;
    expect(keptSecrets(`mysql://app:${password}@h/db`)).toEqual([`app:${password}@`, password]);
  });

  it("drops an extra candidate whose userinfo is over MAX_USERINFO_LENGTH, and keeps one exactly at it", () => {
    const prefix = "app:p4ss/";
    const atCap = `${prefix}${"a1".repeat((MAX_USERINFO_LENGTH - prefix.length) / 2)}${"b".repeat((MAX_USERINFO_LENGTH - prefix.length) % 2)}`;
    expect(atCap).toHaveLength(MAX_USERINFO_LENGTH);
    expect(keptSecrets(`mysql://${atCap}@h/db`)).toEqual([`${atCap}@`, atCap.slice("app:".length)]);
    expect(keptSecrets(`mysql://${atCap}c@h/db`)).toEqual([]);
    expect(keptSecrets(`mysql://app:p4ss/${"a".repeat(60_000)}@h`)).toEqual([]);
  });

  it("keeps the last '@' of a later piece, not an earlier '@' of the same piece", () => {
    expect(keptSecrets("mysql://app:p4ss/w0rd@x@y-2026@h/db")).toEqual(["app:p4ss/w0rd@x@y-2026@", "p4ss/w0rd@x@y-2026"]);
  });
});

describe("URL userinfo: an '@' after the host in the fragment or query", () => {
  it.each([
    ["fragment", "postgres://admin:pw-secret-123x@db#frag@x"],
    ["query", "postgres://admin:pw-secret-123x@db?user=a@b"],
  ])("still keeps the true user:pass@ and password (%s)", (_name, url) => {
    expect(keptSecrets(url)).toEqual(expect.arrayContaining(["admin:pw-secret-123x@", "pw-secret-123x"]));
  });
});

describe("the glued sk- rule's 16-character run", () => {
  const RUN_16 = "abcdefghij123456";
  const RUN_15 = "abcdefghij12345";

  it("redacts a glued key whose longest letters-and-digits run is exactly 16", () => {
    const key = `sk-${RUN_16}_-abcdefgh-ijklmnop`;
    expect(redactWith(`x_${key}`, [])).toBe(`x_${REDACTED}`);
  });

  it("leaves a glued tail whose longest run is 15", () => {
    const text = `x_sk-${RUN_15}_-abcdefgh-ijklmnop`;
    expect(redactWith(text, [])).toBe(text);
  });
});

describe("createSecretSet with a hostile .env", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject();
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("builds and redacts quickly with a 64 KB '@/' URL value, and the hold-back stays bounded", async () => {
    await project.write(".env", `X=x://u:${"@/".repeat(32_000)}\nDB=postgres://admin:pw-secret-123x@db/app\n`);
    const started = performance.now();
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    const out = set.redactCommandOutput(`${"log line\n".repeat(1_400)}postgres://admin:pw-secret-123x@db/app`);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(out).not.toContain("pw-secret-123x");
    expect(set.longestSecret).toBeLessThanOrEqual(Math.max(PATTERN_HOLD_BACK, MAX_USERINFO_LENGTH + 1));
  });

  it("builds quickly with ten 64 KB '/' URL values", async () => {
    for (let i = 0; i < 10; i += 1) await project.write(`.env.x${i}`, `X=x://u:${"/".repeat(65_000)}\n`);
    const started = performance.now();
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(set.redactCommandOutput("plain")).toBe("plain");
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
