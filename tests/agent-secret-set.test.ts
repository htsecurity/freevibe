import type * as Fs from "node:fs";
import { execFileSync } from "node:child_process";
import { constants, lstatSync, mkdirSync, openSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_HOT_FILES,
  PATTERN_HOLD_BACK,
  RECHECK_INTERVAL_MS,
  REDACTED,
  REDACTED_MARKER_ERROR,
  createSecretSet,
  exactStats,
  globalSecretsFrom,
  harvestEnvSecrets,
  keptSecrets,
  readEnvFile,
  redactWith,
  redactedMarkerError,
} from "../src/agent/fs/secret-set.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

/** Runs right after secret-set.ts lstats a path, to stage a swap between lstat and open. openSync is a passthrough spy. */
const fsHooks = vi.hoisted(() => ({ afterLstat: undefined as ((p: string) => void) | undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  const hookedLstatSync = ((...args: Parameters<typeof actual.lstatSync>) => {
    const info = actual.lstatSync(...args);
    fsHooks.afterLstat?.(String(args[0]));
    return info;
  }) as typeof actual.lstatSync;
  return { ...actual, lstatSync: hookedLstatSync, openSync: vi.fn(actual.openSync) };
});

const isWin = process.platform === "win32";

/** Sets the paths' mtimes an hour back, so a change right after is visible on file systems with coarse timestamps. */
const age = (...paths: readonly string[]): void => {
  const past = new Date(Date.now() - 3_600_000);
  for (const p of paths) utimesSync(p, past, past);
};
const DB_PASSWORD = "Pg-p4ssw0rd-2026!";
const STRIPE = "rk_live_51Habc123XYZ";
let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({
    ".env": [`DB_PASSWORD=${DB_PASSWORD}`, "NODE_ENV=development", "PORT=3000", "APP_URL=http://localhost:3000", "DEBUG=true"].join("\n"),
    ".env.local": `STRIPE_KEY="${STRIPE}"\n`,
    ".env.example": "EXAMPLE_PLACEHOLDER=replace-me-with-key-123\n",
    "src/a.ts": "export const mode = 'development';\n",
  });
});

afterEach(async () => {
  fsHooks.afterLstat = undefined;
  vi.mocked(openSync).mockClear();
  await project.cleanup();
});

