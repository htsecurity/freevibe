/**
 * `freevibe web` (web spec SC-1, SC-2, F10): find the daemon of the requested port (starting it when
 * nothing listens), get a launch code through the mint challenge, then open it (D6), print it (`--code`)
 * or only print the canonical URL (`--no-open`). The code is never printed except with `--code`.
 */
import type { AppMint } from "../../lib/app-mint.js";
import { appOrigin, bindHost } from "../../lib/config.js";
import type { OwnerCheck } from "../../lib/loopback-owner.js";
import type { LaunchBinding } from "../auth.js";
import type { WireLang } from "../protocol.js";
import { requestLaunchCode } from "./client.js";
import { launchCopy } from "./copy.js";
import { newRedirectName, openLaunchUrl, usesRedirectFile, type Opener } from "./open.js";
import { codeEntryUrl, launchUrl } from "./urls.js";

export type PanelMode = "open" | "code" | "print";

export interface PanelRequest {
  readonly config: { readonly host: "127.0.0.1" | "::1" | "localhost"; readonly port: number };
  readonly mode: PanelMode;
  /** A realpath already checked to be a directory. */
  readonly folder?: string;
}

export interface PanelDeps {
  /** The live mint record of the daemon on `port` (app-mint-<port>.json), if any. */
  readonly readMint: (port: number) => Promise<AppMint | undefined>;
  /** Deletes a stale record, only while it still names the same pid (S4-R1-07). */
  readonly removeMint: (record: AppMint) => Promise<void>;
  /** Whether the port answers freevibe's /health; it only picks the wording of port-taken (S4-R1-02). */
  readonly answersAsFreevibe: () => Promise<boolean>;
  /** Starts `serve --daemon` and waits for it; whether it is now running. */
  readonly ensureDaemon: () => Promise<boolean>;
  readonly owner: OwnerCheck;
  readonly sleep: (ms: number) => Promise<void>;
  readonly print: (line: string) => void;
  readonly opener: Opener;
  readonly lang: () => WireLang;
}

const EXIT_OK = 0;
const EXIT_FAIL = 1;
/** After a fresh start the daemon answers /health a moment before it writes app-mint-<port>.json. */
const RECORD_POLLS = 20;
const RECORD_POLL_MS = 100;

type Located =
  | { readonly kind: "record"; readonly record: AppMint }
  | { readonly kind: "port-taken"; readonly mine: boolean }
  | { readonly kind: "not-started" };

/** The mint record of the daemon on exactly this origin; a record for another origin is not ours. */
async function recordFor(request: PanelRequest, origin: string, deps: PanelDeps): Promise<AppMint | undefined> {
  const record = await deps.readMint(request.config.port);
  return record !== undefined && record.appOrigin === origin ? record : undefined;
}

/** Polls for the record a daemon writes just after it binds; port-taken when it never appears. */
async function awaitRecord(request: PanelRequest, origin: string, deps: PanelDeps): Promise<Located> {
  for (let poll = 0; poll < RECORD_POLLS; poll += 1) {
    const record = await recordFor(request, origin, deps);
    if (record !== undefined) return { kind: "record", record };
    await deps.sleep(RECORD_POLL_MS);
  }
  return { kind: "port-taken", mine: true };
}

async function startAndAwait(request: PanelRequest, origin: string, deps: PanelDeps): Promise<Located> {
  if (!(await deps.ensureDaemon())) return { kind: "not-started" };
  return awaitRecord(request, origin, deps);
}

async function locate(request: PanelRequest, origin: string, deps: PanelDeps): Promise<Located> {
  const existing = await recordFor(request, origin, deps);
  const owner = await deps.owner(bindHost(request.config), request.config.port);
  if (owner === "other") return { kind: "port-taken", mine: false };
  if (existing !== undefined) {
    if (owner !== "none") return { kind: "record", record: existing };
    // A record with nothing listening is stale: its daemon died and its pid now runs something else.
    await deps.removeMint(existing);
    return startAndAwait(request, origin, deps);
  }
  // This user's listener without a record yet: a daemon that just bound (start --open), or a freevibe
  // without this version's panel, or another program of this user (then port-taken).
  if (owner === "me") return awaitRecord(request, origin, deps);
  return startAndAwait(request, origin, deps);
}

/** Port-taken, naming freevibe when this user's listener answers as freevibe (never another user's). */
async function portTaken(request: PanelRequest, mine: boolean, deps: PanelDeps): Promise<void> {
  const lang = deps.lang();
  const freevibe = mine && (await deps.answersAsFreevibe());
  deps.print(freevibe ? launchCopy.freevibeRunning(lang, request.config.port) : launchCopy.portTaken(lang, request.config.port));
}

function printCanonical(origin: string, deps: PanelDeps): void {
  deps.print(launchCopy.opening(deps.lang(), `${origin}/`));
  deps.print(launchCopy.noBrowser(deps.lang()));
}

export async function openWebPanel(request: PanelRequest, deps: PanelDeps): Promise<number> {
  const lang = deps.lang();
  const origin = appOrigin(request.config);
  const located = await locate(request, origin, deps);
  if (located.kind === "port-taken") {
    await portTaken(request, located.mine, deps);
    return EXIT_FAIL;
  }
  if (located.kind === "not-started") {
    deps.print(launchCopy.notStarted(lang));
    return EXIT_FAIL;
  }
  if (request.mode === "print") {
    printCanonical(origin, deps);
    return EXIT_OK;
  }
  const redirectFile = request.mode === "open" && usesRedirectFile(deps.opener.platform) ? newRedirectName() : undefined;
  const binding: LaunchBinding = { ...(request.folder !== undefined ? { folder: request.folder } : {}), ...(redirectFile !== undefined ? { redirectFile } : {}) };
  const result = await requestLaunchCode(located.record, binding, { owner: deps.owner, sleep: deps.sleep });
  if (result.kind === "port-taken") {
    deps.print(launchCopy.portTaken(lang, request.config.port));
    return EXIT_FAIL;
  }
  if (result.kind === "retry") {
    deps.print(launchCopy.retry(lang));
    return EXIT_FAIL;
  }
  if (request.mode === "code") {
    deps.print(launchCopy.code(lang, codeEntryUrl(origin), result.code));
    return EXIT_OK;
  }
  printCanonical(origin, deps);
  await openLaunchUrl(deps.opener, launchUrl(origin, result.code), redirectFile ?? newRedirectName()).catch(() => false);
  return EXIT_OK;
}
