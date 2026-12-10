/**
 * The suite must never touch the developer's real ~/.freevibe: vitest.config.ts gives every run its
 * own empty home folder on macOS and Linux.
 */
import { homedir, tmpdir } from "node:os";
import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("test home folder", () => {
  it.skipIf(process.platform === "win32")("is a temporary folder, not the developer's own", () => {
    expect(realpathSync(homedir()).startsWith(realpathSync(tmpdir()))).toBe(true);
    expect(homedir()).toContain("freevibe-test-home-");
  });
});
