import { appOrigin, bindHost } from "../../lib/config.js";
import { requestLaunchCode } from "./client.js";
import { launchCopy } from "./copy.js";
import { newRedirectName, openLaunchUrl, usesRedirectFile } from "./open.js";
import { codeEntryUrl, launchUrl, panelAddress } from "./urls.js";
const EXIT_OK = 0;
const EXIT_FAIL = 1;
/** After a fresh start the daemon answers /health a moment before it writes app-mint-<port>.json. */
const RECORD_POLLS = 20;
const RECORD_POLL_MS = 100;
/** The mint record of the daemon on exactly this origin; a record for another origin is not ours. */
async function recordFor(request, origin, deps) {
    const record = await deps.readMint(request.config.port);
    return record !== undefined && record.appOrigin === origin ? record : undefined;
}
/** Polls for the record a daemon writes just after it binds; port-taken when it never appears. */
async function awaitRecord(request, origin, deps, started = false) {
    for (let poll = 0; poll < RECORD_POLLS; poll += 1) {
        const record = await recordFor(request, origin, deps);
        if (record !== undefined)
            return { kind: "record", record, started };
        await deps.sleep(RECORD_POLL_MS);
    }
    return { kind: "port-taken", mine: true };
}
async function startAndAwait(request, origin, deps) {
    if (!(await deps.ensureDaemon()))
        return { kind: "not-started" };
    return awaitRecord(request, origin, deps, true);
}
async function locate(request, origin, deps) {
    const existing = await recordFor(request, origin, deps);
    const owner = await deps.owner(bindHost(request.config), request.config.port);
    if (owner === "other")
        return { kind: "port-taken", mine: false };
    if (existing !== undefined) {
        if (owner !== "none")
            return { kind: "record", record: existing, started: false };
        // A record with nothing listening is stale: its daemon died and its pid now runs something else.
        await deps.removeMint(existing);
        return startAndAwait(request, origin, deps);
    }
    // This user's listener without a record yet: a daemon that just bound (start --open), or a freevibe
    // without this version's panel, or another program of this user (then port-taken).
    if (owner === "me")
        return awaitRecord(request, origin, deps);
    return startAndAwait(request, origin, deps);
}
/** Port-taken, naming freevibe when this user's listener answers as freevibe (never another user's). */
async function portTaken(request, mine, deps) {
    const lang = deps.lang();
    const freevibe = mine && (await deps.answersAsFreevibe());
    deps.print(freevibe ? launchCopy.freevibeRunning(lang, request.config.port, request.panelLang) : launchCopy.portTaken(lang, request.config.port, request.panelLang));
}
/** The address, then how to get in: by hand with `--no-open`, or what to do if the browser stays shut. */
function printCanonical(origin, request, deps) {
    deps.print(launchCopy.opening(deps.lang(), panelAddress(origin, request.panelLang)));
    deps.print(request.mode === "print" ? launchCopy.openYourself(deps.lang(), request.panelLang) : launchCopy.noBrowser(deps.lang(), request.panelLang));
}
/** A daemon this launch started outlives the command: say so, and how to stop it (a6#3). */
function printBackground(started, deps) {
    if (started)
        deps.print(launchCopy.background(deps.lang()));
}
export async function openWebPanel(request, deps) {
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
        printCanonical(origin, request, deps);
        printBackground(located.started, deps);
        return EXIT_OK;
    }
    const redirectFile = request.mode === "open" && usesRedirectFile(deps.opener.platform) ? newRedirectName() : undefined;
    const binding = { ...(request.folder !== undefined ? { folder: request.folder } : {}), ...(redirectFile !== undefined ? { redirectFile } : {}) };
    const result = await requestLaunchCode(located.record, binding, { owner: deps.owner, sleep: deps.sleep });
    if (result.kind === "port-taken") {
        deps.print(launchCopy.portTaken(lang, request.config.port, request.panelLang));
        return EXIT_FAIL;
    }
    if (result.kind === "retry") {
        deps.print(launchCopy.retry(lang, request.panelLang));
        return EXIT_FAIL;
    }
    if (request.mode === "code") {
        // The code stays the last line: it is what the user copies.
        printBackground(located.started, deps);
        deps.print(launchCopy.code(lang, codeEntryUrl(origin, request.panelLang), result.code));
        return EXIT_OK;
    }
    printCanonical(origin, request, deps);
    printBackground(located.started, deps);
    await openLaunchUrl(deps.opener, launchUrl(origin, result.code, request.panelLang), redirectFile ?? newRedirectName()).catch(() => false);
    return EXIT_OK;
}
