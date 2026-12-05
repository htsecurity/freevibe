import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  maskSecret,
  parseEnvFile,
  readStoredKeys,
  redactSecrets,
  removeStoredKey,
  resolveKeys,
  serializeEnvFile,
  setStoredKey,
} from "../src/lib/keys.js";
import { loadConfig, updateConfig } from "../src/lib/config.js";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freevibe-test-"));
  process.env.FREEVIBE_HOME = home;
});

afterEach(async () => {
  delete process.env.FREEVIBE_HOME;
  await rm(home, { recursive: true, force: true });
});

describe("env file format", () => {
  it("parses comments, export, quotes and ignores junk", () => {
    const parsed = parseEnvFile(['# comment', 'export GROQ_API_KEY="gsk_abc"', "GEMINI_API_KEY='AIza123'", "bad line", "lower=nope", "EMPTY="].join("\n"));
    expect(parsed).toEqual({ GROQ_API_KEY: "gsk_abc", GEMINI_API_KEY: "AIza123", EMPTY: "" });
  });

  it("round-trips values with special characters", () => {
    const keys = { A_KEY: 'va"l=ue#1', B_KEY: "plain" };
    expect(parseEnvFile(serializeEnvFile(keys))).toEqual(keys);
  });
});

describe("key storage", () => {
  it.skipIf(process.platform === "win32")("stores keys in a 0600 file inside a 0700 folder", async () => {
    await setStoredKey("GROQ_API_KEY", "  gsk_test_value_123  ");
    expect(await readStoredKeys()).toEqual({ GROQ_API_KEY: "gsk_test_value_123" });
    const fileMode = (await stat(join(home, "keys.env"))).mode & 0o777;
    const dirMode = (await stat(home)).mode & 0o777;
    expect(fileMode).toBe(0o600);
    expect(dirMode).toBe(0o700);
  });

  it("rejects bad names, empty values and line breaks", async () => {
    await expect(setStoredKey("groq", "x")).rejects.toThrow();
    await expect(setStoredKey("GROQ_API_KEY", "   ")).rejects.toThrow();
    await expect(setStoredKey("GROQ_API_KEY", "a\nB_KEY=evil")).rejects.toThrow();
  });

  it("removes a key", async () => {
    await setStoredKey("A_KEY", "one");
    await setStoredKey("B_KEY", "two");
    expect(await removeStoredKey("A_KEY")).toBe(true);
    expect(await removeStoredKey("A_KEY")).toBe(false);
    expect(await readStoredKeys()).toEqual({ B_KEY: "two" });
  });

  it("prefers environment variables and only resolves the names asked for", async () => {
    await setStoredKey("GROQ_API_KEY", "from-file");
    await setStoredKey("GEMINI_API_KEY", "gemini-file");
    const resolved = await resolveKeys(["GROQ_API_KEY", "GEMINI_API_KEY", "MISSING_KEY"], {
      GROQ_API_KEY: "from-env",
      PATH: "/usr/bin",
    });
    expect(resolved).toEqual({
      GROQ_API_KEY: { value: "from-env", source: "env" },
      GEMINI_API_KEY: { value: "gemini-file", source: "file" },
    });
  });
});

describe("secret display", () => {
  it("masks secrets and redacts them from text", () => {
    expect(maskSecret("gsk_1234567890abcdef")).toBe("gsk_…cdef");
    expect(maskSecret("short")).toBe("•••••");
    expect(redactSecrets("key gsk_1234567890abcdef failed", ["gsk_1234567890abcdef"])).toBe("key [redacted] failed");
  });
});

describe("config", () => {
  it("creates a config with a random local token on first use", async () => {
    const first = await loadConfig();
    expect(first.token).toMatch(/^fv-local-[\w-]{32}$/);
    expect(first.port).toBe(4141);
    expect(first.host).toBe("127.0.0.1");
    const again = await loadConfig();
    expect(again.token).toBe(first.token);
    if (process.platform !== "win32") expect((await stat(join(home, "config.json"))).mode & 0o777).toBe(0o600);
  });

  it("refuses non-loopback hosts", async () => {
    await loadConfig();
    await expect(updateConfig({ host: "0.0.0.0" as "127.0.0.1" })).rejects.toThrow();
  });
});
