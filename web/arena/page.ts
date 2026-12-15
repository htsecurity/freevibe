/**
 * `#/arena` (design "Web"): the new-run form, `#/arena/<runId>` the live race then its results, and
 * `#/arena/historial` the leaderboard. Results with a page to preview start the preview server; the
 * shell's CSP frames its origin from the next page load on (static.ts), so the page reloads itself once
 * when this load's shell does not name it yet (only then: the form, the race and the history never
 * reload, and neither does a page whose judge is still reading: it offers the reload control instead). One view at a time; a view that is left closes its stream and timers. A run with no result
 * that is not live here (a terminal run, or one that was interrupted) shows its last saved lanes and
 * is fetched again every few seconds. The results' «Juez IA» panel loads the judge models once per page
 * load, remembers the last judge picked (else prefers a model that did not race), keeps one state per
 * run (a judge still reading one run never shows on another), is redrawn on its own (with the cards'
 * score chips) so the previews keep running while a judge reads, and puts the keyboard focus where the
 * next step is after each redraw (only when it was in the panel or nowhere). A judge's answer is announced
 * only while its run is on screen. The verdict is asked for in the page's language.
 */
import { challengeByCode } from "./deck.js";
import { byId, el } from "../dom.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import { sessionGet, sessionRemove, sessionSet, storageGet, storageSet } from "../storage.js";
import { openStream, type LiveStream } from "../project/stream.js";
import type { ArenaHistoryWire, ArenaModelsWire, ArenaRunWire } from "../../src/web/protocol-arena.js";
import { arenaApi, type StartRequest } from "./api.js";
import { eventOf } from "./checks.js";
import { remainingPicks } from "./form-model.js";
import { initialForm, renderForm, type FormState } from "./form.js";
import { renderHistory } from "./history.js";
import { initialJudge, JUDGE_CHOICE_KEY, type JudgeChoices } from "./judge-format.js";
import { JUDGE_FOCUS, JUDGE_PANEL_ID, judgeElapsed, markJudgeScores, renderJudgePanel, type JudgeHooks, type JudgePhase } from "./judge-panel.js";
import { shortModel, usdCap } from "./model.js";
import { mountRace, type RaceView } from "./race.js";
import { renderResults, type FrameState } from "./results.js";

/** How long the finished board stays on screen before the results replace it. */
const FINISH_HOLD_MS = 1_800;
/** How often a run without a result that is not live here is fetched again. */
const ORPHAN_POLL_MS = 3_000;
/** How often the busy judge's elapsed time is redrawn. */
const JUDGE_TICK_MS = 1_000;

export type ArenaRoute = { readonly view: "new"; readonly code?: string } | { readonly view: "history" } | { readonly view: "run"; readonly runId: string; readonly blind?: boolean };

/** This tab already reloaded once for this preview origin (no reload loop if the CSP still lacks it). */
const RELOAD_KEY = "freevibe.arenaFrame";

type View =
  | { readonly kind: "form"; readonly models: ArenaModelsWire; readonly note?: () => HTMLElement; readonly busy: boolean }
  | { readonly kind: "race"; readonly run: ArenaRunWire; readonly race: RaceView }
  | { readonly kind: "results"; readonly run: ArenaRunWire }
  | { readonly kind: "history"; readonly history: ArenaHistoryWire }
  | { readonly kind: "message"; readonly text: () => string };

let active = false;
let generation = 0;
let view: View | undefined;
let stream: LiveStream | undefined;
let formState: FormState | undefined;
const drafts = new Map<string, FormState>();
let challenge: string | undefined;
let blind = false;
let frames: FrameState = { kind: "none" };
let framesReady: Promise<void> | undefined;
let pending: number | undefined;
/** The judge models, loaded once per page load (again after a failure). */
let judgeChoices: JudgeChoices | "loading" | "failed" | undefined;
/** A run's judge panel: its model and phase. */
interface JudgeState {
  readonly choice?: string;
  readonly phase: JudgePhase;
}
/** One judge panel state per run seen in this page load (a judge in flight keeps its own across views). */
const judgeStates = new Map<string, JudgeState>();
/** The id to focus after the next redraw of the judge panel (the next step after an answer). */
let judgeFocus: string | undefined;
let judgeTick: number | undefined;

