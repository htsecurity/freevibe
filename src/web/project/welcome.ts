/**
 * The project home's welcome card (web spec §2.4 `welcome`, §5.5, P14): the facts the TUI's welcome lines
 * show (controller.ts, views/welcome.ts), as data. The folder facts (git root and branch, the instruction
 * files, the previous session under 24 h) are read once when the session opens; mode, model, effort, budget
 * and where it runs are read live from the session. Paths never leave: the folder is the `~/…` display form,
 * instruction files are relative, and the last session's first prompt passes the project's redactor.
 */
import type { AgentSession } from "../../agent/loop.js";
import { previousSession, recentSession } from "../../agent/service/handoff.js";
import { shownFacts } from "../../agent/service/model-search.js";
import type { StatusSnapshot } from "../../agent/service/status.js";
import type { SessionStore } from "../../agent/session-store.js";
import type { EmbeddedGateway } from "../../agent/gateway/embedded.js";
import type { AppState } from "../../app/app-state.js";
import { gitBranch } from "../../app/git-branch.js";
import { hasKey, readyProviders } from "../../providers/readiness.js";
import { VERSION } from "../../version.js";
import type { WelcomeWire } from "../protocol.js";

/** What is read once per opened session. */
export interface WelcomeFolderFacts {
  readonly git: boolean;
  readonly branch?: string;
  readonly subfolder: boolean;
  readonly instructions: readonly string[];
  readonly lastSession?: { readonly ageMs: number; readonly firstPrompt: string };
}

export const NO_FOLDER_FACTS: WelcomeFolderFacts = { git: false, subfolder: false, instructions: [] };

export interface FolderFactsInput {
  readonly root: string;
  readonly session: AgentSession;
  readonly store: SessionStore;
  readonly currentId: string | undefined;
  /** The session was resumed (continueLast or an unpark): the welcome offers no other one. */
  readonly resumed: boolean;
  readonly now: number;
  readonly redact: (text: string) => string;
}

export async function welcomeFolderFacts(input: FolderFactsInput): Promise<WelcomeFolderFacts> {
  const gitRoot = input.session.instructions.gitRoot;
  const branch = await gitBranch(gitRoot).catch(() => undefined);
  const last = input.resumed ? undefined : recentSession(previousSession(await input.store.list(input.root), input.currentId), input.now);
  return {
    git: gitRoot !== undefined,
    ...(branch !== undefined ? { branch } : {}),
    subfolder: gitRoot !== undefined && gitRoot !== input.root,
    instructions: input.session.instructions.included.map((file) => file.rel),
    ...(last !== undefined ? { lastSession: { ageMs: last.ageMs, firstPrompt: input.redact(last.firstPrompt) } } : {}),
  };
}

export interface WelcomeLive {
  readonly folder: string;
  readonly session: AgentSession;
  readonly gateway: EmbeddedGateway;
  readonly state: AppState;
  readonly snapshot: StatusSnapshot | undefined;
  readonly roles: { readonly advisor?: string; readonly architect?: string };
  /** R2: the team is off and no free model was ready (ProjectSession.noModelToRun). */
  readonly noModel: boolean;
  /** app.json's once-only modelTeamNotice is set: the welcome says the upgraded team stays on. */
  readonly teamKept: boolean;
}

function readyOf(gateway: EmbeddedGateway): WelcomeWire["ready"] {
  const runtime = gateway.runtime();
  return readyProviders(runtime)
    .filter((provider) => provider.kind === "cloud")
    .map((provider) => ({ name: provider.name, keyless: provider.keyOptional && !hasKey(provider, runtime) }));
}

export function welcomeWire(facts: WelcomeFolderFacts, live: WelcomeLive): WelcomeWire {
  const localModel = live.gateway.runtime().config.localModel;
  const contextTokens = live.gateway.localWindow();
  // A free model's name without the provider's «(free)»: the card adds «gratis» (welcome-view.ts).
  const modelFacts = live.snapshot?.facts !== undefined ? shownFacts(live.snapshot.facts) : undefined;
  return {
    version: VERSION,
    folder: live.folder,
    ...facts,
    mode: live.session.mode(),
    model: live.session.model(),
    ...(modelFacts?.name !== undefined ? { modelName: modelFacts.name } : {}),
    ...(modelFacts !== undefined ? { free: modelFacts.isFree } : {}),
    ready: readyOf(live.gateway),
    ...(localModel !== undefined ? { local: { model: localModel, ...(contextTokens !== undefined ? { contextTokens } : {}) } } : {}),
    roles: live.roles,
    isolated: live.snapshot?.sandbox !== undefined,
    ...(live.snapshot?.sandbox !== undefined ? { sandbox: live.snapshot.sandbox } : {}),
    ...(live.state.effort !== undefined ? { effort: live.state.effort } : {}),
    ...(live.state.budgetUsd !== undefined ? { budgetUsd: live.state.budgetUsd } : {}),
    ...(live.noModel ? { noModel: true as const } : {}),
    ...(live.teamKept ? { teamKept: true as const } : {}),
  };
}
