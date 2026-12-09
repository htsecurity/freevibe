/**
 * Opening a project (web spec §2.3, §5.5): `POST /app/api/projects/open` with a path (picker), a browse
 * token (Explorar) or a pid (recents, a closed project, Reintentar, Solo chat; D20: the page never sends
 * a path it did not get from the user). The answer is the project at once, a hub card to answer first
 * (the folder gate), or a refusal the caller shows in place: 423 names who holds the folder, 409 the
 * project limit. The hub stream later reports the outcome of a card; each open sends a chain id that the
 * chain's cards and outcome carry (S5-R3-04), so only this tab treats them as its own and follows them.
 */
import { planePost } from "../api.js";
import { lang, localized, t } from "../i18n.js";
import type { HeldBy, PromptWire } from "../../src/web/protocol.js";
import { sessionGet, sessionSet } from "../storage.js";
import { heldByOf, openOf } from "./wire-check.js";

export type OpenBody =
  | { readonly path: string; readonly chatOnly?: true }
  | { readonly browseToken: string; readonly chatOnly?: true }
  | { readonly pid: string; readonly chatOnly?: true; readonly continueLast?: true };

export type OpenOutcome =
  | { readonly kind: "open"; readonly pid: string }
  | { readonly kind: "waiting"; readonly promptId: string }
  | { readonly kind: "held"; readonly text: string }
  | { readonly kind: "refused"; readonly text: string };

/** Prompt ids and chain ids are both 16 random bytes in base64url. */
const OPAQUE_ID = /^[A-Za-z0-9_-]{22}$/u;
/** At most this many claims of each kind are kept for a reload. */
const CLAIMS_KEPT = 50;
const EXPECTED_KEY = "freevibe.hubExpected";
const CHAINS_KEY = "freevibe.hubChains";

/** This tab's claims saved before a reload (S5-R4-02); read back as untrusted input. */
function restoredClaims(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(sessionGet(key) ?? "[]");
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && OPAQUE_ID.test(id)).slice(-CLAIMS_KEPT));
  } catch {
    return new Set();
  }
}

/** Hub cards this tab asked for (an open's answer named it) or answered. */
const expected = restoredClaims(EXPECTED_KEY);
/**
 * Folder chains this tab started (an open it sent, its own `freevibe web <folder>`) or answered a card of
 * (S5-R3-04): every card of a chain carries its id, so ownership is exact, never a time window. Both sets
 * are kept in this tab's session storage too (storage.ts), so a reload keeps its own card its own (S5-R4-02).
 */
const chains = restoredClaims(CHAINS_KEY);

function saveClaims(): void {
  sessionSet(EXPECTED_KEY, JSON.stringify([...expected].slice(-CLAIMS_KEPT)));
  sessionSet(CHAINS_KEY, JSON.stringify([...chains].slice(-CLAIMS_KEPT)));
}
const claimListeners = new Set<() => void>();
/** How long after a launch code signs this tab in it follows a launch outcome that has no prompt id. */
const LAUNCH_FOLLOW_MS = 30_000;
let launchUntil = 0;
const CHAIN_BYTES = 16;

function newChainId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CHAIN_BYTES));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function claimed(): void {
  for (const listener of claimListeners) listener();
}

/** `listener` runs when this tab learns that a card is its own (a card already shown may now be). */
export function onHubClaim(listener: () => void): void {
  claimListeners.add(listener);
}

/** The chain id a folder card carries (S5-R3-04). */
export function chainOf(prompt: PromptWire): string | undefined {
  const chain = prompt.detail?.chain;
  return typeof chain === "string" ? chain : undefined;
}

/**
 * This tab just signed in with a launch code: the launch's cards (`chain`) are this tab's, and so is its
 * outcome when the folder opens with no card at all.
 */
export function expectLaunch(chain?: string): void {
  launchUntil = Date.now() + LAUNCH_FOLLOW_MS;
  if (chain === undefined) return;
  chains.add(chain);
  saveClaims();
  claimed();
}

/** True once, shortly after this tab's own launch (an outcome with no card has no prompt id). */
export function takeLaunch(): boolean {
  const mine = Date.now() < launchUntil;
  launchUntil = 0;
  return mine;
}

/** The hub card `promptId` was asked for in this tab (an open joined a chain already running). */
export function expectOpen(promptId: string): void {
  expected.add(promptId);
  saveClaims();
  claimed();
}

/** This tab answered a hub card: the rest of its chain, and its outcome, are this tab's too. */
export function noteHubAnswer(prompt: PromptWire): void {
  expected.add(prompt.id);
  const chain = chainOf(prompt);
  if (chain !== undefined) chains.add(chain);
  saveClaims();
}

/** Whether this tab asked for hub card `prompt` (S5-R2-01, S5-R3-04): its id or its chain is this tab's. */
export function ownsHubCard(prompt: PromptWire): boolean {
  const chain = chainOf(prompt);
  return expected.has(prompt.id) || (chain !== undefined && chains.has(chain));
}

/** True once for the outcome of a chain this tab asked for (by its first card's id or its chain id). */
export function takeOutcome(promptId: string | undefined, chain: string | undefined): boolean {
  const byPrompt = promptId !== undefined && expected.delete(promptId);
  const byChain = chain !== undefined && chains.delete(chain);
  if (byPrompt || byChain) saveClaims();
  return byPrompt || byChain;
}

const HELD_CLIENT = { tui: "heldTui", headless: "heldHeadless", web: "heldWeb" } as const;

export function heldText(heldBy: HeldBy | undefined): string {
  if (heldBy === undefined) return t("projectHeld", { client: t("heldTui"), t: "—" });
  const time = new Date(heldBy.since).toLocaleTimeString(lang() === "es" ? "es-ES" : "en", { hour: "2-digit", minute: "2-digit" });
  return t("projectHeld", { client: t(HELD_CLIENT[heldBy.client]), t: time });
}

export async function openProject(body: OpenBody): Promise<OpenOutcome> {
  // The chain id goes with the request, so the chain's cards are known as this tab's before they arrive.
  const chain = newChainId();
  chains.add(chain);
  saveClaims();
  const result = await planePost("/app/api/projects/open", { ...body, chain }, openOf);
  if (!result.ok || result.data.status === "open") {
    chains.delete(chain);
    saveClaims();
  }
  if (result.ok) {
    if (result.data.status === "open") return { kind: "open", pid: result.data.pid };
    expectOpen(result.data.promptId);
    return { kind: "waiting", promptId: result.data.promptId };
  }
  if (result.status === 423) return { kind: "held", text: heldText(heldByOf(result.heldBy)) };
  if (result.code === "limit") return { kind: "refused", text: t("limitProjects") };
  return { kind: "refused", text: result.message !== undefined ? localized(result.message) : t("pickerFailed") };
}

/** Shows the project (its route) once it is open; false when the page already shows that route. */
export function goToProject(pid: string): boolean {
  const hash = `#/p/${pid}`;
  if (window.location.hash === hash) return false;
  window.location.hash = hash;
  return true;
}