const body = (): HTMLElement => byId("arena-body", HTMLElement);
const say = (text: string): void => { byId("arena-live", HTMLElement).textContent = text; };

/** A judge request is in flight on some run (its answer would be lost to a reload). */
const judgeReading = (): boolean => [...judgeStates.values()].some((state) => state.phase.kind === "busy");

/** Starts the preview server once per page load and decides whether this page may frame it. */
function ensureFrames(): Promise<void> {
  framesReady ??= arenaApi.preview().then((result) => {
    if (!result.ok) return;
    const origin = result.data.origin;
    const allowed = document.querySelector<HTMLMetaElement>('meta[name="fv-frame-origin"]')?.content;
    if (allowed === origin) {
      frames = { kind: "ready", origin };
      sessionRemove(RELOAD_KEY);
      return;
    }
    // A reload would close a judge's request and abort it (maybe after it was billed): the «reload for
    // previews» control is offered instead, for the user to press once it answered.
    if (!judgeReading() && sessionGet(RELOAD_KEY) !== origin && sessionSet(RELOAD_KEY, origin)) {
      window.location.reload();
      return;
    }
    frames = { kind: "reload" };
  });
  return framesReady;
}

function reloadForPreviews(): void {
  sessionRemove(RELOAD_KEY);
  window.location.reload();
}

function closeLive(): void {
  stream?.close();
  stream = undefined;
  if (pending !== undefined) window.clearTimeout(pending);
  pending = undefined;
  if (view?.kind === "race") view.race.destroy();
  stopJudgeTick();
}

function setView(next: View): void {
  if (view?.kind === "race" && view !== next && !(next.kind === "race" && next.race === view.race)) view.race.destroy();
  view = next;
  render();
}

function noteNode(text: string, tone: "error" | "info"): HTMLElement {
  return el("p", { className: "banner ar-note", role: "alert", dataset: { tone }, text });
}

/** The busy answer with a link to the run that is going on. */
function busyNode(text: string, runId: string): HTMLElement {
  return el("p", { className: "banner ar-note", role: "alert", dataset: { tone: "info" } }, [
    el("span", { text: `${text} ` }),
    el("a", { href: `#/arena/${encodeURIComponent(runId)}`, text: t("arBusyLink") }),
  ]);
}

function confirmNode(worstUsd: number, request: StartRequest, models: ArenaModelsWire): HTMLElement {
  const yes = el("button", { type: "button", className: "btn btn-primary", text: t("arConfirmYes") });
  const no = el("button", { type: "button", className: "btn", text: t("arCancel") });
  const plans = request.models.filter(ref => ref.startsWith("account/")).map(ref => {
    const row = formState?.accounts?.find(model => model.ref === ref);
    return row ? row.providerName + " · " + row.name : shortModel(ref);
  });
  const api = models.models.filter(m => !m.free && request.models.includes(m.ref));
  const consent = { ...request, ...(plans.length ? { confirmAccount: true as const } : {}), ...(worstUsd > 0 ? { confirmPaid: true as const } : {}) };
  yes.addEventListener("click", () => void submit(consent, models));
  const title = plans.length ? (worstUsd > 0 ? "arBothConsent" : "arAccountsConsent") : "arConfirmTitle";
  no.addEventListener("click", () => setView({ kind: "form", models, busy: false }));
  const box = el("div", { className: "ar-confirm", role: "alertdialog", "aria-labelledby": "ar-confirm-h", "aria-describedby": "ar-confirm-d" }, [
    el("h3", { id: "ar-confirm-h", className: "ar-label", text: t(title) }),
    el("div", { id: "ar-confirm-d", className: "ar-payment" }, [
      plans.length > 0 && el("strong", { text: t("arQuotaPicks", { models: plans.join(", ") }) }),
      plans.length > 0 && el("p", { text: t("arPlanNote") }),
      worstUsd > 0 && el("strong", { text: t("arApiPicks", { models: api.map(row => row.providerName + " · " + row.name).join(", ") }) }),
      worstUsd > 0 && el("p", { text: t("arWorstPaid", { usd: usdCap(worstUsd) }) }),
    ]),
    el("div", { className: "ar-actions" }, [yes, no]),
  ]);
  window.setTimeout(() => no.focus(), 0);
  return box;
}

