/**
 * Proveedores › Probar (web spec §9.5, P38, P95): the non-interactive core of `freevibe test`. The same
 * checks (`checkProvider`, `chatCheck` from commands/test.ts) run for every ready provider, or one, and each
 * row is recorded as it finishes. One run at a time per process; the latest run stays readable until the
 * next one starts. Until S5's `/app/api/events` carries `test-result`, the page reads the run.
 */
import { chatCheck, chatModel, checkProvider } from "../../commands/test.js";
import type { Provider } from "../../catalog/schema.js";
import type { FetchLike } from "../../gateway/upstream.js";
import type { Runtime } from "../../lib/runtime.js";
import { readyAccess, readyProviders } from "../../providers/readiness.js";
import type { ProviderTestRowWire, ProviderTestRun } from "../protocol-admin.js";

export interface TestRunOptions {
  readonly runtime: Runtime;
  readonly only?: string;
  readonly chat: boolean;
  readonly fetchImpl?: FetchLike;
  readonly redact: (text: string) => string;
  readonly clock: () => number;
}

export interface TestRunner {
  current(): ProviderTestRun;
  running(): boolean;
  /** Starts a run in the background; resolves when every row is in. */
  start(options: TestRunOptions): Promise<void>;
}

/** The providers `freevibe test [provider]` would test. */
export function testTargets(runtime: Runtime, only: string | undefined): readonly Provider[] {
  if (only === undefined) return readyProviders(runtime);
  const single = runtime.catalog.providers.find((provider) => provider.id === only);
  return single !== undefined && readyAccess(single, runtime) !== undefined ? [single] : [];
}

async function testOne(provider: Provider, options: TestRunOptions): Promise<ProviderTestRowWire> {
  const fetchOptions = options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {};
  const result = await checkProvider(provider, options.runtime, fetchOptions);
  const base: ProviderTestRowWire = {
    provider: provider.id,
    name: provider.name,
    verdict: result.verdict,
    ms: result.latencyMs,
    ...(result.detail !== undefined ? { detail: options.redact(result.detail) } : {}),
    ...(result.detailText !== undefined ? { detailText: { es: options.redact(result.detailText.es), en: options.redact(result.detailText.en) } } : {}),
  };
  const access = readyAccess(provider, options.runtime);
  const model = chatModel(provider, options.runtime);
  if (!options.chat || result.verdict !== "ok" || access === undefined || model === undefined) return base;
  const chat = await chatCheck(provider, access, model, fetchOptions);
  return { ...base, chat: { verdict: chat.verdict, ms: chat.latencyMs, model: chat.model, ...(chat.detail !== undefined ? { detail: options.redact(chat.detail) } : {}) } };
}

export function createTestRunner(): TestRunner {
  let run: ProviderTestRun = { state: "idle", chat: false, rows: [] };
  return {
    current: () => run,
    running: () => run.state === "running",
    async start(options) {
      run = { state: "running", chat: options.chat, startedAt: options.clock(), rows: [] };
      const started = run.startedAt;
      await Promise.all(testTargets(options.runtime, options.only).map(async (provider) => {
        const row = await testOne(provider, options);
        if (run.startedAt === started) run = { ...run, rows: [...run.rows, row] };
      }));
      if (run.startedAt === started) run = { ...run, state: "done" };
    },
  };
}
