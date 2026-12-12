import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

/**
 * A test that does not set FREEVIBE_HOME would use the developer's real ~/.freevibe (the suite left
 * `locks/sessions/*.lock`, `sessions/` and `sandboxes/` there). Every run gets an empty home: os.homedir()
 * reads HOME on macOS and Linux and USERPROFILE on Windows, so both are set (playwright.config.ts does the same).
 */
const testHome = mkdtempSync(join(tmpdir(), "freevibe-test-home-"));

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    environment: "node",
    testTimeout: 15_000,
    // No test reaches the owner's real Ollama on 11434 (it saturates the Mac): fetch to it is refused.
    setupFiles: ["tests/helpers/no-real-ollama.ts"],
    // FREEVIBE_HOME too (empty counts as unset): an outer one, a developer's moved home or a scratch folder,
    // must not become the folder a test falls back to.
    env: { HOME: testHome, USERPROFILE: testHome, FREEVIBE_HOME: "" },
  },
});
