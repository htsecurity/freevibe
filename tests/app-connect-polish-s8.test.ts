/**
 * S8-R3-01: a running TUI checks a custom API's name against the config on disk, not the gateway runtime it
 * loaded at start: a custom API the web saved meanwhile is neither replaced nor has its stored key
 * overwritten. Temp home; no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectCustomApi, type ConnectApp } from "../src/app/commands/connect.js";
import { customProviderSchema, loadConfig, updateConfig } from "../src/lib/config.js";
import { readStoredKeys, setStoredKey } from "../src/lib/keys.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { catalog, plain, viewContext } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";
import { useTempHome } from "./helpers/catalog-files.js";

let cleanup: () => Promise<void>;
beforeEach(async () => { ({ cleanup } = await useTempHome()); });
afterEach(async () => { await cleanup(); });

function fakeApp(lines: readonly string[], choices: readonly unknown[]): { readonly app: ConnectApp; readonly committed: string[] } {
  const typed = [...lines];
  const answers = [...choices];
  const committed: string[] = [];
  // The runtime the TUI loaded at start: no custom API yet.
  const runtime: Runtime = { catalog, config: testConfig(), keys: {} };
  const app: ConnectApp = {
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { committed.push(...plain(rows)); },
    restartGateway: async () => undefined,
    roleAssignments: () => ({}), state: { modelTeam: true },
    gateway: { runtime: () => runtime },
    screen: {
      readLine: async () => typed.shift(),
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        const wanted = answers.shift();
        const option = prompt.options.find((item) => item.value === wanted);
        return option ? option.value : prompt.cancelValue;
      },
    },
  };
  return { app, committed };
}

describe("/apis custom API names across clients (S8-R3-01)", () => {
  it("a custom API the web saved after the TUI started is not replaced, and its key stays", async () => {
    const web = customProviderSchema.parse({ id: "su-api", name: "Su API", protocol: "openai", baseUrl: "https://su.example/v1", tier: "paid", keyEnv: "SU_API_API_KEY", models: [{ id: "m", label: "m", tags: ["coder"] }] });
    await updateConfig({ customProviders: [web] });
    await setStoredKey("SU_API_API_KEY", "sk-good-webweb-0123456789");
    const fake = fakeApp(["su.api", "https://tui.example/v1", "sk-good-tuitui-0123456789", "m2"], ["openai", "paid"]);
    await connectCustomApi(fake.app);
    expect(fake.committed.join("\n")).toContain("Su API");
    expect(fake.committed.join("\n")).not.toContain("✓");
    expect((await loadConfig()).customProviders.map((custom) => custom.name)).toEqual(["Su API"]);
    expect((await readStoredKeys()).SU_API_API_KEY).toBe("sk-good-webweb-0123456789");
  });
});
