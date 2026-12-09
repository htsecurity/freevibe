/**
 * Everything a secret could leak through in an e2e run, as named places: each browser request (URL,
 * headers, body) and response (headers, text body), the gateway and plane logs, the audit file and what
 * the scripted upstream received. `find(secret)` lists the places that contain it.
 */
import type { BrowserContext, Request } from "@playwright/test";
import type { AppRig } from "./harness.js";

export interface TrafficEntry {
  readonly source: "browser" | "log" | "audit" | "upstream";
  readonly place: string;
  readonly text: string;
}

export interface Traffic {
  /** Waits for the response bodies still being read. */
  settle(): Promise<void>;
  entries(): readonly TrafficEntry[];
  /** The places whose text contains `secret` (deduplicated, in order). */
  find(secret: string): readonly string[];
  /** The app tokens the exchange route handed out. */
  appTokens(): readonly string[];
}

const TEXT_TYPES = /^(text\/|application\/(json|javascript|manifest\+json))/u;

function label(request: Request): string {
  return `${request.method()} ${new URL(request.url()).pathname}`;
}

async function requestEntries(request: Request): Promise<TrafficEntry[]> {
  const what = label(request);
  const headers = await request.allHeaders();
  const body = request.postData();
  return [
    { source: "browser", place: `request url of ${what}`, text: request.url() },
    ...Object.entries(headers).map(([name, value]): TrafficEntry => ({ source: "browser", place: `request header ${name} of ${what}`, text: value })),
    ...(body !== null ? [{ source: "browser" as const, place: `request body of ${what}`, text: body }] : []),
  ];
}

async function responseEntries(request: Request): Promise<TrafficEntry[]> {
  const response = await request.response();
  if (response === null) return [];
  const what = label(request);
  const headers = await response.allHeaders();
  const type = headers["content-type"] ?? "";
  const body = TEXT_TYPES.test(type) ? await response.text().catch(() => "") : "";
  return [
    ...Object.entries(headers).map(([name, value]): TrafficEntry => ({ source: "browser", place: `response header ${name} of ${what}`, text: value })),
    ...(body.length > 0 ? [{ source: "browser" as const, place: `response body of ${what}`, text: body }] : []),
  ];
}

function upstreamEntries(rig: AppRig): TrafficEntry[] {
  return rig.upstream.requests.flatMap((request) => [
    { source: "upstream" as const, place: `upstream url ${request.path}`, text: request.path },
    ...Object.entries(request.headers).map(([name, value]): TrafficEntry => ({ source: "upstream", place: `upstream header ${name}`, text: String(value) })),
    { source: "upstream" as const, place: "upstream body", text: JSON.stringify(request.body) },
  ]);
}

function appTokenOf(entry: TrafficEntry): string | undefined {
  if (entry.place !== "response body of POST /app/auth/exchange") return undefined;
  try {
    const parsed = JSON.parse(entry.text) as { data?: { appToken?: unknown } };
    return typeof parsed.data?.appToken === "string" ? parsed.data.appToken : undefined;
  } catch {
    return undefined;
  }
}

export function recordTraffic(context: BrowserContext, rig: AppRig): Traffic {
  const browser: TrafficEntry[] = [];
  const pending: Promise<void>[] = [];
  const keep = (read: Promise<TrafficEntry[]>): void => {
    pending.push(read.then((entries) => void browser.push(...entries)).catch(() => undefined));
  };
  context.on("requestfinished", (request) => keep(Promise.all([requestEntries(request), responseEntries(request)]).then((parts) => parts.flat())));
  context.on("requestfailed", (request) => keep(requestEntries(request)));
  const entries = (): readonly TrafficEntry[] => [
    ...browser,
    ...rig.logs.map((text): TrafficEntry => ({ source: "log", place: "log", text })),
    ...rig.auditLines().map((text): TrafficEntry => ({ source: "audit", place: "audit", text })),
    ...upstreamEntries(rig),
  ];
  return {
    settle: async () => {
      await Promise.all(pending);
    },
    entries,
    find: (secret) => [...new Set(entries().filter((entry) => entry.text.includes(secret)).map((entry) => entry.place))],
    appTokens: () => [...new Set(entries().map(appTokenOf).filter((token): token is string => token !== undefined))],
  };
}
