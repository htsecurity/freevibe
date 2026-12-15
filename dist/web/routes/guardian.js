import { randomBytes } from "node:crypto";
import { z } from "zod";
import { publicReport, reviewPacket, startGuardian, visibleChanges } from "../../guardian/monitor.js";
import { reviewerPath, reviewSnapshot } from "../../guardian/reviewer.js";
import { verifyPlan } from "./review-plan.js";
import { linkedFolders } from "../../guardian/worktrees.js";
import { ParallelReview } from "../../guardian/parallel.js";
import { validScope } from "../../guardian/protocol.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { projectPath } from "../schemas.js";
import { liveProject } from "./project-access.js";
const token = z.string().regex(/^[0-9a-f]{32}$/u);
const team = z.strictObject({
    writer: z.enum(["codex", "claude"]), reviewer: z.enum(["codex", "claude"]),
    limit: z.union([z.literal(1), z.literal(3), z.literal(5)]), planOnly: z.boolean().default(true),
    lang: z.enum(["es", "en"]), goal: z.string().max(360).optional(), confirm: z.literal(true),
}).refine(value => value.writer !== value.reviewer);
const body = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("options") }),
    z.strictObject({ action: z.literal("folders") }),
    z.strictObject({ action: z.literal("start"), scope: z.string().max(241).refine(validScope).optional(), freezeTests: z.boolean().optional(), parallel: team.optional() }),
    z.strictObject({ action: z.enum(["scan", "stop", "changes", "pause", "pulse"]), id: token }),
    z.strictObject({ action: z.literal("resume"), id: token, confirm: z.literal(true) }),
    z.strictObject({ action: z.literal("preview"), id: token, lang: z.enum(["es", "en"]), goal: z.string().max(360).optional(), reviewer: z.enum(["codex", "claude", "copy"]) }),
    z.strictObject({ action: z.literal("send"), id: token, ticket: token, confirm: z.literal(true), planOnly: z.boolean().default(true) }),
]);
const fresh = () => randomBytes(16).toString("hex");
// Only an explicitly authorized pair has a timer. Local-only watches read on request.
const watches = new WeakMap();
const scanning = new WeakSet();
const subscribed = new WeakSet();
function trackLifetime(project) {
    if (subscribed.has(project))
        return;
    subscribed.add(project);
    void project.ended().then(() => {
        const guard = watches.get(project);
        if (guard)
            dispose(project, guard);
        subscribed.delete(project);
    });
}
function dispose(project, guard) {
    if (watches.get(project) !== guard)
        return;
    clearTimeout(guard.expires);
    guard.review?.abort();
    guard.parallel?.close();
    watches.delete(project);
}
function touch(project, guard) {
    clearTimeout(guard.expires);
    guard.expires = setTimeout(() => dispose(project, guard), 15 * 60_000);
    guard.expires.unref();
}
const expired = () => new PlaneError(409, "refused", { es: "La vigilancia ha terminado. Vuelve a activarla.", en: "Monitoring has ended. Start it again." });
const busy = () => new PlaneError(409, "busy", { es: "Ya hay una revisión en curso. Espera a que termine.", en: "A review is already running. Wait for it to finish." });
const failed = () => new PlaneError(409, "refused", { es: "No se pudo revisar. Comprueba que la herramienta esté instalada, actualizada y con sesión iniciada.", en: "Review failed. Make sure the tool is installed, up to date and signed in." });
async function available(services, root) {
    const reviewers = [];
    if ((await services.features()).webShell) {
        for (const who of ["codex", "claude"])
            if (await reviewerPath(who, root))
                reviewers.push(who);
    }
    return reviewers;
}
function beginPair(services, project, guard, plan) {
    const root = project.root;
    // Do not retain request objects, cookies or bearer tokens between scans.
    return new ParallelReview(plan, {
        connected: () => watches.get(project) === guard && services.auth.hasLiveSession(guard.owner),
        read: () => guard.monitor.scan(),
        canSend: async () => {
            if (!(await services.features()).webShell || !await reviewerPath(plan.reviewer, root))
                return false;
            try {
                await verifyPlan(plan, root);
            }
            catch {
                return "account";
            }
            return (await services.features()).webShell && services.hub.live(project.pid) === project;
        },
        review: (text, signal) => reviewSnapshot(plan.reviewer, root, text, signal),
        redact: (text) => services.redact(project.session.redact(text)),
    }, guard.monitor.initial);
}
const read = (guard) => guard.parallel?.scan() ?? guard.monitor.scan();
async function guardian(context) {
    const request = requireValid(body, context.body);
    const project = liveProject(context);
    const owner = context.session?.key;
    if (project.chatOnly || !owner)
        throw new PlaneError(403, "forbidden", { es: "Abre un proyecto con archivos.", en: "Open a project with files." });
    const redact = (s) => context.services.redact(project.session.redact(s));
    const respond = (guard, scan) => sendOk(context.res, { ...publicReport(scan, redact), id: guard.id, reviewers: guard.reviewers, parallel: guard.parallel?.status() });
    if (request.action === "folders") {
        const listing = await linkedFolders(project.root, redact);
        if (!context.services.auth.hasLiveSession(owner) || context.services.hub.live(project.pid) !== project)
            throw expired();
        sendOk(context.res, listing);
        return;
    }
    if (request.action === "options") {
        sendOk(context.res, { reviewers: await available(context.services, project.root) });
        return;
    }
    const prior = watches.get(project);
    if (request.action === "start") {
        if (scanning.has(project) || prior?.review || prior?.parallel?.inFlight ||
            (prior && prior.owner !== owner && context.services.auth.hasLiveSession(prior.owner)))
            throw busy();
        scanning.add(project);
        try {
            const monitor = await startGuardian(project.root, request);
            const reviewers = await available(context.services, project.root);
            if (request.parallel && (!reviewers.includes(request.parallel.reviewer) ||
                !context.services.auth.hasLiveSession(owner) || context.res.destroyed))
                throw failed();
            if (request.parallel) {
                await verifyPlan(request.parallel, project.root, true);
                if (!context.services.auth.hasLiveSession(owner) || context.services.hub.live(project.pid) !== project ||
                    context.res.destroyed || !(await context.services.features()).webShell)
                    throw failed();
            }
            if (prior)
                dispose(project, prior);
            const guard = { id: fresh(), monitor, owner, reviewers };
            watches.set(project, guard);
            if (request.parallel)
                guard.parallel = beginPair(context.services, project, guard, request.parallel);
            touch(project, guard);
            trackLifetime(project);
            respond(guard, monitor.initial);
        }
        finally {
            scanning.delete(project);
        }
        return;
    }
    if (!prior || prior.id !== request.id || prior.owner !== owner)
        throw expired();
    if (request.action === "stop") {
        dispose(project, prior);
        sendOk(context.res, { stopped: true });
        return;
    }
    touch(project, prior);
    const pair = prior.parallel;
    pair?.pulse();
    if (request.action === "pause" || request.action === "resume") {
        if (!pair)
            throw expired();
        if (request.action === "pause")
            pair.pause();
        else {
            if (prior.review || scanning.has(project))
                throw busy();
            if (!(await context.services.features()).webShell || !pair.resume())
                throw failed();
            prior.pending = undefined;
        }
        respond(prior, pair.snapshot);
        return;
    }
    if (request.action === "pulse" && pair?.active) {
        respond(prior, pair.snapshot);
        return;
    }
    if (request.action === "send") {
        if (pair?.active || pair?.inFlight)
            throw busy();
        const packet = prior.pending;
        if (prior.review || scanning.has(project))
            throw busy();
        if (!packet || packet.ticket !== request.ticket || packet.until <= Date.now()) {
            throw new PlaneError(409, "refused", { es: "Esta vista previa ya no es válida. Prepara otra revisión.", en: "That preview is no longer valid. Prepare a new review." });
        }
        // Single use, bound to this app session, project, CLI and the exact text that was previewed.
        prior.pending = undefined;
        const controller = new AbortController();
        prior.review = controller;
        const abort = () => controller.abort();
        context.res.once("close", abort);
        try {
            if (!(await context.services.features()).webShell || watches.get(project) !== prior || context.res.destroyed)
                throw failed();
            await verifyPlan({ reviewer: packet.reviewer, planOnly: request.planOnly }, project.root);
            // The writer may have continued while the user was reading the preview. Do not incur
            // external charges for stale input, and never replace the approved text with newer data.
            const current = await read(prior);
            if (current.revision !== packet.revision) {
                throw new PlaneError(409, "refused", {
                    es: "La carpeta cambió mientras leías la vista previa. No se envió nada. Revisa los cambios y prepara otra revisión.",
                    en: "The folder changed while you were reading the preview. Nothing was sent. Check the changes and prepare a fresh review.",
                });
            }
            if (!(await context.services.features()).webShell || !context.services.auth.hasLiveSession(owner) ||
                controller.signal.aborted || watches.get(project) !== prior || packet.until <= Date.now())
                throw failed();
            const reply = await reviewSnapshot(packet.reviewer, project.root, packet.text, controller.signal);
            sendOk(context.res, { text: redact(reply) });
        }
        catch (error) {
            if (error instanceof PlaneError)
                throw error;
            throw failed();
        }
        finally {
            prior.review = undefined;
            context.res.off("close", abort);
        }
        return;
    }
    if (scanning.has(project) || prior.review)
        throw busy();
    scanning.add(project);
    try {
        const scan = await read(prior);
        if (watches.get(project) !== prior)
            throw expired();
        if (request.action === "changes") {
            sendOk(context.res, { text: visibleChanges(scan, redact), revision: scan.revision, partial: scan.partial || scan.truncated });
        }
        else if (request.action === "preview") {
            const reviewer = request.reviewer;
            if (reviewer !== "copy" && (pair?.active || pair?.inFlight))
                throw busy();
            if (!scan.patch || prior.review || (reviewer !== "copy" && !prior.reviewers.includes(reviewer)))
                throw failed();
            const packet = { revision: scan.revision, text: reviewPacket(scan, request.lang, redact, request.goal), ticket: fresh() };
            prior.pending = reviewer === "copy" ? undefined : { ...packet, reviewer, until: Date.now() + 120_000 };
            sendOk(context.res, packet);
        }
        else
            respond(prior, scan);
    }
    finally {
        scanning.delete(project);
    }
}
export const GUARDIAN_ROUTES = [
    { method: "POST", path: projectPath("guardian"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: guardian },
];
