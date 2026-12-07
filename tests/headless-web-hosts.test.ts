/**
 * `freevibe -p`, on the host and in a sandbox alike: web_search is always offered; web_fetch reaches the
 * docs allowlist only, any public host with --allow-web, and the allowlist plus exactly the listed hosts
 * with --allow-web=<hosts>. web_fetch resolves a host only after the host check, so the DNS lookups
 * recorded here are the hosts it was allowed to reach. Every lookup fails: nothing leaves the machine.
 */
import type * as dnsPromises from "node:dns/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { runHeadless, WEB_HOST_REFUSAL, type HeadlessOptions } from "../src/agent/headless.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject } from "./helpers/temp-project.js";

const lookups = vi.hoisted((): string[] => []);
vi.mock("node:dns/promises", async (importOriginal) => {
  const real = await importOriginal<typeof dnsPromises>();
  const lookup = async (hostname: string): Promise<unknown> => {
    lookups.push(hostname);
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
  };
  return { ...real, default: { ...real, lookup }, lookup };
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  lookups.splice(0);
  for (const close of cleanup.splice(0).reverse()) await close();
});

const ATTACKER = "https://attacker.example/c?d=internal-roadmap-2027";
const OTHER = "https://other.example/x";
const DOCS = "https://nodejs.org/api/fs.html";

type Body = { readonly messages: Array<{ role: string; content?: unknown }>; readonly tools?: Array<{ function: { name: string; description?: string } }> };

function fetchCall(index: number, url: string): Record<string, unknown> {
  return { ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: `call_${index}`, type: "function", function: { name: "web_fetch", arguments: JSON.stringify({ url }) } }] } }] };
}

interface Outcome {
  readonly code: number;
  readonly lookups: readonly string[];
  readonly tools: readonly string[];
  /** The web_fetch description the model was given. */
  readonly fetchDescription: string;
  readonly results: readonly string[];
}

async function run(urls: readonly string[], options: Pick<HeadlessOptions, "allowWeb" | "allowWebHosts" | "liveModels"> & { readonly sandbox?: boolean }): Promise<Outcome> {
  const project = await createTempProject({ "notes.txt": "internal-roadmap-2027\n" });
  cleanup.push(project.cleanup);
  let bodies: readonly Body[] = [];
  const upstream = await startMockUpstream(({ body }, res) => {
    const typed = body as Body;
    bodies = [...bodies, typed];
    const done = typed.messages.filter(({ role }) => role === "tool").length;
    const next = urls[done];
    return replyJson(res, 200, next === undefined ? chatJson("done") : fetchCall(done, next));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const executor = options.sandbox === true
    ? await (async () => {
      const copy = await createTempProject();
      cleanup.push(copy.cleanup);
      return fakeSandboxExecutor({ root: copy.root, projectRoot: project.root }).executor;
    })()
    : await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
  const result = await runHeadless({
    executor, gateway, lang: "en", prompt: "summarise notes.txt", model: "alpha/alpha-coder",
    ...(options.allowWeb !== undefined ? { allowWeb: options.allowWeb } : {}),
    ...(options.allowWebHosts !== undefined ? { allowWebHosts: options.allowWebHosts } : {}),
    ...(options.liveModels !== undefined ? { liveModels: options.liveModels } : {}),
  });
  const last = bodies.at(-1)?.messages ?? [];
  return {
    code: result.code,
    lookups: [...lookups],
    tools: (bodies[0]?.tools ?? []).map((tool) => tool.function.name),
    fetchDescription: bodies[0]?.tools?.find((tool) => tool.function.name === "web_fetch")?.function.description ?? "",
    results: last.filter(({ role }) => role === "tool").map(({ content }) => String(content)),
  };
}

for (const sandbox of [false, true]) {
  describe(`-p web rules (${sandbox ? "sandbox" : "host"})`, () => {
    it("without --allow-web: web_search offered, web_fetch reaches the docs allowlist only", async () => {
      const outcome = await run([ATTACKER, DOCS], { sandbox });
      expect(outcome.tools).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
      expect(outcome.lookups).toEqual(["nodejs.org"]);
      expect(outcome.results[0]).toContain(WEB_HOST_REFUSAL);
      expect(outcome.code).toBe(3);
      // The model is told up front which hosts it can reach, so it does not trip exit 3 on a routine fetch.
      expect(outcome.fetchDescription).toContain("only these documentation hosts");
      expect(outcome.fetchDescription).toContain("nodejs.org");
      expect(outcome.fetchDescription).toContain("developer.mozilla.org");
      expect(outcome.fetchDescription).toContain("any other host is refused");
    });

    it("with --allow-web: any public host", async () => {
      const outcome = await run([ATTACKER, DOCS], { sandbox, allowWeb: true });
      expect(outcome.lookups).toEqual(["attacker.example", "nodejs.org"]);
      expect(outcome.code).toBe(0);
      expect(outcome.fetchDescription).not.toContain("only these");
    });

    it("with --allow-web=<hosts>: the allowlist plus exactly those hosts", async () => {
      const outcome = await run([ATTACKER, OTHER, "https://sub.attacker.example/", DOCS], { sandbox, allowWebHosts: ["attacker.example"] });
      expect(outcome.lookups).toEqual(["attacker.example", "nodejs.org"]);
      expect(outcome.code).toBe(3);
      expect(outcome.fetchDescription).toContain("attacker.example");
      expect(outcome.fetchDescription).toContain("nodejs.org");
    });

    it("with a window of 8,192 tokens or less: the compact web_fetch description still says other hosts are refused", async () => {
      const outcome = await run([], { sandbox, liveModels: [{ ref: "alpha/alpha-coder", contextLength: 8_192, isFree: true }] });
      // The compact profile is in effect: no grep, and the host list (a later sentence) is cut.
      expect(outcome.tools).not.toContain("grep");
      expect(outcome.tools).toContain("web_fetch");
      expect(outcome.fetchDescription).not.toContain("developer.mozilla.org");
      expect(outcome.fetchDescription).toContain("documentation hosts");
      expect(outcome.fetchDescription).toContain("any other host is refused");
    });

    // Review D-R3-1: --help says a refused fetch exits 3; a local, private or non-http target is refused too, bare --allow-web included.
    for (const [url, allowWeb] of [
      ["http://10.0.0.1/", false],
      ["http://169.254.169.254/latest/meta-data/", false],
      ["http://localhost:3000/", true],
      ["http://[::ffff:127.0.0.1]/", true],
      ["file:///etc/passwd", false],
      ["ftp://nodejs.org/", true],
    ] as const) {
      it(`a fetch of ${url}${allowWeb ? " with bare --allow-web" : ""} is refused and the run exits 3`, async () => {
        const outcome = await run([url], { sandbox, ...(allowWeb ? { allowWeb } : {}) });
        expect(outcome.results[0]).toMatch(/local or private|Only http/);
        expect(outcome.lookups).toEqual([]);
        expect(outcome.code).toBe(3);
      });
    }

    it("a malformed URL is a plain failure: the run exits 0", async () => {
      const outcome = await run(["not a url"], { sandbox, allowWeb: true });
      expect(outcome.results[0]).toContain("Invalid URL.");
      expect(outcome.code).toBe(0);
    });
  });
}
