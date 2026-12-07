import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectApi, type ConnectApp, type ConnectDeps } from "../src/app/commands/connect.js";
import { readStoredKeys } from "../src/lib/keys.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { OPENROUTER_KEY_URL } from "../src/usage/openrouter-key.js";
import { catalog, plain, viewContext } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";
import { fakeFetch, headerValue, jsonResponse, useTempHome } from "./helpers/catalog-files.js";

const FAKE_OR_KEY = `sk-or-v1-${"0".repeat(64)}`;
const GOOD_OR_KEY = `sk-or-v1-${"1".repeat(64)}`;

const openrouterFetch = fakeFetch((url, init) => {
  if (url === OPENROUTER_KEY_URL) {
    return headerValue(init, "authorization") === `Bearer ${GOOD_OR_KEY}`
      ? jsonResponse({ data: { limit: 20, limit_remaining: 12.5, usage: 7.5, is_free_tier: false } })
      : jsonResponse({ error: { message: "User not found." } }, 401);
  }
  return jsonResponse({ data: [] });
});

interface Fake {
  readonly app: ConnectApp;
  readonly committed: string[];
  readonly prompts: ChoicePrompt<unknown>[];
  readonly events: string[];
}

/** Lines typed in order; choices answered by option value (undefined = Esc). */
function fakeApp(lines: readonly string[], choices: readonly unknown[] = []): Fake {
  const typed = [...lines];
  const answers = [...choices];
  const committed: string[] = [];
  const prompts: ChoicePrompt<unknown>[] = [];
  const events: string[] = [];
  const runtime: Runtime = { catalog, config: testConfig(), keys: {} };
  const app: ConnectApp = {
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { committed.push(...plain(rows)); },
    restartGateway: async () => { events.push("restart"); },
    roleAssignments: () => ({}),
    gateway: { runtime: () => runtime },
    screen: {
      readLine: async () => { events.push("readLine"); return typed.shift(); },
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        prompts.push(prompt as ChoicePrompt<unknown>);
        const wanted = answers.shift();
        const option = prompt.options.find((item) => item.value === wanted);
        return option ? option.value : prompt.cancelValue;
      },
    },
  };
  return { app, committed, prompts, events };
}

function deps(events: string[]): ConnectDeps {
  return { fetchImpl: openrouterFetch, openUrl: (url) => { events.push(`open ${url}`); return true; } };
}

let cleanup: () => Promise<void>;
beforeEach(async () => { ({ cleanup } = await useTempHome()); });
afterEach(async () => { vi.restoreAllMocks(); await cleanup(); });

describe("/apis key flow", () => {
  it("rejects a fake OpenRouter key, saves nothing and offers a retry instead of a check mark", async () => {
    const fake = fakeApp([FAKE_OR_KEY], [undefined]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(await readStoredKeys()).toEqual({});
    const text = fake.committed.join("\n");
    expect(text).toContain("rechazado");
    expect(text).not.toContain("✓");
    expect(fake.prompts.at(-1)?.options.map((option) => option.value)).toContain(true);
    expect(fake.events).not.toContain("restart");
  });

  it("opens the key page before asking for the key", async () => {
    const fake = fakeApp([""]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(fake.events.slice(0, 2)).toEqual(["open https://openrouter.ai/settings/keys", "readLine"]);
  });

  it("saves a good OpenRouter key after a retry and shows its credit", async () => {
    const fake = fakeApp([FAKE_OR_KEY, GOOD_OR_KEY], [true]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(await readStoredKeys()).toEqual({ OPENROUTER_API_KEY: GOOD_OR_KEY });
    const text = fake.committed.join("\n");
    expect(text).toContain("✓ OpenRouter conectada · clave comprobada");
    expect(text).toContain("quedan $12.50 de $20.00");
    expect(fake.events).toContain("restart");
  });

  it("does not take a typed command as a key", async () => {
    const fake = fakeApp(["/modo auto", ""]);
    await connectApi(fake.app, "kilo", deps(fake.events));
    expect(await readStoredKeys()).toEqual({});
    expect(fake.committed.join("\n")).toContain("no parece una clave");
  });

  it("checks the key pattern before calling the provider", async () => {
    const fake = fakeApp(["gsk-wrong-prefix-123456", ""]);
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    await connectApi(fake.app, "openrouter", { fetchImpl, openUrl: () => false });
    expect(fetchImpl.calls).toHaveLength(0);
  });
});

describe("/conectar picker", () => {
  const values = (prompt: ChoicePrompt<unknown> | undefined): unknown[] => (prompt?.options ?? []).map((option) => option.value);
  const labelOf = (prompt: ChoicePrompt<unknown> | undefined, value: string): string =>
    plain(prompt?.options.filter((option) => option.value === value).flatMap((option) => [option.label, ...(option.detail ? [option.detail] : [])]) ?? []).join(" ");

  it("puts OpenRouter first as the recommended one-key option and the custom API last", async () => {
    const fake = fakeApp([], [undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    const order = values(fake.prompts[0]);
    expect(order[0]).toBe("openrouter");
    expect(order.at(-2)).toBe("custom");
    expect(order.at(-3)).toBe("ollama");
    expect(labelOf(fake.prompts[0], "openrouter")).toContain("Recomendado · OpenRouter — 1 clave: modelos gratis y de pago con precio");
    expect(labelOf(fake.prompts[0], "openrouter")).toContain("gratis+pago");
  });

  it("lists free tiers before cheap paid, then Anthropic and OpenAI, and keeps every provider", async () => {
    const fake = fakeApp([], [undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    const order = values(fake.prompts[0]).map(String);
    const at = (id: string): number => order.indexOf(id);
    expect(at("gemini")).toBeLessThan(at("groq"));
    expect(at("groq")).toBeLessThan(at("deepseek"));
    expect(at("deepseek")).toBeLessThan(at("anthropic"));
    expect(at("anthropic")).toBeLessThan(at("openai"));
    for (const provider of catalog.providers) expect(order).toContain(provider.id);
    expect(labelOf(fake.prompts[0], "gemini")).toContain("gratis");
    expect(labelOf(fake.prompts[0], "deepseek")).toContain("pago");
  });

  it("shows that Kilo already works without a key", async () => {
    const fake = fakeApp([], [undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    expect(labelOf(fake.prompts[0], "kilo")).toContain("funciona sin clave");
  });

  it("prints the provider list for an unknown id", async () => {
    const fake = fakeApp([]);
    await connectApi(fake.app, "foo", deps(fake.events));
    const text = fake.committed.join("\n");
    expect(text).toContain("foo");
    expect(text).toContain("openrouter");
    expect(text).toContain("gemini");
    expect(text).not.toContain("funciona sin clave API");
  });
});
