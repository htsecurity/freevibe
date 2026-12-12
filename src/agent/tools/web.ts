import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { z } from "zod";
import { acceptsAllOnHost } from "../permissions/accept-all.js";
import type { AnswerOrigin, ExecuteInfo, PermissionDecision, PermissionRequest, PreparedCall, Tool, ToolResult } from "../types.js";
import { createPinnedFetch, PRIVATE_ADDRESS_CODE } from "./pinned-fetch.js";
import { cutLine } from "./truncate.js";
import { isDocsHost, normalizeHost } from "./web-hosts.js";

const FETCH_TIMEOUT_MS = 15_000;
const MAX_HTML_BYTES = 512 * 1024;
/** Redirects are followed by hand so every hop is checked; more than this is refused. */
const MAX_REDIRECTS = 5;
const PRIVATE_REFUSAL = "Refused to fetch local or private network address.";

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

/** Resolves a host name to every address it maps to (injectable for tests). */
export type HostLookup = (hostname: string) => Promise<readonly ResolvedAddress[]>;

const systemLookup: HostLookup = async (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

function isPrivateIpv4(host: string): boolean {
  const [a = 0, b = 0, c = 0] = host.split(".").map((n) => Number(n));
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  // Multicast, reserved and broadcast.
  return a >= 224;
}

/**
 * The eight 16-bit groups of an IPv6 address, or undefined when it is not one. The WHATWG URL parser
 * spells it first (hex groups only, never a dotted tail), so no spelling is parsed by hand; a zone
 * (`fe80::1%en0`) or anything else it rejects gives undefined, which callers treat as private.
 */
function ipv6Groups(host: string): readonly number[] | undefined {
  let canonical: string;
  try {
    canonical = new URL(`http://[${host}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
  const halves = canonical.split("::");
  const parse = (part: string): number[] => (part === "" ? [] : part.split(":").map((g) => Number.parseInt(g, 16)));
  const head = parse(halves[0] ?? "");
  const rest = parse(halves[1] ?? "");
  const zeros = Array<number>(8 - head.length - rest.length).fill(0);
  const groups = [...head, ...(halves.length === 2 ? zeros : []), ...rest];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : undefined;
}

const ipv4Of = (high: number, low: number): string => `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;

/** 64:ff9b::/32. Only the well-known /96 puts its IPv4 at a fixed place; elsewhere (local-use 64:ff9b:1::/48) the operator chooses, so it is refused. */
function isPrivateNat64(g: readonly number[]): boolean {
  const [, , g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  return g2 !== 0 || g3 !== 0 || g4 !== 0 || g5 !== 0 || isPrivateIpv4(ipv4Of(g6, g7));
}

function isPrivateIpv6(host: string): boolean {
  const g = ipv6Groups(host);
  if (!g) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0] = g;
  // ::/80 holds ::, ::1, IPv4-compatible (::/96), IPv4-mapped (::ffff:0:0/96) and IPv4-translated
  // (::ffff:0:0:0/96): no public site is reached through any of them, so the whole block is refused.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && (g4 === 0 || g4 === 0xffff)) return true;
  if (g0 === 0x64 && g1 === 0xff9b) return isPrivateNat64(g);
  // 6to4 (2002::/16) carries an IPv4 address in its next 32 bits.
  if (g0 === 0x2002) return isPrivateIpv4(ipv4Of(g1, g2));
  // Teredo (2001::/32) tunnels to an obfuscated IPv4 address: the whole range is refused.
  if (g0 === 0x2001 && g1 === 0) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local and site-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  return g0 === 0x2001 && g1 === 0x0db8; // documentation
}

/** A local name, or a private, loopback or reserved IP literal: web_fetch never reaches it. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) return true;
  const ipVer = isIP(host);
  if (ipVer === 4) return isPrivateIpv4(host);
  if (ipVer === 6) return isPrivateIpv6(host);
  return false;
}

type AddressCheck = "public" | "private" | "unresolved";

/** `public` for a literal public IP or a name whose every address is public; `unresolved` when the lookup fails or answers nothing. */
async function checkAddresses(hostname: string, lookup: HostLookup): Promise<AddressCheck> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) return isPrivateHost(host) ? "private" : "public";
  try {
    const addresses = await lookup(host);
    if (addresses.length === 0) return "unresolved";
    return addresses.every((a) => !isPrivateHost(a.address)) ? "public" : "private";
  } catch {
    return "unresolved";
  }
}

/** Reads at most `limit` bytes of a body, so a huge page cannot exhaust memory. */
async function readCapped(res: Response, limit: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < limit) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, limit));
}