describe("harvesting .env values (command set rules)", () => {
  it("keeps long mixed values and drops ordinary words, booleans, numbers and short values", () => {
    expect(keptSecrets(DB_PASSWORD)).toEqual([DB_PASSWORD]);
    expect(keptSecrets("abc123def456ghi")).toEqual(["abc123def456ghi"]);
    for (const value of ["development", "true", "FALSE", "123456789012345", "1.5e+300000000", "-12345.678e-9", "short1!", "has space 1234567", "abcdefghijklmnopqrst", ""]) {
      expect(keptSecrets(value)).toEqual([]);
    }
  });

  it("keeps hex, binary and octal literals such as a 0x private key (Number() would parse them)", () => {
    const privateKey = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
    expect(keptSecrets(privateKey)).toEqual([privateKey]);
    expect(harvestEnvSecrets(`PRIVATE_KEY=${privateKey}\n`)).toEqual([privateKey]);
    expect(keptSecrets("0b1010101010101")).toEqual(["0b1010101010101"]);
    expect(keptSecrets("0o1234567012345")).toEqual(["0o1234567012345"]);
  });

  it("keeps a URL only for its user:pass@ part", () => {
    expect(keptSecrets("http://localhost:3000")).toEqual([]);
    expect(keptSecrets("https://example.com/path?x=1234567890ab")).toEqual([]);
    expect(keptSecrets("postgres://us:p4ss@db.internal:5432/app")).toEqual(["us:p4ss@"]);
    expect(keptSecrets("redis://:s3cr3t-redis-pass@cache:6379")).toEqual([":s3cr3t-redis-pass@", "s3cr3t-redis-pass"]);
  });

  it("takes the userinfo up to the last '@' before the path", () => {
    expect(keptSecrets("postgres://admin:P@ss-w0rd-2026x@db:5432/app")).toEqual(["admin:P@ss-w0rd-2026x@", "P@ss-w0rd-2026x"]);
    // The '@' in the path is also a possible end of a raw password, so its split is kept too (over-redaction only).
    expect(keptSecrets("https://user:abc%40def-123456@host/x@y")).toEqual([
      "user:abc%40def-123456@",
      "abc%40def-123456",
      "user:abc%40def-123456@host/x@",
      "abc%40def-123456@host/x",
    ]);
    expect(keptSecrets("https://host/path@thing")).toEqual([]);
    expect(keptSecrets("https://host/?u=a:b@c")).toEqual([]);
  });

  it("finds a raw password holding '#', '?' or '/' (the last '@' before the host)", () => {
    expect(keptSecrets("postgres://admin:P@ss#w0rd@db:5432/app")).toContain("admin:P@ss#w0rd@");
    expect(keptSecrets("postgresql://admin:Xy#9kLm2pQ7vR@db:5432/app")).toEqual(
      expect.arrayContaining(["admin:Xy#9kLm2pQ7vR@", "Xy#9kLm2pQ7vR"]),
    );
    expect(keptSecrets("mysql://root:Pa?ss-w0rd-2026x@127.0.0.1/app")).toEqual(
      expect.arrayContaining(["root:Pa?ss-w0rd-2026x@", "Pa?ss-w0rd-2026x"]),
    );
    expect(keptSecrets("redis://:abc?def@host/0")).toEqual([":abc?def@"]);
    expect(keptSecrets("mysql://app:p4ss/w0rd-2026@h/db")).toEqual(["app:p4ss/w0rd-2026@", "p4ss/w0rd-2026"]);
    expect(keptSecrets("redis://:s3cr#t-redis-pass@cache:6379")).toEqual([":s3cr#t-redis-pass@", "s3cr#t-redis-pass"]);
  });

  it("never misses the password of a URL whose raw password holds '@', '#', '?', '/' or ':'", async () => {
    const passwords = ["P@ss#w0rd-2026x", "a/b?c#d@e:f-123", "#leading-hash-99", "trailing-slash-7/", "q?u@e#r/y:1234567", "@@##??//-9a"];
    const urls = passwords.map((password, i) => `postgres://user${i}:${password}@db-${i}.internal:5432/app?sslmode=require`);
    await project.write(".env", urls.map((url, i) => `URL_${i}=${url}`).join("\n"));
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    for (const [i, password] of passwords.entries()) {
      const out = set.redactCommandOutput(`connecting to ${urls[i] ?? ""}`);
      expect(out).not.toContain(password);
      expect(out).toContain(`db-${i}.internal:5432/app`);
    }
    expect(set.redactCommandOutput("password=Xy#9kLm2pQ7vR")).toBe("password=Xy#9kLm2pQ7vR");
  });

  it("keeps nothing for a URL without userinfo, even with '@' or ':' after the host", () => {
    for (const url of [
      "https://example.com/contact?email=ops@example.com",
      "https://example.com/users/@alice",
      "https://example.com/#team@example.com",
      "mailto-style://example.com/to/ops@example.com?cc=dev@example.com",
      "https://host/?u=a:b@c",
      "https://cdn.example.com/npm/pkg@1.2.3/dist/index.js",
    ]) {
      expect(keptSecrets(url)).toEqual([]);
    }
  });

  it("leaves e-mail addresses in command output alone", async () => {
    await project.write(".env", "SITE=https://example.com/contact?email=ops@example.com\nDB=postgres://admin:Xy#9kLm2pQ7vR@db:5432/app\n");
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    const text = "mail ops@example.com or admin@db.example.com; see https://example.com/contact?email=ops@example.com";
    expect(set.redactCommandOutput(text)).toBe(text);
  });

  it("keeps a token-only userinfo when it looks secret", () => {
    expect(keptSecrets("https://ghTOKEN123abcdef456@github.com/o/r.git")).toEqual(["ghTOKEN123abcdef456"]);
    expect(keptSecrets("ssh://git@github.com/o/r.git")).toEqual([]);
  });

  it("drops a user:pass@ literal shorter than 8 characters, so 'data:b@x' is not touched", () => {
    expect(keptSecrets("postgres://a:b@localhost/db")).toEqual([]);
    expect(keptSecrets("postgres://u:p4ss@db/app")).toEqual([]);
    // A '/' in the password does not change the rule: `u:p/w@` is 6 characters (see the longer one above).
    expect(keptSecrets("mysql://u:p/w@h/db")).toEqual([]);
  });

  it("parses comments, export, quotes, inline comments and multi-line quoted values", () => {
    const text = [
      "# comment SECRET=abcdef1234567890",
      "export TOKEN_A=tok-AAAA-1111-BBBB",
      "TOKEN_B='tok-CCCC-2222-DDDD'",
      'TOKEN_C="tok-EEEE-3333-FFFF" # trailing',
      "TOKEN_D=tok-GGGG-4444-HHHH # inline comment",
      "lower_case.key=tok-IIII-5555-JJJJ",
      'MULTI="line-one-AAAA-1111',
      'line-two-BBBB-2222"',
      "not a line",
      "=no-name-value-12345",
    ].join("\r\n");
    expect([...harvestEnvSecrets(text)].sort()).toEqual(
      ["tok-AAAA-1111-BBBB", "tok-CCCC-2222-DDDD", "tok-EEEE-3333-FFFF", "tok-GGGG-4444-HHHH", "tok-IIII-5555-JJJJ", "line-one-AAAA-1111", "line-two-BBBB-2222"].sort(),
    );
  });
});

