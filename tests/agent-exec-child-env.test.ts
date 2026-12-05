import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { CHILD_ENV_ADDITIONS, GIT_HARDENING_ENV, buildChildEnv } from "../src/agent/exec/child-env.js";

const BASE = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/ana",
  GEMINI_API_KEY: "AIzaSyExampleExampleExample",
  GROQ_API_KEY: "gsk_example_example",
  CLOUDFLARE_ACCOUNT_ID: "acc123",
  FREEVIBE_HOME: "/tmp/fv",
  FREEVIBE_TOKEN: "tok",
  MY_RENAMED_KEY: "sk-or-v1-secretsecretsecret",
  UNRELATED: "development",
  CI: "true",
};

const NAMES = ["GEMINI_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_ACCOUNT_ID"];
const SECRETS = ["sk-or-v1-secretsecretsecret"];

describe("child environment (§5.4, T9)", () => {
  it("removes provider names, FREEVIBE_* and any variable whose value is a known secret, then adds the fixed set", () => {
    const env = buildChildEnv({ base: BASE, providerEnvNames: NAMES, secretValues: SECRETS, platform: "linux" });
    expect(env).toEqual({ PATH: "/usr/bin:/bin", HOME: "/home/ana", UNRELATED: "development", CI: "true", ...GIT_HARDENING_ENV, ...CHILD_ENV_ADDITIONS });
  });

  it("adds exactly the §5.4 variables and never sets CI", () => {
    expect(CHILD_ENV_ADDITIONS).toEqual({
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
      PAGER: "cat",
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      FREEVIBE_AGENT: "1",
    });
    expect(buildChildEnv({ base: {}, providerEnvNames: [], secretValues: [], platform: "linux" }).CI).toBeUndefined();
  });

  it("the fixed set overrides inherited values", () => {
    const env = buildChildEnv({ base: { PAGER: "less", FORCE_COLOR: "3" }, providerEnvNames: [], secretValues: [], platform: "linux" });
    expect(env.PAGER).toBe("cat");
    expect(env.FORCE_COLOR).toBe("0");
  });

  it("compares names case-insensitively on win32 only", () => {
    const base = { gemini_api_key: "x1", Groq_Api_Key: "x2", Path: "C:\\x" };
    const windows = buildChildEnv({ base, providerEnvNames: NAMES, secretValues: [], platform: "win32" });
    expect(windows).toEqual({ Path: "C:\\x", ...GIT_HARDENING_ENV, ...CHILD_ENV_ADDITIONS });
    const linux = buildChildEnv({ base, providerEnvNames: NAMES, secretValues: [], platform: "linux" });
    expect(linux.gemini_api_key).toBe("x1");
  });

  it("removes FREEVIBE_* in any case", () => {
    const env = buildChildEnv({ base: { freevibe_home: "/x", FreeVibe_Token: "y" }, providerEnvNames: [], secretValues: [], platform: "linux" });
    expect(env).toEqual({ ...GIT_HARDENING_ENV, ...CHILD_ENV_ADDITIONS });
  });

  it("ignores empty secrets and undefined values", () => {
    const env = buildChildEnv({ base: { EMPTY: "", GONE: undefined }, providerEnvNames: [], secretValues: [""], platform: "linux" });
    expect(env).toEqual({ EMPTY: "", ...GIT_HARDENING_ENV, ...CHILD_ENV_ADDITIONS });
  });

  it("removes a variable whose value is a secret with surrounding whitespace", () => {
    const env = buildChildEnv({ base: { PADDED: ` ${SECRETS[0] ?? ""}\n` }, providerEnvNames: [], secretValues: SECRETS, platform: "linux" });
    expect(env.PADDED).toBeUndefined();
  });

  it("drops CDPATH in any case, so an auto-run `cd <dir>` cannot land outside the project", () => {
    const posix = buildChildEnv({ base: { CDPATH: "/", PATH: "/bin" }, providerEnvNames: [], secretValues: [], platform: "darwin" });
    expect(posix).toEqual({ PATH: "/bin", ...GIT_HARDENING_ENV, ...CHILD_ENV_ADDITIONS });
    const windows = buildChildEnv({ base: { cdpath: "C:\\" }, providerEnvNames: [], secretValues: [], platform: "win32" });
    expect(windows).toEqual({ ...GIT_HARDENING_ENV, ...CHILD_ENV_ADDITIONS });
  });
});

