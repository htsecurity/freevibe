/** SC-18 audit log: 0600 JSONL in a 0700 folder, redacted, terminal-stripped, rotated at the size cap. */
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAuditLog } from "../src/web/audit.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-audit-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("audit log", () => {
  it("appends one redacted JSON line per event, file 0600", async () => {
    const file = join(dir, "home", "app-audit.jsonl");
    const audit = createAuditLog({ file, redact: (text) => text.replaceAll("SECRET-123", "[redacted]"), clock: () => 42 });
    await audit.write("auth.exchange", { result: "ok" });
    await audit.write("token.show", { note: "has SECRET-123 and \u001b[31mred" });
    const lines = (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      { at: 42, event: "auth.exchange", result: "ok" },
      { at: 42, event: "token.show", note: "has [redacted] and red" },
    ]);
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "home"))).mode & 0o777).toBe(0o700);
    }
  });

  it("rotates to .1 when the next line would pass the cap", async () => {
    const file = join(dir, "app-audit.jsonl");
    const audit = createAuditLog({ file, redact: (text) => text, clock: () => 1, maxBytes: 200 });
    for (let index = 0; index < 6; index += 1) await audit.write("auth.mint", { index, pad: "x".repeat(40) });
    const current = await readFile(file, "utf8");
    const rotated = await readFile(`${file}.1`, "utf8");
    expect(current.length).toBeLessThanOrEqual(200);
    expect(rotated.length).toBeGreaterThan(0);
    expect(`${rotated}${current}`).toContain('"index":5');
  });

  it("never throws into the request path when the file cannot be written", async () => {
    const audit = createAuditLog({ file: join(dir, "missing-file-as-dir", "\u0000bad"), redact: (text) => text, clock: () => 1 });
    await expect(audit.write("auth.logout", {})).resolves.toBeUndefined();
  });
});