describe("redaction", () => {
  it("replaces the longest secret first", () => {
    expect(redactWith("a=abcdefgh12345 b=abcdefgh", ["abcdefgh", "abcdefgh12345"])).toBe(`a=${REDACTED} b=${REDACTED}`);
  });

  it("applies the pattern rules", () => {
    const samples = [
      "sk-proj-abcdefghijklmnop1234",
      ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].join(""),
      "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
      "AKIAIOSFODNN7EXAMPLE",
      "xoxb-1234567890-abcdefghij",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEow cut off by truncation",
    ];
    for (const secret of samples) {
      const out = redactWith(`before ${secret} after`, []);
      expect(out).not.toContain(secret);
      expect(out).toContain(REDACTED);
    }
  });

  it("does not redact look-alikes inside ordinary words", () => {
    const css = "mask-image-something-long: none; task-runner-configuration-x";
    expect(redactWith(css, [])).toBe(css);
    const corpus = [
      "task-2024-01-15-report",
      "disk-usage-report-v2-final",
      ".desk-layout-grid-2col-wide { }",
      "whisk-ingredient-amount-10x",
      "risk-assessment-matrix-2026",
      "\x1b[32mtask-runner-config-2024\x1b[0m",
      "path\\to\\desk-layout-grid-2col-wide",
      "%22task-2024-01-15-report%22",
      "\\e[1mdisk-usage-report-v2-final",
      "%2520whisk-ingredient-amount-10x",
    ].join("\n");
    expect(redactWith(corpus, [])).toBe(corpus);
  });

  const KEY = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789";
  const GH = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");
  const encoded: ReadonlyArray<readonly [string, string]> = [
    ["URL-encoded space", `Authorization: Bearer%20${KEY}`],
    ["JSON \\n escape", `{"msg":"key:\\n${KEY}"}`],
    ["JSON \\t escape", `"Bearer\\t${KEY}"`],
    ["JSON \\u escape", `{"k":"\\u0022${KEY}"}`],
    ["URL-encoded =", `q=api_key%3D${KEY}`],
    ["ANSI colour", `\x1b[32m${KEY}\x1b[0m`],
    ["ANSI erase", `\x1b[K${KEY}`],
    ["ANSI written as text (JSON)", `"\\u001b[32m${KEY}"`],
    ["ANSI written as text (octal)", `\\033[32m${KEY}`],
    ["ANSI written as text (\\e)", `\\e[32m${KEY}`],
    ["ANSI written as text (\\x1b)", `\\x1b[32m${KEY}`],
    ["ANSI caret notation (cat -v)", `^[[32m${KEY}`],
    ["double URL-encoded space", `Bearer%2520${KEY}`],
    ["double URL-encoded =", `key%253D${KEY}`],
    ["gh URL-encoded", `token%3D${GH}`],
    ["gh ANSI", `\x1b[1m${GH}`],
    ["gh glued", `xx${GH}`],
    ["AWS glued", "keyAKIAIOSFODNN7EXAMPLE"],
    ["AWS followed by letters", "AKIAIOSFODNN7EXAMPLEZZ"],
    ["Slack glued", "tokenxoxb-1234567890-abcdefghij"],
    ["fine-grained PAT glued", "x_github_pat_11ABCDEFG0123456789_abcdefghijklmnop"],
    ["ANSI with ESC stripped (CI log)", `[32m${KEY}[0m`],
    ["8-bit CSI", `\u009b32m${KEY}`],
    ["quoted-printable =3D", `api_key=3D${KEY}`],
    ["underscore glued", `OPENAI_KEY_${KEY}`],
    ["api_ glued", `api_${KEY}`],
    ["hyphen glued", `--key-${KEY}`],
    ["digit glued", `1${KEY}`],
    ["html entity", `&#61;${KEY}`],
    ["plus", `Bearer+${KEY}`],
  ];

  const realShapes: ReadonlyArray<readonly [string, string]> = [
    ["OpenAI legacy", `sk-${"aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3k"}`],
    ["OpenAI project", ["sk-proj-", "Ab3_cD5-eF7gH9iJ1kL3mN5oP7qR9sT1uV3wX5yZ7aB9cD1eF3gH5iJ7kL9mN1oP3"].join("")],
    ["Anthropic", ["sk-ant-api03-", "Zx9_Yw8-Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8Ba7Zx6Yw5Vu4Ts3Rq2Po1NmAA"].join("")],
    ["DeepSeek hex", ["sk-", "3f9a0c71b2d84e6fa5c09b1d2e3f4a5b"].join("")],
    ["OpenRouter", `sk-or-v1-${"0a1b2c3d4e5f60718293a4b5c6d7e8f9".repeat(2)}`],
  ];

  const SHORT = "sk-proj-abcdefghijklmnop1234"; // too short for the glued rule: only the left boundary finds it
  it.each([
    ["JSON \\n escape", `{"msg":"key:\\n${SHORT}"}`],
    ["JSON \\u escape", `"\\u0022${SHORT}"`],
    ["ANSI written as text", `\\x1b[32m${SHORT}`],
    ["URL-encoded space", `Bearer%20${SHORT}`],
    ["double URL-encoded space", `Bearer%2520${SHORT}`],
    ["raw ANSI", `\x1b[1m${SHORT}`],
  ])("redacts a short sk- key after an escape through the left boundary (%s)", (_name, text) => {
    expect(redactWith(text, [])).not.toContain(SHORT);
  });

  it.each(realShapes)("redacts a real key shape glued to a word (%s)", (_name, key) => {
    for (const text of [`task${key}`, `x_${key}`, `\x1b[0m${key}`.slice(1), `9${key}`]) {
      expect(redactWith(text, [])).not.toContain(key.slice(3));
    }
  });

  it("does not redact ordinary words ending in 'sk-', however long the tail", () => {
    const corpus = [
      "task-runner",
      "disk-usage",
      "ask-me-anything",
      "task-runner-configuration-for-production-build-2026",
      "risk-assessment-2026-q4-internationalization-review",
      "disk-usage-report-2026-11-30T12-00-00Z-final-v2",
      "task-ProfilePictureUploaderComponent-spec",
      "desk-3f9a0c71-b2d8-4e6f-a5c0-9b1d2e3f4a5b",
      "--mask-image-something-long-enough-to-pass-32-chars",
      "disk-1234567890123456789-sectors-total-count",
      "mask-layer2backgroundimage",
    ].join("\n");
    expect(redactWith(corpus, [])).toBe(corpus);
  });

  it.each([
    ["many sk- with no digits", "sk-".repeat(200_000)],
    ["one long letter tail", `xsk-${"a".repeat(400_000)}`],
    ["many glued sk- tails", `${"xsk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1".repeat(20_000)}`],
    ["long alternating tail", `xsk-${"a-".repeat(200_000)}`],
  ])("glued sk- rule stays linear (%s)", (_name, input) => {
    const started = performance.now();
    redactWith(input, []);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each(encoded)("redacts a pattern secret after an encoding or glued prefix (%s)", (_name, text) => {
    const out = redactWith(text, []);
    expect(out).toContain(REDACTED);
    for (const secret of [KEY, GH, "AKIAIOSFODNN7EXAMPLE", "xoxb-1234567890-abcdefghij", "github_pat_11ABCDEFG0123456789_abcdefghijklmnop"]) {
      expect(out).not.toContain(secret);
    }
  });
});

describe("createSecretSet", () => {
  const providerKey = "gsk_provider_key_0123456789";
  const token = "fv-local-token-abcdefghijklmnop";

  it("global set: provider keys and tokens everywhere; .env values left alone", () => {
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [providerKey, token, "short"] });
    const text = `key ${providerKey} tok ${token} db ${DB_PASSWORD} short`;
    expect(set.redact(text)).toBe(`key ${REDACTED} tok ${REDACTED} db ${DB_PASSWORD} short`);
  });

  it("command set: .env values only in command output, on top of the global set", () => {
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [providerKey] });
    const output = `DB_PASSWORD=${DB_PASSWORD}\nSTRIPE_KEY=${STRIPE}\nNODE_ENV=development\nAPP_URL=http://localhost:3000\nkey=${providerKey}`;
    expect(set.redactCommandOutput(output)).toBe(
      `DB_PASSWORD=${REDACTED}\nSTRIPE_KEY=${REDACTED}\nNODE_ENV=development\nAPP_URL=http://localhost:3000\nkey=${REDACTED}`,
    );
    expect(set.redact(output)).toContain(DB_PASSWORD);
    expect(set.redact("const mode = 'development';")).toBe("const mode = 'development';");
  });

  it("ignores .env.example values", () => {
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(set.redactCommandOutput("replace-me-with-key-123")).toBe("replace-me-with-key-123");
  });

  it("rebuilds when a .env file changes or a new one appears", async () => {
    let clock = 0;
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => clock });
    expect(set.redactCommandOutput("new-secret-value-9876")).toBe("new-secret-value-9876");
    writeFileSync(project.path(".env"), "NEW=new-secret-value-9876\n");
    const later = new Date(Date.now() + 5_000);
    utimesSync(project.path(".env"), later, later);
    clock += RECHECK_INTERVAL_MS;
    expect(set.redactCommandOutput("new-secret-value-9876")).toBe(REDACTED);
    expect(set.redactCommandOutput(DB_PASSWORD)).toBe(DB_PASSWORD);
    await project.write("apps/web/.env.production", "API=nested-secret-4242-abc\n");
    clock += RECHECK_INTERVAL_MS;
    expect(set.redactCommandOutput("nested-secret-4242-abc")).toBe(REDACTED);
  });

  it("walks the folders at most once per second: a .env in a folder that had none waits for the next walk", async () => {
    let clock = 10_000;
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => clock });
    await project.write("apps/api/.env", "TOKEN=throttled-secret-1234-q\n");
    clock += RECHECK_INTERVAL_MS - 1;
    expect(set.redactCommandOutput("throttled-secret-1234-q")).toBe("throttled-secret-1234-q");
    expect(set.longestSecret).toBe(PATTERN_HOLD_BACK);
    clock += 1;
    expect(set.redactCommandOutput("throttled-secret-1234-q")).toBe(REDACTED);
  });

  it("catches an edit to a known .env file at once, inside the walk window", () => {
    age(project.path(".env"));
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => 0 });
    expect(set.longestSecret).toBe(PATTERN_HOLD_BACK);
    const long = `v2-${"b8".repeat(70)}`;
    writeFileSync(project.path(".env"), `LONG=${long}\n`);
    expect(set.longestSecret).toBe(long.length);
    expect(set.redactCommandOutput(long)).toBe(REDACTED);
  });

  it("catches a pulled .env and a new .env* beside a known one before the next walk (vercel env pull && cat)", async () => {
    await project.write("apps/web/.env", "WEB=web-secret-1111-aaaa\n");
    age(project.root, project.path("apps/web"), project.path(".env"), project.path("apps/web/.env"));
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => 0 });
    expect(set.redactCommandOutput("previous chunk")).toBe("previous chunk");
    writeFileSync(project.path(".env"), `DB_PASSWORD=${DB_PASSWORD}\nB=pulled-secret-9f8e7d6c5b\n`);
    writeFileSync(project.path(".env.development.local"), "C=cloud-secret-0a1b2c3d4e5f\n");
    writeFileSync(project.path("apps/web/.env.local"), "D=nested-pull-2222-bbbb\n");
    expect(set.redactCommandOutput("B=pulled-secret-9f8e7d6c5b\nC=cloud-secret-0a1b2c3d4e5f\nD=nested-pull-2222-bbbb")).toBe(
      `B=${REDACTED}\nC=${REDACTED}\nD=${REDACTED}`,
    );
  });

  it("catches the reviewer's repro with the real clock (rewrite .env, write .env.local, print both)", () => {
    age(project.root, project.path(".env"), project.path(".env.local"));
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(set.redactCommandOutput("previous chunk")).toBe("previous chunk");
    writeFileSync(project.path(".env"), `B=pulled-secret-9f8e7d6c5b\n`);
    writeFileSync(project.path(".env.local"), "C=cloud-secret-0a1b2c3d4e5f\n");
    expect(set.redactCommandOutput("B=pulled-secret-9f8e7d6c5b\nC=cloud-secret-0a1b2c3d4e5f")).toBe(`B=${REDACTED}\nC=${REDACTED}`);
  });

  it("re-stamps at most MAX_HOT_FILES .env* files per call; the rest wait for the walk", async () => {
    for (let i = 0; i < MAX_HOT_FILES + 40; i += 1) await project.write(`many/.env.${i}`, `K${i}=many-secret-${i}-abcd\n`);
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => 0 });
    let lstats = 0;
    fsHooks.afterLstat = () => {
      lstats += 1;
    };
    expect(set.longestSecret).toBe(PATTERN_HOLD_BACK);
    fsHooks.afterLstat = undefined;
    // The root and the folders of the hot files ("." and "many"), plus at most MAX_HOT_FILES files.
    expect(lstats).toBeLessThanOrEqual(MAX_HOT_FILES + 2);
  });

  it.skipIf(isWin)("does not list a watched folder that was swapped for a symlink before the next walk", async () => {
    await project.write("apps/api/.env", "API=api-secret-3333-cccc\n");
    await project.writeOutside("elsewhere/.env.local", "OUT=outside-secret-4444-dddd\n");
    await project.writeOutside("elsewhere/.env", "OUT2=outside-secret-5555-eeee\n");
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => 0 });
    renameSync(project.path("apps/api"), project.path("apps/api-old"));
    await project.symlink(join(project.outside, "elsewhere"), "apps/api", "dir");
    const text = "outside-secret-4444-dddd outside-secret-5555-eeee api-secret-3333-cccc";
    expect(set.redactCommandOutput(text)).toBe(`outside-secret-4444-dddd outside-secret-5555-eeee ${REDACTED}`);
  });

  it("refresh() re-checks at once, inside the throttle window", async () => {
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => 0 });
    expect(set.redactCommandOutput("fresh-secret-5678-zz")).toBe("fresh-secret-5678-zz");
    await project.write("apps/fresh/.env.production", "FRESH=fresh-secret-5678-zz\n");
    expect(set.redactCommandOutput("fresh-secret-5678-zz")).toBe("fresh-secret-5678-zz");
    set.refresh();
    expect(set.redactCommandOutput("fresh-secret-5678-zz")).toBe(REDACTED);
  });

  it("reads only regular files inside the root, at most 64 KB", async () => {
    await project.writeOutside("real.env", "OUT=outside-secret-1234-x\n");
    await project.symlink(join(project.outside, "real.env"), ".env.linked");
    await project.write(".env.big", `${"# padding line\n".repeat(5_000)}LATE=late-secret-5555-zz\n`);
    await project.write(".env.head", `EARLY=early-secret-7777-yy\n${"# padding\n".repeat(10_000)}`);
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(set.redactCommandOutput("outside-secret-1234-x")).toBe("outside-secret-1234-x");
    expect(set.redactCommandOutput("late-secret-5555-zz")).toBe("late-secret-5555-zz");
    expect(set.redactCommandOutput("early-secret-7777-yy")).toBe(REDACTED);
  });

  it("harvests .env files three folders down and past 64 sibling folders", () => {
    mkdirSync(project.path("services/api/config"), { recursive: true });
    writeFileSync(project.path("services/api/config/.env"), "DB=deep-secret-1234-abc\n");
    for (let i = 0; i < 70; i += 1) mkdirSync(project.path(`pkg-${String(i).padStart(2, "0")}`));
    mkdirSync(project.path("zz-service"));
    writeFileSync(project.path("zz-service/.env"), "DB=wide-secret-1234-abc\n");
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(set.redactCommandOutput("deep-secret-1234-abc")).toBe(REDACTED);
    expect(set.redactCommandOutput("wide-secret-1234-abc")).toBe(REDACTED);
  });

  it.skipIf(isWin)("does not hang on a FIFO named .env.pipe", async () => {
    execFileSync("mkfifo", [project.path(".env.pipe")]);
    const started = Date.now();
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(set.redactCommandOutput(DB_PASSWORD)).toBe(REDACTED);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("longestSecret covers literal secrets and the pattern hold-back", () => {
    const long = `x${"y1".repeat(80)}`;
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [long] });
    expect(set.longestSecret).toBe(long.length);
    const plain = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
    expect(plain.longestSecret).toBe(PATTERN_HOLD_BACK);
  });

  it("longestSecret follows a .env change without a redactCommandOutput call first", () => {
    let clock = 0;
    const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => clock });
    expect(set.longestSecret).toBe(PATTERN_HOLD_BACK);
    const long = `v1-${"a9".repeat(70)}`;
    writeFileSync(project.path(".env.local"), `LONG=${long}\n`);
    const later = new Date(Date.now() + 5_000);
    utimesSync(project.path(".env.local"), later, later);
    clock += RECHECK_INTERVAL_MS;
    expect(set.longestSecret).toBe(long.length);
  });

  it("globalSecretsFrom collects resolved keys and tokens", () => {
    expect(
      globalSecretsFrom({
        keys: { GROQ_API_KEY: { value: providerKey, source: "file" }, GEMINI_API_KEY: { value: "AIzaEnvValue12345", source: "env" } },
        configToken: token,
        ephemeralToken: "ephemeral-abcdef-123456",
      }),
    ).toEqual([providerKey, "AIzaEnvValue12345", token, "ephemeral-abcdef-123456"]);
  });
});

