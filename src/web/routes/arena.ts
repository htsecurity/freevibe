/**
 * The arena routes (design "Web"): the models a run can pin, start (strict body; paid lanes need the
 * owner's yes to the worst case; a check command is refused while browser commands are off and is
 * audited), a run's state and its event stream (a snapshot on every connect, then the engine's events),
 * stop, vote, an AI judge's verdict (arena/judge-route.ts), a lane's diffs, the history with the
 * leaderboard, and the preview server whose origin becomes the shell's `frame-src`. Every answer and frame
 * passes the plane's redactor.
 */
import { fill, type Localized } from "../../agent/service/card-spec.js";
import { wireText } from "../../agent/service/detail-reveal.js";
import { redactValue } from "../../agent/service/event-redact.js";
import {
  arenaCapable, arenaPickerOrder, DEFAULT_MAX_COST_USD, DEFAULT_MAX_REQUESTS, DEFAULT_MINUTES, MAX_LANES, defaultArenaModels, estimateWorstCase, leaderboardOf, listRuns, loadLaneDiffs, loadRun,
  parseArenaSpec, saveVote, type ArenaEvent, type ArenaHandle, type ArenaStartError,
} from "../../arena/index.js";
import { sameRates, rateChange } from "../arena/service.js";
import { capProblems } from "../../arena/models.js";
import { accountChoices } from "../arena/accounts.js";
import { isPremiumPrice } from "../../models/price-tier.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import { ARENA_DIFFS_PATH, arenaRunPath, arenaStartBodySchema, arenaVoteBodySchema, WEB_MIN_LANES, type ArenaStartBody } from "../arena/schemas.js";
import { judge, judgeChoices } from "../arena/judge-route.js";
import { leaderWire, laneWire, recordWire, snapshotWire, summaryWire, type PreviewUrl } from "../arena/wire.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { WireLocalized } from "../protocol.js";
import type {
  ArenaDiffsWire, ArenaEventWire, ArenaHistoryWire, ArenaModelWire, ArenaModelsWire, ArenaPreviewWire, ArenaRunWire, ArenaStartWire, ArenaVoteWire,
} from "../protocol-arena.js";
import { emptyBodySchema } from "../schemas.js";
import { AUDIT_COMMAND_CHARS } from "./input-guard.js";
import type { RouteContext, RouteSpec } from "./types.js";

/** The history lists this many runs (newest first); the leaderboard counts every saved run. */
const HISTORY_RUNS = 50;

export const ARENA_COPY = {
  noRun: { es: "No encuentro esa carrera de la arena.", en: "That arena run was not found." },
  noProject: { es: "No encuentro ese proyecto.", en: "That project was not found." },
  busy: { es: "Ya hay una carrera en marcha. Espera a que termine o detenla.", en: "A run is already going. Wait for it to finish or stop it." },
  notRunning: { es: "Esa carrera ya ha terminado.", en: "That run has already finished." },
  noLane: { es: "Esa carrera no tiene ese carril.", en: "That run has no such lane." },
  stillRunning: { es: "Elige ganador cuando termine la carrera.", en: "Pick a winner once the run has finished." },
  untrusted: {
    es: "Esa carpeta no es de confianza. Ábrela como proyecto y confía en ella antes de usarla en la arena.",
    en: "That folder is not trusted. Open it as a project and trust it before using it in the arena.",
  },
  checkOff: { es: "Los comandos desde el navegador están desactivados en Ajustes › Agente: quita el comando de comprobación.", en: "Commands from the browser are turned off in Settings › Agent: remove the check command." },
  confirmPaid: {
    es: "Algunos modelos son de pago: las peticiones nuevas se paran al gastar {usd}. La que ya esté en curso se paga entera, y una sola petición puede costar más que el tope de su carril.",
    en: "Some models are paid: new requests stop once {usd} is spent. One already running is paid in full, and a single request can cost more than its lane's cap.",
  },
} as const satisfies Record<string, WireLocalized>;

/** 409 busy, with the running run's id so the page can link to it. */
const busyError = (runId: string | undefined): PlaneError =>
  new PlaneError(409, "busy", ARENA_COPY.busy, undefined, undefined, runId === undefined ? undefined : { runId });

const redactorOf = (context: RouteContext): { readonly redact: (text: string) => string } => ({ redact: context.services.redact });

