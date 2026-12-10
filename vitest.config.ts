import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

/**
 * A test that does not set FREEVIBE_HOME would use the developer's real ~/.freevibe (the suite left
 * `locks/sessions/*.lock`, `sessions/` and `sandboxes/` there). On macOS and Linux the home folder comes
 * from HOME, so every run gets an empty one. Windows reads USERPROFILE and is left as it is.
 */
const testHome = mkdtempSync(join(tmpdir(), "freevibe-test-home-"));

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    environment: "node",
    testTimeout: 15_000,
    env: { HOME: testHome },
  },
});