describe("readEnvFile", () => {
  const openedPaths = (): readonly string[] => vi.mocked(openSync).mock.calls.map((call) => String(call[0]));

  it("never opens a folder, a symlink or a FIFO (lstat decides first)", async () => {
    const targets = [await project.mkdir("dir.env"), await project.symlink(".env.local", "linked.env")];
    if (!isWin) {
      execFileSync("mkfifo", [project.path("pipe.env")]);
      targets.push(project.path("pipe.env"));
    }
    for (const target of targets) expect(readEnvFile(target)).toBeUndefined();
    expect(openedPaths().filter((p) => targets.includes(p))).toEqual([]);
  });

  it("refuses a file swapped for another one between lstat and open", async () => {
    const target = project.path(".env.local");
    const other = await project.write("other.txt", "SWAPPED=swapped-secret-0000-zz\n");
    fsHooks.afterLstat = (p) => {
      if (p !== target) return;
      fsHooks.afterLstat = undefined;
      renameSync(other, target);
    };
    expect(readEnvFile(target)).toBeUndefined();
    expect(openedPaths()).toContain(target);
  });

  it.skipIf(isWin)("opens read-only, without following a symlink and without blocking", () => {
    expect(readEnvFile(project.path(".env.local"))).toBe(`STRIPE_KEY="${STRIPE}"\n`);
    const flags = Number(vi.mocked(openSync).mock.calls.at(-1)?.[1]);
    expect(flags & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    expect(flags & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
    expect(flags & (constants.O_WRONLY | constants.O_RDWR)).toBe(0);
  });

  it("reads a regular file", async () => {
    expect(readEnvFile(project.path(".env.local"))).toBe(`STRIPE_KEY="${STRIPE}"\n`);
  });

  it("refuses a symlink, even to a regular .env inside the root", async () => {
    const linked = await project.symlink(".env.local", "linked.env");
    expect(readEnvFile(linked)).toBeUndefined();
  });

  it("refuses a folder and a missing file", async () => {
    expect(readEnvFile(await project.mkdir("dir.env"))).toBeUndefined();
    expect(readEnvFile(project.path("missing.env"))).toBeUndefined();
  });

  it.skipIf(isWin)("refuses a FIFO without blocking", () => {
    execFileSync("mkfifo", [project.path("pipe.env")]);
    const started = Date.now();
    expect(readEnvFile(project.path("pipe.env"))).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("exactStats (Windows reads stamps through a handle)", () => {
  const openedPaths = (): readonly string[] => vi.mocked(openSync).mock.calls.map((call) => String(call[0]));
  const byPath = (p: string): Fs.BigIntStats => lstatSync(p, { bigint: true });

  it("asks an open handle for a folder and a regular file (fail closed: an edited .env is never missed)", async () => {
    const folder = await project.mkdir("apps");
    const file = project.path(".env.local");
    for (const p of [folder, file]) {
      const stats = exactStats(p, byPath(p), true);
      expect(stats.ino).toBe(byPath(p).ino);
      expect(stats.mtimeNs).toBe(byPath(p).mtimeNs);
    }
    expect(openedPaths()).toEqual([folder, file]);
  });

  it("is wired into the walk and per-call checks: on Windows the root, watched folders and .env files are stamped through a handle", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      await project.write("apps/web/.env", "WEB=web-secret-1111-aaaa\n");
      const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => 0 });
      vi.mocked(openSync).mockClear();
      set.refresh();
      expect(openedPaths()).toContain(project.root);
      // The walk itself (where a new .env in a folder that had none is found) stamps through a handle.
      expect(openedPaths()).toContain(project.path("apps"));
      expect(openedPaths()).toContain(project.path("apps/web"));
      expect(openedPaths()).toContain(project.path("apps/web/.env"));
      vi.mocked(openSync).mockClear();
      expect(set.redactCommandOutput("x")).toBe("x");
      expect(openedPaths()).toContain(project.path("apps/web"));
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
    }
  });

  it("never opens a link or a FIFO, and keeps the by-path answer", async () => {
    const linked = await project.symlink(".env.local", "linked.env");
    const targets = [linked];
    if (!isWin) {
      execFileSync("mkfifo", [project.path("pipe.env")]);
      targets.push(project.path("pipe.env"));
    }
    for (const target of targets) {
      const before = byPath(target);
      expect(exactStats(target, before, true)).toBe(before);
    }
    expect(openedPaths()).toEqual([]);
  });

  it("keeps the by-path answer when the open fails, and opens nothing off Windows by default", async () => {
    const locked = await project.mkdir("locked");
    const before = byPath(locked);
    vi.mocked(openSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    });
    expect(exactStats(locked, before, true)).toBe(before);
    vi.mocked(openSync).mockClear();
    if (!isWin) {
      expect(exactStats(locked, before)).toBe(before);
      expect(openedPaths()).toEqual([]);
    }
  });
});

describe("the [redacted] write guard", () => {
  it("refuses content that adds a marker", () => {
    expect(redactedMarkerError("const a = 1;", `const key = "${REDACTED}";`)).toBe(REDACTED_MARKER_ERROR);
    expect(redactedMarkerError(undefined, `KEY=${REDACTED}`)).toBe(REDACTED_MARKER_ERROR);
    expect(redactedMarkerError(`a ${REDACTED}`, `a ${REDACTED} b ${REDACTED}`)).toBe(REDACTED_MARKER_ERROR);
  });

  it("allows markers already in the file and content without one", () => {
    expect(redactedMarkerError(`docs mention ${REDACTED}`, `docs still mention ${REDACTED}`)).toBeUndefined();
    expect(redactedMarkerError(undefined, "plain")).toBeUndefined();
  });

  it("has the spec's message", () => {
    expect(REDACTED_MARKER_ERROR).toBe('Your content contains "[redacted]", a placeholder for a secret. Keep the original text or ask the user for the value.');
  });
});