const previewUrlOf = (context: RouteContext): PreviewUrl => {
  const server = context.services.arena.previewNow();
  return server === undefined ? undefined : (runId, lane, entry) => server.url(runId, lane, entry);
};

const usdText = (value: number): string => `$${value.toFixed(2)}`;

function modelWire(model: LiveModelInfo): ArenaModelWire {
  return {
    ...(isPremiumPrice(model) ? { premium: true as const } : {}),
    ref: model.ref, name: model.displayName, provider: model.providerId, providerName: model.providerName, free: model.isFree,
    inPer1M: model.inputPer1M, outPer1M: model.outputPer1M, ...(model.capabilitySource === "measured" ? { score: model.coding } : {}),
  };
}

async function planModels(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const { models } = await accountChoices(context);
  sendOk(context.res, redactValue({ models }, redactorOf(context)));
}

async function models(context: RouteContext): Promise<void> {
  const { services } = context;
  // One discovery for both lists: the race's models are the tool-capable ones among the judge's.
  const [judges, projects, features] = await Promise.all([services.arena.judgeModels(), services.hub.projects(), services.features()]);
  const live = judges.live.filter(m => arenaCapable(m) && !m.ref.startsWith("account/"));
  const wire: ArenaModelsWire = {
    models: [...live].sort(arenaPickerOrder).map(modelWire),
    defaults: defaultArenaModels(live, { minLanes: WEB_MIN_LANES, fillFromLocal: true, fillWithPaid: true }),
    minLanes: WEB_MIN_LANES, maxLanes: MAX_LANES,
    caps: { maxCostUsd: DEFAULT_MAX_COST_USD, maxCostPerLaneUsd: DEFAULT_MAX_COST_USD, maxRequests: DEFAULT_MAX_REQUESTS, minutes: DEFAULT_MINUTES },
    projects: projects.filter((project) => project.trusted && !project.chatOnly).map((project) => ({ pid: project.pid, name: project.name })),
    checkAllowed: features.webShell,
    ...judgeChoices(judges),
  };
  sendOk(context.res, redactValue(wire, redactorOf(context)));
}

/** The root of a project the owner trusted; never a chat-only workspace. */
async function trustedRoot(context: RouteContext, pid: string): Promise<string> {
  const known = (await context.services.hub.projects()).find((project) => project.pid === pid);
  if (known === undefined) throw new PlaneError(404, "not-found", ARENA_COPY.noProject);
  if (!known.trusted || known.chatOnly) throw new PlaneError(409, "refused", ARENA_COPY.untrusted);
  const root = await context.services.hub.rootOf(pid);
  if (root === undefined) throw new PlaneError(404, "not-found", ARENA_COPY.noProject);
  return root;
}

function startRefusal(error: ArenaStartError): PlaneError {
  const message: Localized = { en: error.message.en, es: error.message.es };
  if (error.code === "invalid-spec") return new PlaneError(400, "invalid", message, error.fields);
  return new PlaneError(409, "refused", message, undefined, undefined, { reason: error.code, ...(error.models !== undefined ? { models: error.models.join(", ") } : {}) });
}