/** `blocked`: refused because the target is a local or private address or not http(s) (WebHostPolicy.onBlocked). */
type Refusal = { readonly ok: false; readonly reason: string; readonly blocked: boolean };

type FetchOutcome = { readonly ok: true; readonly res: Response; readonly url: URL } | Refusal;

type WebRequest = Extract<PermissionRequest, { kind: "web" }>;

/**
 * Which hosts web_fetch reaches (tools/web-hosts.ts). `permits` hosts are fetched unasked; any other
 * host goes to `ask` (the same permission card the prepare step shows), and with no `ask` it is refused.
 */
export interface WebHostPolicy {
  readonly permits: (host: string) => boolean;
  readonly ask?: (request: WebRequest) => Promise<PermissionDecision>;
  /** Appended to web_fetch's description when only some hosts are reachable and nobody can approve others (-p); the description then opens with a one-sentence form of it. */
  readonly modelNote?: string;
  /**
   * Called when a fetch is refused because its target is a local or private address or not http(s):
   * the first URL, a redirect hop, a DNS answer or the pinned socket's lookup. -p counts it as a refused action (exit 3).
   */
  readonly onBlocked?: () => void;
}

/** Without a policy: documentation hosts only, nobody to ask. */
const DOCS_ONLY: WebHostPolicy = { permits: isDocsHost };

/** When no answer origin reached execute (a direct call): the card still names the request. */
const UNKNOWN_ORIGIN: AnswerOrigin = { provider: "?", model: "?" };

function webRequest(url: URL, requestedBy: AnswerOrigin, from?: URL): WebRequest {
  return { kind: "web", tool: "web_fetch", url: url.href, host: normalizeHost(url.hostname), ...(from ? { redirectFrom: from.href } : {}), requestedBy };
}

interface HopGate {
  readonly policy: WebHostPolicy;
  /** Hosts the user allowed for this one call ("Sí, solo esta vez"). */
  readonly approved: Set<string>;
  readonly requestedBy: AnswerOrigin;
  /** Accept all on the host (policy.ts acceptsAllOnHost): every public host, redirect hops included. */
  readonly acceptAll: boolean;
}

/** undefined when the hop may go ahead; otherwise why not. Runs before any DNS lookup of the host. */
async function refusedHop(gate: HopGate, url: URL, from: URL | undefined): Promise<string | undefined> {
  const host = normalizeHost(url.hostname);
  if (gate.acceptAll || gate.approved.has(host) || gate.policy.permits(host)) return undefined;
  if (!gate.policy.ask) return `Not fetched: ${host} is not an allowed documentation host and nobody can approve it here.`;
  const decision = await gate.policy.ask(webRequest(url, gate.requestedBy, from));
  if (decision.kind === "deny") return decision.note?.trim() || `Not fetched: the user did not allow ${url.href}.`;
  gate.approved.add(host);
  return undefined;
}

interface FetchDeps {
  readonly fetchImpl: typeof fetch;
  readonly lookup: HostLookup;
  readonly gate: HopGate;
}

/**
 * GET with redirects followed by hand: every hop must pass the host policy, be http(s) and resolve to
 * public addresses only. Each request gets its own timeout, so time spent on a redirect card is not counted.
 */