async function submit(request: StartRequest, models: ArenaModelsWire): Promise<void> {
  const mine = generation;
  setView({ kind: "form", models, busy: true });
  const result = await arenaApi.start(request);
  if (mine !== generation) return;
  if (result.ok) {
    window.location.hash = "#/arena/" + result.data.runId + (formState?.blind ? "/blind" : "");
    return;
  }
  const worst = result.detail?.worstCaseUsd;
  if (result.detail?.needsConfirmation === true && typeof worst === "number") {
    setView({ kind: "form", models, busy: false, note: () => confirmNode(worst, request, models) });
    return;
  }
  const message = result.message;
  const text = (): string => (message !== undefined ? localized(message) : t("arError", { r: result.code }));
  const running = result.detail?.runId;
  setView({ kind: "form", models, busy: false, note: () => (typeof running === "string" ? busyNode(text(), running) : noteNode(text(), "error")) });
}

async function vote(run: ArenaRunWire, lane: number): Promise<boolean> {
  const result = await arenaApi.vote(run.runId, lane);
  if (!result.ok) {
    say(t("arVoteFailed"));
    return false;
  }
  if (view?.kind === "results" && view.run.runId === run.runId) view = { kind: "results", run: { ...view.run, vote: { lane, at: Date.now() } } };
  return true;
}

function stopJudgeTick(): void {
  if (judgeTick !== undefined) window.clearInterval(judgeTick);
  judgeTick = undefined;
}

/** The run whose results are on screen, if any. */
const shownRun = (): ArenaRunWire | undefined => (active && view?.kind === "results" ? view.run : undefined);

/** The busy judge's clock ticks while the panel shows it. */
function syncJudgeTick(): void {
  const run = shownRun();
  if (run === undefined || judgeStates.get(run.runId)?.phase.kind !== "busy") {
    stopJudgeTick();
    return;
  }
  judgeTick ??= window.setInterval(() => {
    const clock = document.querySelector<HTMLElement>(`#${JUDGE_PANEL_ID} .ar-judge-clock`);
    const since = Number(clock?.dataset.since);
    if (clock !== null && Number.isFinite(since)) clock.textContent = judgeElapsed(since, Date.now());
  }, JUDGE_TICK_MS);
}

/** The model the select starts on: the remembered one while offered, else a model that did not race (initialJudge). */
const firstJudge = (run: ArenaRunWire): string | undefined =>
  typeof judgeChoices === "object" ? initialJudge(judgeChoices, storageGet(JUDGE_CHOICE_KEY), run.models) : undefined;

/** The panel state of `run`: kept per run, a fresh one the first time (its model filled in once the list is loaded). */
function judgeStateOf(run: ArenaRunWire): JudgeState {
  const known = judgeStates.get(run.runId);
  if (known !== undefined && known.choice !== undefined) return known;
  const choice = firstJudge(run);
  if (known !== undefined) {
    const filled: JudgeState = { ...known, ...(choice !== undefined ? { choice } : {}) };
    judgeStates.set(run.runId, filled);
    return filled;
  }
  const fresh: JudgeState = { phase: { kind: "idle" }, ...(choice !== undefined ? { choice } : {}) };
  judgeStates.set(run.runId, fresh);
  return fresh;
}

/** Redraws the judge panel and the cards' chips in place (the previews are left alone), then sets the focus. */
function refreshJudge(): void {
  const run = shownRun();
  if (run?.result === undefined) return;
  const panel = document.getElementById(JUDGE_PANEL_ID);
  if (panel === null) return;
  const current = document.activeElement;
  const inPanel = current instanceof HTMLElement && panel.contains(current);
  const focused = inPanel ? current.id : "";
  panel.replaceWith(renderJudgePanel({ ...judgeHooks(run), lanes: run.result.lanes, ...(run.judge !== undefined ? { verdict: run.judge } : {}) }));
  // The next step takes the focus only from the panel (or from nowhere): a verdict that arrives a minute
  // later never pulls the keyboard away from where the user went meanwhile.
  const free = inPanel || current === null || current === document.body;
  const target = (free ? judgeFocus : undefined) ?? focused;
  judgeFocus = undefined;
  // The wanted step first; a control that is gone (the confirm box after its answer) falls back to «Juzgar».
  const node = (target !== "" ? document.getElementById(target) : null) ?? (focused !== "" ? document.getElementById(JUDGE_FOCUS.ask) : null);
  node?.focus();
  markJudgeScores(body().querySelector(".ar-cards"), run.judge);
  syncJudgeTick();
}