/** SC-18, D22: a check command typed in the browser is a host command: audited run or refused, redacted. */
async function auditStart(context: RouteContext, body: ArenaStartBody, outcome: "started" | "refused", reason?: string): Promise<void> {
  const fields = {
    models: body.models.join(", "),
    ...(body.check !== undefined ? { check: context.services.redact(body.check).slice(0, AUDIT_COMMAND_CHARS) } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
  await context.services.audit.write(outcome === "started" ? "arena.start" : "arena.start.refused", fields);
}

async function start(context: RouteContext): Promise<void> {
  const body = requireValid(arenaStartBodySchema, context.body);
  const { services } = context;
  if (body.check !== undefined && !(await services.features()).webShell) {
    await auditStart(context, body, "refused", "web-shell-off");
    throw new PlaneError(403, "forbidden", ARENA_COPY.checkOff);
  }
  if (services.arena.running()) throw busyError(services.arena.runningId());
  const projectRoot = body.pid === undefined ? undefined : await trustedRoot(context, body.pid);
  const input = {
    task: body.task, models: body.models, ...(projectRoot !== undefined ? { projectRoot } : {}),
    ...(body.caps !== undefined ? { caps: body.caps } : {}), ...(body.check !== undefined ? { check: body.check } : {}),
  };
  const parsed = parseArenaSpec(input);
  if (!parsed.ok) throw startRefusal(parsed.error);
  // The engine checks the models again; checking here first means an unknown name is never priced as paid.
  const accountRefs = parsed.spec.models.filter(ref => ref.startsWith("account/"));
  const gatewayRefs = parsed.spec.models.filter(ref => !ref.startsWith("account/"));
  const { live, problem } = await services.arena.checkModels(gatewayRefs);
  if (problem !== undefined) {
    await auditStart(context, body, "refused", problem.code);
    throw startRefusal(problem);
  }
  const gatewaySpec = { ...parsed.spec, models: gatewayRefs };
  const invalidCap = capProblems(gatewaySpec, live);
  if (invalidCap) throw startRefusal(invalidCap);
  const estimate = estimateWorstCase(gatewaySpec, live);
  if (body.paidRates && !sameRates(body.paidRates, estimate.lanes)) {
    throw new PlaneError(409, "refused", rateChange, undefined, undefined, { reason: "rates-changed" });
  }
  const usesAccount = accountRefs.length > 0;
  if (usesAccount && !(await services.features()).webShell) {
    throw new PlaneError(403, "forbidden", { es: "Las herramientas locales están desactivadas.", en: "Local tools are disabled." });
  }
  if ((usesAccount && body.confirmAccount !== true) || (estimate.needsConfirmation && body.confirmPaid !== true)) {
    const message = usesAccount
      ? { es: "Confirma el uso de cuota de tus cuentas.", en: "Confirm use of your account quota." }
      : fill(ARENA_COPY.confirmPaid, { usd: usdText(estimate.worstCaseUsd) });
    throw new PlaneError(409, "refused", message, undefined, undefined, {
      needsConfirmation: true, worstCaseUsd: estimate.worstCaseUsd, ...(usesAccount ? { usesAccount: true } : {}),
    });
  }
  const plans = usesAccount ? (await accountChoices(context, accountRefs, projectRoot)).plans : undefined;
  const started = await services.arena.start(input, services.lang(), plans, estimate.lanes.filter(lane => !lane.isFree));
  if (!started.ok) {
    if ("busy" in started) throw busyError(context.services.arena.runningId());
    await auditStart(context, body, "refused", started.error.code);
    throw startRefusal(started.error);
  }
  await auditStart(context, body, "started");
  sendOk<ArenaStartWire>(context.res, { runId: started.handle.runId });
}

const runIdOf = (context: RouteContext): string => context.params[0] ?? "";

/** The live snapshot while the run goes on here, else run.json, else the finished handle's snapshot. */
async function runWire(context: RouteContext, runId: string): Promise<ArenaRunWire | undefined> {
  const handle = context.services.arena.handle(runId);
  const previewUrl = previewUrlOf(context);
  if (handle !== undefined && handle.snapshot().result === undefined) return snapshotWire(handle.snapshot(), previewUrl);
  const record = await loadRun(runId);
  if (record !== undefined) return recordWire(record, previewUrl);
  return handle === undefined ? undefined : snapshotWire(handle.snapshot(), previewUrl);
}

async function getRun(context: RouteContext): Promise<void> {
  const run = await runWire(context, runIdOf(context));
  if (run === undefined) throw new PlaneError(404, "not-found", ARENA_COPY.noRun);
  sendOk(context.res, redactValue(run, redactorOf(context)));
}

function eventWire(event: ArenaEvent, handle: ArenaHandle, previewUrl: PreviewUrl): ArenaEventWire {
  switch (event.type) {
    case "lane-update": return { type: "lane-update", lane: laneWire(event.lane), totalCostUsd: event.totalCostUsd };
    case "lane-done": return { type: "lane-done", lane: laneWire(event.lane), totalCostUsd: handle.snapshot().totalCostUsd };
    case "arena-stop": return { type: "arena-stop", reason: event.reason, totalCostUsd: event.totalCostUsd };
    case "arena-done": return { type: "arena-done", run: snapshotWire(handle.snapshot(), previewUrl) };
  }
}

/** A snapshot on every connect (a reconnect never replays), then each engine event while the run goes on. */
async function events(context: RouteContext): Promise<void> {
  const runId = runIdOf(context);
  const run = await runWire(context, runId);
  if (run === undefined) throw new PlaneError(404, "not-found", ARENA_COPY.noRun);
  const { services } = context;
  const redactor = redactorOf(context);
  let seq = 0;
  const frame = (e: ArenaEventWire): { seq: number; at: number; e: ArenaEventWire } => ({ seq: (seq += 1), at: Date.now(), e: redactValue(e, redactor) });
  let unsubscribe: () => void = () => undefined;
  const stream = services.sse.open(context.res, `arena:${runId}`, context.session?.key ?? "", () => unsubscribe());
  const handle = services.arena.handle(runId);
  // Read and subscribe in one tick, so no event falls between the snapshot and the subscription.
  const fresh = handle !== undefined && handle.snapshot().result === undefined ? snapshotWire(handle.snapshot(), previewUrlOf(context)) : run;
  stream.send(frame({ type: "snapshot", run: fresh }));
  if (handle === undefined || !fresh.live || stream.closed()) return;
  unsubscribe = handle.subscribe((event) => stream.send(frame(eventWire(event, handle, previewUrlOf(context)))));
}

async function stop(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const handle = context.services.arena.handle(runIdOf(context));
  if (handle === undefined) throw new PlaneError(404, "not-found", ARENA_COPY.noRun);
  if (handle.snapshot().result !== undefined) throw new PlaneError(409, "refused", ARENA_COPY.notRunning);
  handle.stop();
  sendOk(context.res, { stopping: true });
}

async function vote(context: RouteContext): Promise<void> {
  const { lane } = requireValid(arenaVoteBodySchema, context.body);
  const saved = await saveVote(runIdOf(context), lane);
  if (!saved.ok) {
    if (saved.reason === "no-run") throw new PlaneError(404, "not-found", ARENA_COPY.noRun);
    if (saved.reason === "no-lane") throw new PlaneError(400, "invalid", ARENA_COPY.noLane, ["lane"]);
    throw new PlaneError(409, "busy", ARENA_COPY.stillRunning);
  }
  const at = saved.record.vote?.at ?? Date.now();
  sendOk<ArenaVoteWire>(context.res, { lane, at });
}

async function diffs(context: RouteContext): Promise<void> {
  const runId = runIdOf(context);
  const lane = Number(context.params[1]);
  if ((await loadRun(runId)) === undefined) throw new PlaneError(404, "not-found", ARENA_COPY.noRun);
  const redactor = redactorOf(context);
  // Paths and lines keep bidi and invisible characters spelled ⟨U+…⟩, like the sandbox diff (the shown text is the written one).
  const files = (await loadLaneDiffs(runId, lane)).map((diff) => ({
    path: wireText(diff.path, redactor), added: diff.added, removed: diff.removed, isNewFile: diff.isNewFile,
    lines: diff.lines.map((line) => ({ kind: line.kind, line: line.line, text: wireText(line.text, redactor) })),
  }));
  sendOk<ArenaDiffsWire>(context.res, { files });
}

async function history(context: RouteContext): Promise<void> {
  const runs = await listRuns();
  const live = (runId: string): boolean => {
    const handle = context.services.arena.handle(runId);
    return handle !== undefined && handle.snapshot().result === undefined;
  };
  const wire: ArenaHistoryWire = { runs: runs.slice(0, HISTORY_RUNS).map((run) => summaryWire(run, live(run.runId))), leaderboard: leaderboardOf(runs).map(leaderWire) };
  sendOk(context.res, redactValue(wire, redactorOf(context)));
}

/** Starts the preview server once; its origin is in the shell's CSP from the next page load on. */
async function preview(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const server = await context.services.arena.preview();
  sendOk<ArenaPreviewWire>(context.res, { origin: `http://127.0.0.1:${server.port}` });
}

export const ARENA_ROUTES: readonly RouteSpec[] = [
  { method: "POST", path: "/app/api/arena/account-models", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: planModels },
  { method: "GET", path: "/app/api/arena/models", access: "session", handle: models },
  { method: "GET", path: "/app/api/arena/runs", access: "session", handle: history },
  { method: "POST", path: "/app/api/arena/runs", access: "session", handle: start },
  { method: "GET", path: arenaRunPath(), access: "session", handle: getRun },
  { method: "GET", path: arenaRunPath("events"), access: "session", handle: events },
  { method: "POST", path: arenaRunPath("stop"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: stop },
  { method: "POST", path: arenaRunPath("vote"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: vote },
  { method: "POST", path: arenaRunPath("judge"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: judge },
  { method: "GET", path: ARENA_DIFFS_PATH, access: "session", handle: diffs },
  { method: "POST", path: "/app/api/arena/preview", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: preview },
];