async function fetchPublic(start: URL, deps: FetchDeps, signal: AbortSignal): Promise<FetchOutcome> {
  let url = start;
  let from: URL | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const refusal = await refusedHop(deps.gate, url, from);
    if (refusal !== undefined) return { ok: false, reason: refusal, blocked: false };
    if (signal.aborted) return { ok: false, reason: "Interrupted.", blocked: false };
    const addresses = await checkAddresses(url.hostname, deps.lookup);
    if (addresses === "private") return { ok: false, reason: PRIVATE_REFUSAL, blocked: true };
    if (addresses === "unresolved") return { ok: false, reason: `Could not resolve ${normalizeHost(url.hostname)}.`, blocked: false };
    const res = await deps.fetchImpl(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": "freevibe-agent/1.0", accept: "text/html,application/json,text/plain,*/*" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return { ok: true, res, url };
    await res.body?.cancel().catch(() => undefined);
    const next = validatePublicUrl(new URL(location, url).toString());
    if (!next.ok) return next;
    from = url;
    url = next.url;
  }
  return { ok: false, reason: `Too many redirects (more than ${MAX_REDIRECTS}).`, blocked: false };
}

function validatePublicUrl(raw: string): { readonly ok: true; readonly url: URL } | Refusal {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "Invalid URL.", blocked: false };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "Only http:// and https:// URLs are supported.", blocked: true };
  }
  if (isPrivateHost(parsed.hostname)) {
    return { ok: false, reason: PRIVATE_REFUSAL, blocked: true };
  }
  return { ok: true, url: docsOverHttps(parsed) };
}

/**
 * Documentation hosts are reached unasked, so a plain http:// URL to one (first request or redirect hop)
 * goes out over https: the URL never crosses the network in clear text. Other hosts keep their scheme.
 */
function docsOverHttps(url: URL): URL {
  if (url.protocol !== "http:" || !isDocsHost(url.hostname)) return url;
  const upgraded = new URL(url.href);
  upgraded.protocol = "https:";
  return upgraded;
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|pre)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const fetchSchema = z.object({
  url: z.string().min(1),
  max_chars: z.number().int().min(200).max(40_000).optional(),
});
type FetchArgs = z.infer<typeof fetchSchema>;
/** The parsed arguments, plus who asked (set by prepare; zod strips it from the model's own arguments). */
type FetchCall = FetchArgs & { readonly requestedBy?: AnswerOrigin };

const searchSchema = z.object({
  query: z.string().min(1).max(300),
  max_results: z.number().int().min(1).max(10).optional(),
});
type SearchArgs = z.infer<typeof searchSchema>;

function parseSearchResults(html: string, limit: number): { readonly title: string; readonly url: string; readonly snippet: string }[] {
  const results: { title: string; url: string; snippet: string }[] = [];
  const blockRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) !== null && results.length < limit) {
    let href = match[1] ?? "";
    const uddg = /[?&]uddg=([^&]+)/.exec(href);
    if (uddg?.[1]) {
      try {
        href = decodeURIComponent(uddg[1]);
      } catch {
        // keep raw href
      }
    }
    const title = htmlToText(match[2] ?? "");
    const snippet = htmlToText(match[3] ?? match[4] ?? "");
    if (href && title) results.push({ title, url: href, snippet });
  }
  return results;
}

export interface WebFetchOptions {
  readonly fetchImpl?: typeof fetch;
  readonly enabled?: () => boolean;
  readonly lookup?: HostLookup;
  /** Which hosts it reaches unasked and who approves the rest; default: documentation hosts only. */
  readonly hosts?: WebHostPolicy;
}

const FETCH_DESCRIPTION = "Fetch a public web page or documentation URL and extract readable text.";
/**
 * The first sentence when only some hosts are reachable (policy.modelNote set): the compact profile
 * (tools/index.ts, W ≤ 8,192) keeps only a first sentence, so the restriction must live in it.
 */
const LIMITED_FETCH_DESCRIPTION =
  "Fetch readable text from a page on the documentation hosts or other hosts this run allows; any other host is refused, so do not try one.";

function fetchDescription(policy: WebHostPolicy): string {
  return policy.modelNote ? `${LIMITED_FETCH_DESCRIPTION} ${policy.modelNote}` : FETCH_DESCRIPTION;
}

