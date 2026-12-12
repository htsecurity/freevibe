/**
 * vitest setup file: no test reaches the owner's real Ollama (spec 2026-12-11, "Running inference on the
 * owner's Ollama in tests" is a non-goal; it saturates the Mac). The global `fetch` is wrapped so a
 * request to port 11434 on 127.0.0.1, localhost or [::1] is refused as a closed port would be, before
 * anything leaves the process. tests/helpers/catalog-files.ts puts an `ollama` provider on that port, so a
 * test that forgets to stub the local listing sees "Ollama is not running" instead of the owner's models.
 *
 * Off when FREEVIBE_LIVE_E2E=1: the owner's opt-in live smoke (tests/e2e/live-agent.test.ts) uses the real
 * Ollama. A test that passes its own fetchImpl, or replaces `fetch` with vi.stubGlobal, is unaffected.
 */

/** In the refusal's message, so a test can tell the guard's refusal from a real closed port. */
export const REAL_OLLAMA_REFUSED = "no-real-ollama guard: tests never reach 127.0.0.1:11434";

const OLLAMA_PORT = "11434";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const GUARDED = Symbol.for("freevibe.tests.noRealOllama");

function urlOf(input: string | URL | Request): URL | undefined {
  try {
    return new URL(input instanceof Request ? input.url : String(input));
  } catch {
    return undefined;
  }
}

/** True for a URL on the real Ollama port of this computer. */
export function isRealOllamaUrl(input: string | URL | Request): boolean {
  const url = urlOf(input);
  return url !== undefined && LOOPBACK.has(url.hostname.toLowerCase()) && url.port === OLLAMA_PORT;
}

/** `inner`, except that a request to the real Ollama port fails as a refused connection (undici's shape). */
export function guardFetch(inner: typeof fetch): typeof fetch {
  const guarded = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (!isRealOllamaUrl(input)) return inner(input, init);
    const cause = Object.assign(new Error(`connect ECONNREFUSED (${REAL_OLLAMA_REFUSED})`), { code: "ECONNREFUSED" });
    throw new TypeError(`fetch failed (${REAL_OLLAMA_REFUSED})`, { cause });
  };
  return Object.assign(guarded, { [GUARDED]: true });
}

function isGuarded(value: typeof fetch): boolean {
  return (value as typeof fetch & { readonly [GUARDED]?: true })[GUARDED] === true;
}

if (process.env.FREEVIBE_LIVE_E2E !== "1" && !isGuarded(globalThis.fetch)) globalThis.fetch = guardFetch(globalThis.fetch);
