import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../../src/catalog/load.js";
import { createHostExecutor } from "../../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { runHeadless } from "../../src/agent/headless.js";
import { testConfig } from "../helpers/fixtures.js";
import { createTempProject } from "../helpers/temp-project.js";

const live = process.env.FREEVIBE_LIVE_E2E === "1";
const cases = [
  { name: "Kilo without credentials", provider: "kilo", model: "freevibe/agent", thinking: false },
  { name: "local Ollama, thinking off", provider: "ollama", model: "freevibe/agent-local", thinking: false },
  { name: "local Ollama, thinking on", provider: "ollama", model: "freevibe/agent-local", thinking: true },
] as const;

const prompt = [
  "Work in this empty project. Use the file tools to create slugify.mjs and slugify.test.mjs.",
  "Export function slugify from slugify.mjs. It should lowercase text, remove accents, replace groups of non-alphanumeric characters with one hyphen, and trim leading/trailing hyphens.",
  'Use Node\'s node:test and node:assert/strict in slugify.test.mjs. Include cases for "¡Hola, Café!" → "hola-cafe" and "__" → "".',
  "Use only file tools. Finish after creating both files. Return a brief summary.",
].join(" ");

describe.skipIf(!live)("live agent file-tool smoke", () => {
  it.each(cases)("creates a small project via $name", async ({ provider, model, thinking, name }) => {
    const project = await createTempProject();
    const catalog = await loadCatalogFrom(bundledCatalogDir());
    const config = testConfig({
      disabledProviders: catalog.providers.filter(({ id }) => id !== provider).map(({ id }) => id),
      ...(provider === "ollama" ? { localModel: "qwen3.5:latest" } : {}),
    });
    const gateway = await startEmbeddedGateway({
      load: async () => ({ catalog, config, keys: {} }),
      local: { numCtx: 16_384, thinking },
      usagePath: false,
    });
    try {
      const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
      const seen = new Set<string>();
      const failures: string[] = [];
      const result = await runHeadless({
        gateway, executor, prompt, lang: "en", model, allowEdits: true, stepCap: 20, signal: AbortSignal.timeout(thinking ? 420_000 : 210_000),
        emit(event) {
          if (event.type === "answer") seen.add(`${event.origin.provider}/${event.origin.served ?? event.origin.model}`);
          if (event.type === "error") failures.push(event.error.kind);
        },
      });
      const totals = gateway.usage().events(0);
      const attempts = totals.filter(({ k }) => k === "req").length;
      const promptTokens = totals.reduce((sum, event) => sum + (event.k === "tok" || event.k === "req" ? event.pt ?? 0 : 0), 0);
      process.stdout.write(`${JSON.stringify({ name, code: result.code, ...result.summary, served: [...seen], failures, attempts, promptTokens })}\n`);
      expect(result.code).toBe(0);
      expect([...seen].some((target) => target.startsWith(`${provider}/`))).toBe(true);
      expect(attempts).toBeLessThanOrEqual(20);
      expect(await readFile(project.path("slugify.mjs"), "utf8")).toMatch(/export\s+(?:function|const)\s+slugify/);
      expect(await readFile(project.path("slugify.test.mjs"), "utf8")).toContain("node:test");
    } finally {
      await gateway.close();
      await project.cleanup();
    }
  }, 435_000);
});