/** Updates the panel of `runId`; it is redrawn only while that run is on screen. `focus`: where the keyboard goes next. */
function setJudging(runId: string, next: Partial<JudgeState>, focus?: string): void {
  const known = judgeStates.get(runId);
  if (known === undefined) return;
  judgeStates.set(runId, { ...known, ...next });
  if (shownRun()?.runId !== runId) return;
  if (focus !== undefined) judgeFocus = focus;
  refreshJudge();
}

function loadJudges(): void {
  if (judgeChoices !== undefined && judgeChoices !== "failed") return;
  judgeChoices = "loading";
  void arenaApi.models().then((result) => {
    const models = result.ok ? result.data : undefined;
    judgeChoices = models?.judges !== undefined && models.judgeCapUsd !== undefined
      ? { judges: models.judges, capUsd: models.judgeCapUsd, ...(models.judgeDefault !== undefined ? { judgeDefault: models.judgeDefault } : {}) }
      : "failed";
    // After «Reintentar» the focus waits on the loading line: the answer's next step takes it (a first
    // load, with the focus anywhere else, leaves it alone).
    if (document.activeElement?.id === JUDGE_FOCUS.loading) judgeFocus = judgeChoices === "failed" ? JUDGE_FOCUS.retry : judgeChoices.judges.length > 0 ? JUDGE_FOCUS.model : JUDGE_FOCUS.none;
    const run = shownRun();
    const state = run === undefined ? undefined : judgeStates.get(run.runId);
    if (run !== undefined && state !== undefined && state.choice === undefined) {
      const choice = firstJudge(run);
      if (choice !== undefined) judgeStates.set(run.runId, { ...state, choice });
    }
    refreshJudge();
  });
}

/** The phase shown while the server answers: a paid judge's first ask only checks its cost, nothing reads yet. */
function waitingPhase(model: string, confirmPaid: boolean): JudgePhase {
  const free = typeof judgeChoices === "object" && judgeChoices.judges.find((item) => item.ref === model)?.free === true;
  return free || confirmPaid ? { kind: "busy", since: Date.now() } : { kind: "checking" };
}

/** Announces `text` only while `runId`'s results are on screen (its panel shows the state when the user comes back). */
function sayFor(runId: string, text: string): void {
  if (shownRun()?.runId === runId) say(text);
}

/**
 * Asks the server's judge (a paid one first answers with its worst case, then waits for the owner's yes).
 * The run's lanes are taken now, so the answer names its winner from them; it is announced only while
 * that run is on screen, never on another run or the history.
 */
async function askJudge(run: ArenaRunWire, confirmPaid: boolean): Promise<void> {
  const { runId } = run;
  const state = judgeStates.get(runId);
  const model = state?.choice;
  if (model === undefined || state?.phase.kind === "busy" || state?.phase.kind === "checking") return;
  const lanes = run.result?.lanes ?? [];
  const phase = waitingPhase(model, confirmPaid);
  setJudging(runId, { phase }, JUDGE_FOCUS.busy);
  say(t(phase.kind === "busy" ? "arJudgeBusy" : "arJudgeChecking"));
  const result = await arenaApi.judge(runId, { model, lang: lang(), ...(confirmPaid ? { confirmPaid: true as const } : {}) });
  if (result.ok) {
    const verdict = result.data;
    if (view?.kind === "results" && view.run.runId === runId) view = { kind: "results", run: { ...view.run, judge: verdict } };
    setJudging(runId, { phase: { kind: "idle" } }, JUDGE_FOCUS.verdict);
    const winner = lanes.find((lane) => lane.lane === verdict.winner)?.model;
    sayFor(runId, winner !== undefined ? t("arJudgeDone", { model: shortModel(winner) }) : t("arJudgeDoneNone"));
    return;
  }
  const worst = result.detail?.worstCaseUsd;
  if (result.detail?.needsConfirmation === true && typeof worst === "number") {
    setJudging(runId, { phase: { kind: "confirm", worstUsd: worst } }, JUDGE_FOCUS.yes);
    sayFor(runId, t("arJudgeConfirmTitle"));
    return;
  }
  const message = result.message;
  const text = (): string => t("arJudgeFailed", { r: message !== undefined ? localized(message) : result.code });
  setJudging(runId, { phase: { kind: "error", text } }, JUDGE_FOCUS.error);
  sayFor(runId, text());
}