function blockedResult(refusal: Refusal, policy: WebHostPolicy): ToolResult {
  if (refusal.blocked) policy.onBlocked?.();
  return { ok: false, content: refusal.reason, summary: { en: "blocked URL", es: "URL bloqueada" } };
}

/** The pinned socket's lookup refused a private answer (pinned-fetch.ts, DNS rebinding). */
function isPrivateAddressError(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === PRIVATE_ADDRESS_CODE;
}

export function createWebFetchTool(options: WebFetchOptions = {}): Tool<FetchCall> {
  const lookup = options.lookup ?? systemLookup;
  const policy = options.hosts ?? DOCS_ONLY;
  // The default connects only to the address it checked, so DNS rebinding cannot reach a private host.
  const fetchImpl = options.fetchImpl ?? createPinnedFetch(lookup, (address) => !isPrivateHost(address));
  return {
    name: "web_fetch",
    kind: "read",
    def: {
      type: "function",
      function: {
        name: "web_fetch",
        description: fetchDescription(policy),
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "Public http(s) URL to fetch" },
            max_chars: { type: "integer", description: "Max characters to return (default 8000)" },
          },
          required: ["url"],
        },
      },
    },
    parse(raw) {
      const parsed = fetchSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
      return parsed.success ? { ok: true, args: parsed.data } : { ok: false, error: "Expected {url: string}." };
    },
    // One mode check: a host outside the policy asks in every mode (plan and full included) and in subtasks,
    // except Accept all on the host (spec 2026-12-11). Local and private addresses are refused in every mode.
    async prepare(args, context, requestedBy): Promise<PreparedCall<FetchCall>> {
      // The target is checked first, so a blocked one is reported (exit 3 in -p) offline too.
      const checked = validatePublicUrl(args.url);
      if (!checked.ok) {
        if (checked.blocked) policy.onBlocked?.();
        return { name: "web_fetch", args, refusal: checked.reason };
      }
      if (options.enabled && !options.enabled()) {
        return { name: "web_fetch", args, refusal: "Internet access is disabled in offline mode." };
      }
      const call: FetchCall = { ...args, requestedBy };
      if (acceptsAllOnHost(context) || policy.permits(normalizeHost(checked.url.hostname))) return { name: "web_fetch", args: call };
      return { name: "web_fetch", args: call, permission: webRequest(checked.url, requestedBy) };
    },
    async execute(args, context, info?: ExecuteInfo): Promise<ToolResult> {
      const checked = validatePublicUrl(args.url);
      if (!checked.ok) return blockedResult(checked, policy);
      // A card answered for this call approved its first host, for this call only.
      const approved = new Set(info?.answered === true ? [normalizeHost(checked.url.hostname)] : []);
      const gate: HopGate = { policy, approved, requestedBy: args.requestedBy ?? UNKNOWN_ORIGIN, acceptAll: acceptsAllOnHost(context) };
      try {
        const fetched = await fetchPublic(checked.url, { fetchImpl, lookup, gate }, context.signal);
        if (!fetched.ok) return blockedResult(fetched, policy);
        const { res } = fetched;
        const raw = await readCapped(res, MAX_HTML_BYTES);
        if (!res.ok) {
          return {
            ok: false,
            content: context.redactor.redact(`HTTP ${res.status} fetching ${fetched.url.hostname}`),
            summary: { en: `HTTP ${res.status}`, es: `HTTP ${res.status}` },
          };
        }
        const ctype = res.headers.get("content-type") ?? "";
        const text = ctype.includes("html") ? htmlToText(raw) : raw;
        const max = Math.min(context.outBudgetChars, args.max_chars ?? 8_000);
        const content = context.redactor.redact(cutLine(text || "(empty page)", max));
        return {
          ok: true,
          content,
          summary: { en: `fetched ${fetched.url.hostname}`, es: `leído ${fetched.url.hostname}` },
        };
      } catch (err) {
        if (isPrivateAddressError(err)) policy.onBlocked?.();
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          content: context.redactor.redact(`Fetch failed: ${msg}`),
          summary: { en: "fetch failed", es: "fallo al descargar" },
        };
      }
    },
  };
}

