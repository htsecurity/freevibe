/**
 * The folder gate as a hub prompt chain (web spec §6.2, §2.8 "Hub chains"): exactly the terminal's
 * gate, `inspectFolder` → home or refused card → trust card → `trustProject`, with each card opened as
 * a hub-scope `ui` prompt on the hub's PromptBroker. Presence and the live project are the hub's (they
 * run again on every unpark). The chain never throws for a user's choice: Cancel, Esc, the 10 min
 * expiry and a newer card of the same kind all end it as `cancelled`.
 */
import type { CardSpec } from "../agent/service/card-spec.js";
import { chatOnlyCard, homeFolderCard, refusedFolderCard, trustFolderCard, type TrustFolderFacts } from "../agent/service/cards-confirm.js";
import type { PromptBroker, PromptKind } from "../agent/service/prompt-broker.js";
import type { AppState } from "../app/app-state.js";
import { inspectFolder, type FolderCheck } from "../app/trust.js";
import type { Runtime } from "../lib/runtime.js";
import { revealInvisible } from "../lib/sanitize.js";
import { readyProviders } from "../providers/readiness.js";
import { displayFolder } from "./fs-browse.js";

export type GateOutcome =
  | { readonly kind: "project"; readonly root: string }
  | { readonly kind: "chat-only"; readonly from: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "refused" };

export interface GateDeps {
  /** The hub-scope broker (the consent desk's): its prompts reach every tab on `/app/api/events`. */
  readonly broker: PromptBroker;
  readonly readState: () => Promise<AppState>;
  readonly trustFacts: () => Promise<TrustFolderFacts>;
  readonly trust: (root: string) => Promise<unknown>;
  readonly createFolder: (name: string) => Promise<string>;
  readonly inspect?: (path: string) => Promise<FolderCheck>;
  /** A card of this chain opened (`id`) or was answered (`undefined`). */
  readonly onPrompt: (id: string | undefined) => void;
  /** The chain's id (S5-R3-04): each card carries it in its detail, so the tab that asked knows its cards. */
  readonly chain?: string;
}

/** The trust card's facts as the TUI builds them (main.ts): the keyless provider, its hourly limit, training. */
export function trustFactsFrom(runtime: Runtime): TrustFolderFacts {
  const keyless = readyProviders(runtime).find(({ kind, keyOptional }) => kind === "cloud" && keyOptional);
  if (keyless === undefined) return {};
  const hour = keyless.quotas.find(({ unit, window }) => unit === "requests" && window === "hour");
  return {
    keyless: {
      name: keyless.name,
      ...(hour?.limit !== undefined ? { hourlyLimit: hour.limit } : {}),
      sharedNetwork: hour?.scope === "ip",
      mayTrain: keyless.privacy.trainsOnFreeTier !== "no",
    },
  };
}

interface Choice {
  readonly value: string;
  readonly field?: string;
}

/**
 * The card's folder as the TUI's first-run card shows it (S5-R2-01): `~/…`, with invisible characters
 * spelled here because the hub stream strips bidi controls from every string.
 */
const folderDetail = (root: string): { readonly folder: string } => ({ folder: revealInvisible(displayFolder(root)) });

async function ask(deps: GateDeps, kind: PromptKind, card: CardSpec, root?: string): Promise<Choice> {
  const chain = deps.chain !== undefined ? { chain: deps.chain } : {};
  const facts = { ...(root !== undefined ? folderDetail(root) : {}), ...chain };
  const detail = Object.keys(facts).length > 0 ? { detail: facts } : {};
  const { prompt, result } = deps.broker.open({ kind, scope: { kind: "hub" }, lifetime: "ui", card, ...detail });
  deps.onPrompt(prompt.id);
  const resolution = await result;
  deps.onPrompt(undefined);
  if (resolution.by !== "client") return { value: card.cancelValue };
  return { value: resolution.value, ...(resolution.field !== undefined ? { field: resolution.field } : {}) };
}

/** "Crear una carpeta para el proyecto": `createProjectFolder` (only `~/proyectos/<name>`), then inspected again. */
async function created(deps: GateDeps, choice: Choice): Promise<FolderCheck | undefined> {
  if (choice.field === undefined) return undefined;
  try {
    const root = await deps.createFolder(choice.field);
    return await (deps.inspect ?? inspectFolder)(root);
  } catch {
    return undefined;
  }
}

async function chatOnly(deps: GateDeps, from: string): Promise<GateOutcome> {
  const choice = await ask(deps, "consent/trust-folder", chatOnlyCard("web"));
  return choice.value === "trust" ? { kind: "chat-only", from } : { kind: "cancelled" };
}

/** Step 2: the refused and home cards; the folder to go on with, or how the chain ended. */
async function placeFolder(deps: GateDeps, check: FolderCheck): Promise<FolderCheck | GateOutcome> {
  if (check.kind === "normal") return check;
  if (check.kind === "home") {
    const choice = await ask(deps, "consent/home-folder", homeFolderCard(), check.root);
    if (choice.value === "stay") return check;
    if (choice.value !== "create") return { kind: "cancelled" };
    return (await created(deps, choice)) ?? { kind: "refused" };
  }
  const choice = await ask(deps, "consent/refused-folder", refusedFolderCard(check.reason), check.root);
  if (choice.value === "stay") return chatOnly(deps, check.root);
  if (choice.value !== "create") return { kind: "cancelled" };
  const next = await created(deps, choice);
  return next === undefined || next.kind === "refused" ? { kind: "refused" } : next;
}

const isOutcome = (value: FolderCheck | GateOutcome): value is GateOutcome => !("root" in value);

/** Runs the gate for `path` (already a realpath); `wantChatOnly` is the "Solo chat" button (§5.5). */
export async function runFolderGate(path: string, wantChatOnly: boolean, deps: GateDeps): Promise<GateOutcome> {
  if (wantChatOnly) return chatOnly(deps, path);
  const placed = await placeFolder(deps, await (deps.inspect ?? inspectFolder)(path));
  if (isOutcome(placed)) return placed;
  const root = placed.root;
  const state = await deps.readState();
  if (state.privacyAck && state.trustedFolders[root] === true) return { kind: "project", root };
  const choice = await ask(deps, "consent/trust-folder", trustFolderCard(await deps.trustFacts(), "web"), root);
  if (choice.value !== "trust") return { kind: "cancelled" };
  await deps.trust(root);
  return { kind: "project", root };
}