function judgeHooks(run: ArenaRunWire): JudgeHooks {
  const state = judgeStateOf(run);
  return {
    state: { choices: judgeChoices ?? "loading", phase: state.phase, ...(state.choice !== undefined ? { choice: state.choice } : {}) },
    choose: (ref) => {
      storageSet(JUDGE_CHOICE_KEY, ref);
      setJudging(run.runId, { choice: ref, phase: { kind: "idle" } }, JUDGE_FOCUS.model);
    },
    ask: (confirmPaid) => void askJudge(run, confirmPaid),
    cancel: () => setJudging(run.runId, { phase: { kind: "idle" } }, JUDGE_FOCUS.ask),
    retry: () => {
      judgeChoices = undefined;
      loadJudges();
      judgeFocus = JUDGE_FOCUS.loading;
      refreshJudge();
    },
  };
}

function render(): void {
  if (!active || view === undefined) return;
  const current = view;
  switch (current.kind) {
    case "form":
      body().replaceChildren(renderForm({
        code: challenge, models: current.models, state: formState ?? initialForm(current.models), busy: current.busy,
        save: (state) => { formState = state; },
        submit: (request) => void submit(request, current.models),
        ...(current.note !== undefined ? { note: current.note() } : {}),
      }));
      return;
    case "race":
      if (current.race.root.parentElement !== body()) body().replaceChildren(current.race.root);
      return;
    case "results":
      if (current.run.result !== undefined && (!blind || current.run.result.lanes.filter((lane) => lane.preview !== undefined).length < 2)) loadJudges();
      body().replaceChildren(renderResults(current.run, { blind, frames, reload: reloadForPreviews, vote: (lane) => vote(current.run, lane), judge: judgeHooks(current.run) }));
      syncJudgeTick();
      return;
    case "history":
      body().replaceChildren(renderHistory(current.history, lang() === "en" ? "en-GB" : "es-ES"));
      return;
    case "message":
      body().replaceChildren(noteNode(current.text(), "info"));
  }
}

function showResults(run: ArenaRunWire, mine: number): void {
  closeLive();
  const previews = run.result?.lanes.some((lane) => lane.preview !== undefined) === true;
  if (!previews) {
    setView({ kind: "results", run });
    if (run.result === undefined && !run.live) pending = window.setTimeout(() => void openRun(run.runId, mine), ORPHAN_POLL_MS);
    return;
  }
  // Previews need the frame decision; results wait for it (it is quick, and done once per load).
  void ensureFrames().then(() => {
    if (mine === generation) setView({ kind: "results", run });
  });
}

/** The last lanes drawn as they ended, a short hold so the finish is seen, then the results. */
function finishRace(race: RaceView, run: ArenaRunWire, mine: number): void {
  for (const lane of run.lanes) race.lane(lane, run.totalCostUsd);
  race.finished();
  stream?.close();
  stream = undefined;
  pending = window.setTimeout(() => {
    pending = undefined;
    if (mine === generation) showResults(run, mine);
  }, FINISH_HOLD_MS);
}