describe("git hardening through the environment (recheck HIGH, lead decision)", () => {
  const build = (base: Record<string, string>, platform: NodeJS.Platform = "linux", secretValues: readonly string[] = []) =>
    buildChildEnv({ base, providerEnvNames: [], secretValues, platform });

  it("adds safe.bareRepository=explicit and core.fsmonitor=false as GIT_CONFIG_COUNT entries", () => {
    expect(GIT_HARDENING_ENV).toEqual({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "safe.bareRepository",
      GIT_CONFIG_VALUE_0: "explicit",
      GIT_CONFIG_KEY_1: "core.fsmonitor",
      GIT_CONFIG_VALUE_1: "false",
    });
    expect(build({})).toMatchObject(GIT_HARDENING_ENV);
  });

  it("appends after the user's own valid GIT_CONFIG_COUNT entries", () => {
    const env = build({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Ana" });
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: "user.name",
      GIT_CONFIG_VALUE_0: "Ana",
      GIT_CONFIG_KEY_1: "safe.bareRepository",
      GIT_CONFIG_VALUE_1: "explicit",
      GIT_CONFIG_KEY_2: "core.fsmonitor",
      GIT_CONFIG_VALUE_2: "false",
    });
  });

  it.each(["abc", "-1", "1.5", " 1", "1 ", "", "0x1", "1e3", "100000", "3"])("a malformed or incomplete count %j is replaced", (count) => {
    const env = build({ GIT_CONFIG_COUNT: count, GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Ana" });
    expect(env).toMatchObject(GIT_HARDENING_ENV);
  });

  it("a user entry whose value was scrubbed as a secret makes the count incomplete, so it is replaced", () => {
    const env = build({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: "sk-secret-value" }, "linux", ["sk-secret-value"]);
    expect(env).toMatchObject(GIT_HARDENING_ENV);
  });

  it("on win32 the user's names match in any case and are not left beside ours", () => {
    const env = build({ git_config_count: "1", Git_Config_Key_0: "user.name", git_config_value_0: "Ana" }, "win32");
    expect(env.GIT_CONFIG_COUNT).toBe("3");
    expect(env.GIT_CONFIG_KEY_1).toBe("safe.bareRepository");
    expect(env.GIT_CONFIG_KEY_2).toBe("core.fsmonitor");
    expect(Object.keys(env).filter((name) => name.toUpperCase() === "GIT_CONFIG_COUNT")).toEqual(["GIT_CONFIG_COUNT"]);
    expect(env.Git_Config_Key_0).toBe("user.name");
  });

  it.skipIf(process.platform === "win32")("real git reads ours last: a user core.fsmonitor in GIT_CONFIG_COUNT does not win", () => {
    const env = build({ PATH: process.env.PATH ?? "", HOME: tmpdir(), GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "touch x" });
    const get = (key: string): string => execFileSync("git", ["config", "--get", key], { env, cwd: tmpdir(), encoding: "utf8" }).trim();
    expect(get("core.fsmonitor")).toBe("false");
    expect(get("safe.bareRepository")).toBe("explicit");
  });
});

describe("PATH keeps absolute entries only (recheck low)", () => {
  const build = (base: Record<string, string>, platform: NodeJS.Platform) => buildChildEnv({ base, providerEnvNames: [], secretValues: [], platform });

  it("drops empty, `.` and relative entries on POSIX, so a planted ./ls never shadows /bin/ls", () => {
    expect(build({ PATH: ":/usr/bin:.:bin:./node_modules/.bin:/bin::" }, "darwin").PATH).toBe("/usr/bin:/bin");
  });

  it("drops empty, `.`, relative and drive-relative entries on win32, matching the name in any case", () => {
    const env = build({ Path: 'C:\\Windows;;.;rel\\dir;C:tools;"C:\\Program Files\\Git\\cmd";".\\x";D:\\tools' }, "win32");
    expect(env.Path).toBe('C:\\Windows;"C:\\Program Files\\Git\\cmd";D:\\tools');
  });

  it("a PATH with no absolute entry is left out rather than kept empty (an empty PATH means the current folder)", () => {
    expect(build({ PATH: ".:bin:" }, "linux").PATH).toBeUndefined();
  });
});
