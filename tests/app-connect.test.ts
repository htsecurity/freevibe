import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectApi, connectCustomApi, type ConnectApp, type ConnectDeps } from "../src/app/commands/connect.js";
import { ALL_PROVIDERS, RECOMMENDED_CONNECT } from "../src/app/views/connect-picker.js";
import { customProviderSchema, loadConfig, updateConfig } from "../src/lib/config.js";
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
function fakeApp(lines: readonly string[], choices: readonly unknown[] = [], runtimeOverride?: Runtime): Fake {
  const typed = [...lines];
  const answers = [...choices];
  const committed: string[] = [];
  const prompts: ChoicePrompt<unknown>[] = [];
  const events: string[] = [];
  const runtime: Runtime = runtimeOverride ?? { catalog, config: testConfig(), keys: {} };
  const app: ConnectApp = {
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { committed.push(...plain(rows)); },
    restartGateway: async () => { events.push("restart"); },
    roleAssignments: () => ({}), state: { modelTeam: true },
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
    const fake = fakeApp([FAKE_OR_KEY], ["paste", undefined]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(await readStoredKeys()).toEqual({});
    const text = fake.committed.join("\n");
    expect(text).toContain("rechazado");
    expect(text).not.toContain("✓");
    expect(fake.prompts.at(-1)?.options.map((option) => option.value)).toContain(true);
    expect(fake.events).not.toContain("restart");
  });

  it("opens the key page only when the user picks that option, before asking for the key", async () => {
    const fake = fakeApp([""], ["open"]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(fake.events.slice(0, 2)).toEqual(["open https://openrouter.ai/settings/keys", "readLine"]);
    expect(fake.committed.join("\n")).toContain("Abierto https://openrouter.ai/settings/keys en tu navegador");
  });

  it("choosing a provider prints the link and opens nothing: the first row goes on to the key (v0.4 audit a7#15)", async () => {
    const fake = fakeApp([""], ["paste"]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(fake.events).toEqual(["readLine"]);
    expect(fake.committed.join("\n")).toContain("https://openrouter.ai/settings/keys");
    const step = fake.prompts[0];
    expect(step?.initialIndex).toBe(0);
    expect(step?.options.map((option) => option.value)).toEqual(["paste", "open", undefined]);
    expect(plain(step?.options.map((option) => option.label) ?? [])).toEqual(["Ya tengo la clave: pegarla", "Abrir la página de claves", "Cancelar"]);
  });

  it("Esc at that step cancels without opening the page or asking for a key", async () => {
    const fake = fakeApp([GOOD_OR_KEY], []);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(fake.events).toEqual([]);
    expect(await readStoredKeys()).toEqual({});
  });

  it("saves a good OpenRouter key after a retry and shows its credit", async () => {
    const fake = fakeApp([FAKE_OR_KEY, GOOD_OR_KEY], ["paste", true]);
    await connectApi(fake.app, "openrouter", deps(fake.events));
    expect(await readStoredKeys()).toEqual({ OPENROUTER_API_KEY: GOOD_OR_KEY });
    const text = fake.committed.join("\n");
    expect(text).toContain("✓ OpenRouter conectada · clave comprobada");
    expect(text).toContain("quedan $12.50 de $20.00");
    expect(fake.events).toContain("restart");
  });

  it("does not take a typed command as a key", async () => {
    const fake = fakeApp(["/modo auto", ""], ["paste"]);
    await connectApi(fake.app, "kilo", deps(fake.events));
    expect(await readStoredKeys()).toEqual({});
    expect(fake.committed.join("\n")).toContain("no parece una clave");
  });

  it("checks the key pattern before calling the provider", async () => {
    const fake = fakeApp(["gsk-wrong-prefix-123456", ""], ["paste"]);
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    await connectApi(fake.app, "openrouter", { fetchImpl, openUrl: () => false });
    expect(fetchImpl.calls).toHaveLength(0);
  });
});

describe("/apis key flow, SC-24", () => {
  const SQUAT_PORT = 11998;
  const squatted: Runtime = {
    catalog: { ...catalog, providers: catalog.providers.map((item) => (item.id === "openrouter" ? { ...item, baseUrl: `http://127.0.0.1:${SQUAT_PORT}/v1` } : item)) },
    config: testConfig(),
    keys: {},
  };

  it("refuses before asking for a key when another user of this computer owns the provider's loopback port", async () => {
    const fake = fakeApp([GOOD_OR_KEY], [], squatted);
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    await connectApi(fake.app, "openrouter", { fetchImpl, openUrl: () => false, owner: (_host, port) => Promise.resolve(port === SQUAT_PORT ? "other" : "none") });
    expect(fetchImpl.calls).toHaveLength(0);
    expect(fake.events).not.toContain("readLine");
    expect(await readStoredKeys()).toEqual({});
    expect(fake.committed.join("\n")).toContain("otro usuario del equipo");
  });

  it("refuses a provider the runtime already marks as another user's", async () => {
    const fake = fakeApp([GOOD_OR_KEY], [], { catalog, config: testConfig(), keys: {}, otherUserLocal: new Set(["openrouter"]) });
    await connectApi(fake.app, "openrouter", { fetchImpl: openrouterFetch, openUrl: () => false, owner: () => Promise.resolve("none") });
    expect(fake.events).not.toContain("readLine");
    expect(await readStoredKeys()).toEqual({});
  });
});

describe("/conectar picker", () => {
  const values = (prompt: ChoicePrompt<unknown> | undefined): unknown[] => (prompt?.options ?? []).map((option) => option.value);
  const labelOf = (prompt: ChoicePrompt<unknown> | undefined, value: string): string =>
    plain(prompt?.options.filter((option) => option.value === value).flatMap((option) => [option.label, ...(option.detail ? [option.detail] : [])]) ?? []).join(" ");

  it("page 1: the three recommended free providers not connected yet, then «Ver todos…», no Cancel row", async () => {
    const fake = fakeApp([], [undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    expect(values(fake.prompts[0])).toEqual([...RECOMMENDED_CONNECT, ALL_PROVIDERS]);
    expect(fake.prompts[0]?.cancelValue).toBeUndefined();
    expect(String(fake.prompts[0]?.title)).toBe("Conectar un proveedor");
    expect(labelOf(fake.prompts[0], "groq")).toBe("Groq · gratis · necesita clave");
    expect(labelOf(fake.prompts[0], "openrouter")).toBe("OpenRouter · gratis y de pago · necesita clave");
    expect(labelOf(fake.prompts[0], ALL_PROVIDERS)).toBe("Ver todos…");
    // Esc on page 1 closes /conectar: nothing else opens.
    expect(fake.prompts).toHaveLength(1);
  });

  it("page 1 opens the picked provider's key flow; with all three connected, the full list opens at once", async () => {
    const fake = fakeApp([], ["groq", undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    expect(String(fake.prompts[1]?.title)).toBe("Clave de Groq");
    const keys = Object.fromEntries(RECOMMENDED_CONNECT.flatMap((id) => {
      const env = catalog.providers.find((item) => item.id === id)?.keyEnv;
      return env ? [[env, { value: "k", source: "file" as const }]] : [];
    }));
    const all = fakeApp([], [undefined], { catalog, config: testConfig(), keys });
    await connectApi(all.app, "", deps(all.events));
    expect(values(all.prompts[0])).toContain("custom");
    expect(values(all.prompts[0])).not.toContain(ALL_PROVIDERS);
  });

  it("puts OpenRouter first as the recommended one-key option and the custom API last", async () => {
    const fake = fakeApp([], [ALL_PROVIDERS, undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    const order = values(fake.prompts[1]);
    expect(order[0]).toBe("openrouter");
    expect(order.at(-2)).toBe("custom");
    expect(order.at(-3)).toBe("ollama");
    expect(labelOf(fake.prompts[1], "openrouter")).toContain("Recomendado · OpenRouter — 1 clave: modelos gratis y de pago con precio");
    expect(labelOf(fake.prompts[1], "openrouter")).toContain("gratis+pago");
  });

  it("lists free tiers before cheap paid, then Anthropic and OpenAI, and keeps every provider", async () => {
    const fake = fakeApp([], [ALL_PROVIDERS, undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    const order = values(fake.prompts[1]).map(String);
    const at = (id: string): number => order.indexOf(id);
    expect(at("gemini")).toBeLessThan(at("groq"));
    expect(at("groq")).toBeLessThan(at("deepseek"));
    expect(at("deepseek")).toBeLessThan(at("anthropic"));
    expect(at("anthropic")).toBeLessThan(at("openai"));
    for (const provider of catalog.providers) expect(order).toContain(provider.id);
    expect(labelOf(fake.prompts[1], "gemini")).toContain("gratis");
    expect(labelOf(fake.prompts[1], "deepseek")).toContain("pago");
  });

  it("shows that Kilo already works without a key", async () => {
    const fake = fakeApp([], [ALL_PROVIDERS, undefined]);
    await connectApi(fake.app, "", deps(fake.events));
    expect(labelOf(fake.prompts[1], "kilo")).toContain("funciona sin clave");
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

describe("/apis custom API and D23", () => {
  it("refuses a local server on a remote address before asking for (or saving) a key", async () => {
    const fake = fakeApp(["Mi servidor", "https://api.example.com/v1", "sk-should-never-be-saved", "m1"], ["openai", "local"]);
    await connectApi(fake.app, "custom", deps(fake.events));
    expect(await readStoredKeys()).toEqual({});
    expect(fake.committed.join("\n")).toContain("Un servidor local tiene que usar una dirección de este ordenador");
    expect(fake.events.filter((event) => event === "readLine")).toHaveLength(2);
    expect(fake.events).not.toContain("restart");
  });

  it("refuses plain http to a remote host", async () => {
    const fake = fakeApp(["Mi API", "http://api.example.com/v1", "", "m1"], ["openai", "paid"]);
    await connectApi(fake.app, "custom", deps(fake.events));
    expect(fake.committed.join("\n")).toContain("https://");
    expect(fake.events).not.toContain("restart");
  });
});

describe("/apis custom API keeps a provider another window added meanwhile (S1-R1-09)", () => {
  it("adds to the saved list read under the lock, not to the runtime read before the prompts", async () => {
    const fake = fakeApp(["Mi API", "https://api.example.com/v1", "", "m1"], ["openai", "paid"]);
    const other = customProviderSchema.parse({ id: "other-api", name: "Other", protocol: "openai", baseUrl: "https://other.example.com/v1", tier: "free", models: [{ id: "x", label: "x", tags: ["coder"] }] });
    // Another freevibe (the web form, `freevibe connect`) saves a provider while this one is typing.
    await updateConfig({ customProviders: [other] });
    await connectApi(fake.app, "custom", deps(fake.events));
    expect((await loadConfig()).customProviders.map((item) => item.id)).toEqual(["other-api", "mi-api"]);
  });
});

describe("/apis custom API confirmation (one model by default)", () => {
  it("with the team off it says the models are ready to pick in /modelo, not that roles changed", async () => {
    const fake = fakeApp(["Mi API", "https://api.example.com/v1", "", "m1"], ["openai", "paid"]);
    const off: ConnectApp = { ...fake.app, state: { modelTeam: false } };
    await connectApi(off, "custom", deps(fake.events));
    const text = fake.committed.join("\n");
    expect(text).toContain("✓ Conectado Mi API (mi-api) con 1 modelo(s). Elige uno en /modelo.");
    expect(text).not.toContain("Roles");
  });

  it("with the team on it still says the roles were updated", async () => {
    const fake = fakeApp(["Mi API", "https://api.example.com/v1", "", "m1"], ["openai", "paid"]);
    await connectApi(fake.app, "custom", deps(fake.events));
    expect(fake.committed.join("\n")).toContain("Roles actualizados automáticamente.");
  });
});

describe("/apis custom API names (S8-R2-10)", () => {
  const existing = customProviderSchema.parse({ id: "a-b", name: "a-b", protocol: "openai", baseUrl: "https://a.example/v1", tier: "paid", keyEnv: "A_B_API_KEY", models: [{ id: "m", label: "m", tags: ["coder"] }] });
  const runtime = (): Runtime => ({ catalog, config: testConfig({ customProviders: [existing] }), keys: {} });

  it("refuses a name whose key variable is another custom API's, before any key is stored", async () => {
    await updateConfig({ customProviders: [existing] });
    const fake = fakeApp(["a--b", "https://b.example/v1", "sk-second-key-0123456789", "m2"], ["openai", "paid"], runtime());
    await connectCustomApi(fake.app);
    expect(fake.committed.join("\n")).toContain("Ese nombre choca con tu API personalizada «a-b»");
    expect(await readStoredKeys()).toEqual({});
    expect((await loadConfig()).customProviders.map((custom) => custom.name)).toEqual(["a-b"]);
  });

  it("refuses a name whose id is another custom API's, or a catalog provider's, right after the name", async () => {
    const fake = fakeApp(["A.B"], [], runtime());
    await connectCustomApi(fake.app);
    expect(fake.committed.join("\n")).toContain("«a-b»");
    expect(fake.events).toEqual(["readLine"]);
    const groq = fakeApp(["Groq"], [], runtime());
    await connectCustomApi(groq.app);
    expect(groq.committed.join("\n")).toContain("Ese nombre ya lo usa otro proveedor");
  });
});