function follow(run: ArenaRunWire, mine: number): void {
  const race = mountRace(run, () => void arenaApi.stop(run.runId));
  setView({ kind: "race", run, race });
  stream = openStream(arenaApi.eventsPath(run.runId), {
    after: () => undefined,
    onLink: (up) => race.link(up),
    onGone: () => setView({ kind: "message", text: () => t("arNotFound") }),
    onFrame: (frame) => {
      if (mine !== generation) return;
      const event = eventOf(frame.e);
      if (event === undefined) return;
      switch (event.type) {
        case "snapshot":
          if (event.run.result !== undefined) showResults(event.run, mine);
          else for (const lane of event.run.lanes) race.lane(lane, event.run.totalCostUsd);
          return;
        case "lane-update":
          race.lane(event.lane, event.totalCostUsd);
          return;
        case "lane-done":
          race.lane(event.lane, event.totalCostUsd);
          say(`${event.lane.model}: ${t("stFinished")}`);
          return;
        case "arena-stop":
          race.stopped(event.reason, event.totalCostUsd);
          return;
        case "arena-done":
          say(t("arResults"));
          finishRace(race, event.run, mine);
      }
    },
  });
}

async function openRun(runId: string, mine: number): Promise<void> {
  const result = await arenaApi.run(runId);
  if (mine !== generation) return;
  if (!result.ok) {
    setView({ kind: "message", text: () => (result.status === 404 ? t("arNotFound") : t("arError", { r: result.message !== undefined ? localized(result.message) : result.code })) });
    return;
  }
  if (result.data.result !== undefined || !result.data.live) showResults(result.data, mine);
  else follow(result.data, mine);
}

async function openForm(mine: number): Promise<void> {
  setView({ kind: "message", text: () => t("arLoadingModels") });
  const result = await arenaApi.models();
  if (mine !== generation) return;
  if (!result.ok) {
    setView({ kind: "message", text: () => t("arError", { r: result.message !== undefined ? localized(result.message) : result.code }) });
    return;
  }
  if (!formState) {
    const brief = challenge ? challengeByCode(challenge, lang()) : undefined;
    const initial = initialForm(result.data);
    formState = { ...initial, task: brief?.task ?? "", blind: !!brief, picked: initial.picked.filter((ref) => result.data.models.some((m) => m.ref === ref && m.free)) };
  }
  // A stale paid or account selection must not be sent while invisible.
  const before = formState;
  let accounts;
  if (before.picked.some(ref => ref.startsWith("account/")) && result.data.checkAllowed) {
    const refreshed = await arenaApi.accountModels();
    if (mine !== generation) return;
    accounts = refreshed.ok ? refreshed.data : [];
  }
  const picked = remainingPicks(before.picked, [...result.data.models, ...(accounts ?? [])], result.data.maxLanes);
  formState = { ...before, picked, accounts };
  const lost = picked.length !== before.picked.length;
  setView({ kind: "form", models: result.data, busy: false, ...(lost ? { note: () => noteNode(t("arLost"), "error") } : {}) });
}

async function openHistory(mine: number): Promise<void> {
  const result = await arenaApi.history();
  if (mine !== generation) return;
  setView(result.ok ? { kind: "history", history: result.data } : { kind: "message", text: () => t("arError", { r: result.code }) });
}

function markTabs(route: ArenaRoute): void {
  for (const link of document.querySelectorAll<HTMLElement>("[data-arena-tab]")) {
    const on = link.dataset.arenaTab === (route.view === "history" ? "history" : "new");
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

export function showArena(route: ArenaRoute): void {
  active = true;
  generation += 1;
  const mine = generation;
  closeLive();
  view = undefined;
  markTabs(route);
  if (formState) drafts.set(challenge ?? "", formState);
  challenge = route.view === "new" ? route.code : undefined;
  formState = drafts.get(challenge ?? "");
  blind = route.view === "run" && !!route.blind;
  if (route.view === "history") void openHistory(mine);
  else if (route.view === "run") void openRun(route.runId, mine);
  else void openForm(mine);
}

export function leaveArena(): void {
  if (!active) return;
  active = false;
  generation += 1;
  closeLive();
  stopJudgeTick();
  view = undefined;
}

export function initArena(): void {
  onLangChange(() => {
    if (challenge && formState) {
      const old = challengeByCode(challenge, lang() === "es" ? "en" : "es");
      const next = challengeByCode(challenge, lang());
      if (old && next && formState.task === old.task) formState = { ...formState, task: next.task };
    }
    if (view?.kind === "race") view.race.relabel();
    else render();
  });
}
