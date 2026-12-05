import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CATALOG_FILES } from "../../src/catalog/load.js";
import { catalogSchema, type Catalog } from "../../src/catalog/schema.js";
import type { FetchLike } from "../../src/gateway/upstream.js";
import { testCatalog } from "./fixtures.js";

const text = (en: string): { en: string; es: string } => ({ en, es: `${en} (es)` });
const SOURCE = ["https://example.com/source"];

/** testCatalog() plus an Ollama local provider, local models and a few tools and services. */
export function richCatalog(overrides: { verifiedAt?: string; alpha?: string; beta?: string } = {}): Catalog {
  const base = testCatalog({ alpha: overrides.alpha ?? "http://127.0.0.1:9/v1", beta: overrides.beta ?? "http://127.0.0.1:9/v1" });
  const tool = (id: string, category: string, byok: boolean): Record<string, unknown> => ({
    id,
    name: id.toUpperCase(),
    category,
    url: `https://example.com/${id}`,
    free: text(`${id} is free`),
    byok,
    openSource: true,
    platforms: ["macos"],
    notes: text("notes"),
    sources: SOURCE,
    verifiedAt: "2026-12-03",
    confidence: "high",
  });
  return catalogSchema.parse({
    ...base,
    verifiedAt: overrides.verifiedAt ?? base.verifiedAt,
    providers: [
      ...base.providers,
      { ...base.providers[0], id: "ollama", name: "Ollama", kind: "local", keyEnv: undefined, baseUrl: "http://127.0.0.1:11434/v1", models: [], rank: 10 },
    ],
    tools: [tool("opencode", "agent-cli", true), tool("aider", "agent-cli", true), tool("vscodium", "ide", true), tool("ollama", "local-runtime", false)],
    services: [
      {
        id: "pages",
        name: "Pages",
        category: "hosting",
        url: "https://example.com/pages",
        free: text("static sites"),
        gotchas: text("none"),
        requiresCard: "no",
        sources: SOURCE,
        verifiedAt: "2026-12-03",
        confidence: "high",
      },
    ],
    localModels: [
      { id: "small-coder:3b", name: "Small Coder 3B", minMemoryGb: 8, toolCalling: "ok", bestFor: text("small laptops"), sources: SOURCE },
      { id: "mid-coder:14b", name: "Mid Coder 14B", minMemoryGb: 16, toolCalling: "good", bestFor: text("16 GB laptops"), sources: SOURCE },
      { id: "big-coder:32b", name: "Big Coder 32B", minMemoryGb: 32, toolCalling: "good", bestFor: text("workstations"), sources: SOURCE },
    ],
  });
}

/** The six catalog files, as `freevibe update` would download them. */
export function catalogFiles(catalog: Catalog): Record<(typeof CATALOG_FILES)[number], string> {
  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  return {
    "meta.json": json({ version: catalog.version, verifiedAt: catalog.verifiedAt }),
    "providers.json": json(catalog.providers),
    "routes.json": json(catalog.routes),
    "tools.json": json(catalog.tools),
    "services.json": json(catalog.services),
    "local-models.json": json(catalog.localModels),
  };
}

export async function writeCatalogDir(dir: string, catalog: Catalog): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [file, content] of Object.entries(catalogFiles(catalog))) await writeFile(join(dir, file), content);
}

export interface FakeCall {
  url: string;
  init: RequestInit;
}

/** A fetch that answers from a function and records every call. */
export function fakeFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>): FetchLike & { calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const impl = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    return answer(url, init);
  };
  return Object.assign(impl, { calls });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Creates a temp FREEVIBE_HOME and returns a cleanup function. */
export async function useTempHome(): Promise<{ home: string; cleanup: () => Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), "freevibe-test-"));
  process.env.FREEVIBE_HOME = home;
  return {
    home,
    cleanup: async () => {
      delete process.env.FREEVIBE_HOME;
      await rm(home, { recursive: true, force: true });
    },
  };
}

export function headerValue(init: RequestInit, name: string): string | undefined {
  const headers = init.headers;
  if (!headers || headers instanceof Headers || Array.isArray(headers)) return undefined;
  return (headers as Record<string, string>)[name];
}