/** The only hosts web_search talks to; a redirect anywhere else (a !bang answers with one) is refused. */
const SEARCH_HOSTS: ReadonlySet<string> = new Set(["html.duckduckgo.com", "duckduckgo.com"]);
const SEARCH_HEADERS = { "user-agent": "Mozilla/5.0 (compatible; freevibe-agent/1.0)", accept: "text/html" } as const;

type SearchOutcome = { readonly ok: true; readonly res: Response } | { readonly ok: false; readonly reason: string };

/** The next hop when `location` (resolved against `from`) stays on the search engine over https; otherwise why not. */
function searchHop(location: string, from: URL): { readonly url: URL } | { readonly reason: string } {
  let next: URL;
  try {
    next = new URL(location, from);
  } catch {
    return { reason: "Search refused: the search engine answered with an invalid redirect." };
  }
  if (next.protocol === "https:" && SEARCH_HOSTS.has(normalizeHost(next.hostname))) return { url: next };
  return { reason: `Search refused: the search engine redirected to ${next.protocol}//${next.host}, which is not the search engine. Try other keywords or web_fetch a known documentation URL.` };
}

/** GET on the search engine with redirects followed by hand, only within the engine's own hosts over https. */
async function fetchSearch(start: URL, fetchImpl: typeof fetch, signal: AbortSignal): Promise<SearchOutcome> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const res = await fetchImpl(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: SEARCH_HEADERS,
      signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return { ok: true, res };
    await res.body?.cancel().catch(() => undefined);
    const next = searchHop(location, url);
    if ("reason" in next) return { ok: false, reason: next.reason };
    url = next.url;
  }
  return { ok: false, reason: `Too many redirects (more than ${MAX_REDIRECTS}).` };
}

export function createWebSearchTool(options: { readonly fetchImpl?: typeof fetch; readonly enabled?: () => boolean } = {}): Tool<SearchArgs> {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    name: "web_search",
    kind: "read",
    def: {
      type: "function",
      function: {
        name: "web_search",
        description: "Search the web for documentation, packages, errors or API references.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            max_results: { type: "integer", description: "1-10 results (default 5)" },
          },
          required: ["query"],
        },
      },
    },
    parse(raw) {
      const parsed = searchSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
      return parsed.success ? { ok: true, args: parsed.data } : { ok: false, error: "Expected {query: string}." };
    },
    async prepare(args): Promise<PreparedCall<SearchArgs>> {
      if (options.enabled && !options.enabled()) {
        return { name: "web_search", args, refusal: "Internet search is disabled in offline mode." };
      }
      return { name: "web_search", args };
    },
    async execute(args, context): Promise<ToolResult> {
      const limit = args.max_results ?? 5;
      const url = new URL(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(args.query)}`);
      try {
        const fetched = await fetchSearch(url, fetchImpl, context.signal);
        if (!fetched.ok) {
          return { ok: false, content: context.redactor.redact(fetched.reason), summary: { en: "search redirect refused", es: "redirección de búsqueda rechazada" } };
        }
        const { res } = fetched;
        const html = (await res.text()).slice(0, MAX_HTML_BYTES);
        if (!res.ok) {
          return {
            ok: false,
            content: `Search returned HTTP ${res.status}.`,
            summary: { en: `search HTTP ${res.status}`, es: `búsqueda HTTP ${res.status}` },
          };
        }
        const results = parseSearchResults(html, limit);
        if (results.length === 0) {
          return {
            ok: true,
            content: "No web results parsed for that query. Try different keywords or web_fetch a known URL.",
            summary: { en: "0 results", es: "0 resultados" },
          };
        }
        const formatted = results
          .map((r, i) => `${i + 1}. ${r.title}\n   URL: ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`)
          .join("\n\n");
        return {
          ok: true,
          content: context.redactor.redact(cutLine(formatted, context.outBudgetChars)),
          summary: { en: `${results.length} web results`, es: `${results.length} resultados web` },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          content: context.redactor.redact(`Web search failed: ${msg}`),
          summary: { en: "search failed", es: "fallo de búsqueda" },
        };
      }
    },
  };
}
