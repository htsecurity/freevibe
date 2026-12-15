import { createHash } from "node:crypto";
import { reviewPacket, visibleChanges } from "./monitor.js";
/** Only active for a session in which the user explicitly approved future submissions. */
export const PAIR_DURATION = 30 * 60_000;
export const PAIR_LEASE = 90_000;
const READ_EVERY = 2_000;
const QUIET = 4_000;
const MAX_WAIT = 20_000;
const MIN_INTERVAL = 12_000;
function blockedBy(scan, driver, packet, plan) {
    if (scan.findings.some(f => f.rule === "outside-scope"))
        return "outside";
    if (scan.truncated || !scan.patch.trim() || scan.changes.some(c => c.kind === "unavailable"))
        return "incomplete";
    if (/\[redacted\]/iu.test(packet) || visibleChanges(scan, driver.redact) !== scan.patch ||
        (plan.goal && driver.redact(plan.goal) !== plan.goal))
        return "sensitive";
    return undefined;
}
/**
 * The author never waits on the reviewer. One local read at a time, at most
 * one external request in flight and one coalesced candidate, never a backlog.
 * Partial replies are not useful. Keep only the final text, version and digest.
 */
export class ParallelReview {
    plan;
    driver;
    timer;
    running;
    reading;
    waiting;
    blocked;
    suspended;
    lastLaunch = -Infinity;
    seenAt = Date.now();
    used = 0;
    closed = false;
    last;
    cache = new Map();
    endsAt = Date.now() + PAIR_DURATION;
    activeKey;
    latest;
    constructor(plan, driver, initial) {
        this.plan = plan;
        this.driver = driver;
        this.latest = initial;
        this.schedule();
    }
    get snapshot() { return this.latest; }
    get active() { return !this.closed && !this.suspended && (this.used < this.plan.limit || !!this.running); }
    get inFlight() { return !!this.running; }
    /** A background read must never renew a browser lease or revive a suspended session. */
    pulse() {
        this.checkTime();
        this.seenAt = Date.now();
    }
    checkTime() {
        if (this.closed || this.suspended === "expired")
            return;
        if (Date.now() >= this.endsAt)
            this.halt("expired");
        else if (!this.suspended && (Date.now() - this.seenAt >= PAIR_LEASE || !this.driver.connected())) {
            this.halt("paused", "disconnected");
        }
    }
    status() {
        this.checkTime();
        const cached = this.activeKey ? this.cache.get(this.activeKey) : undefined;
        const result = cached ? { ...cached, revision: this.latest.revision } : this.last;
        const phase = this.suspended ?? (this.running ? "reviewing" : this.blocked ? "blocked" : cached ? "ready" :
            this.used >= this.plan.limit ? "exhausted" : this.waiting ? "queued" : "waiting");
        return { reviewer: this.plan.reviewer, phase, limit: this.plan.limit, used: this.used, endsAt: this.endsAt,
            blocked: this.blocked, reviewing: this.running?.revision, queued: this.waiting?.revision, result };
    }
    schedule() {
        clearTimeout(this.timer);
        if (!this.active)
            return;
        this.timer = setTimeout(() => {
            void this.scan().catch(() => this.halt("failed")).finally(() => this.schedule());
        }, READ_EVERY);
        this.timer.unref?.();
    }
    /** Manual refresh, details and the timer can share a read. No call waits for a model. */
    async scan() {
        this.reading ??= this.update().finally(() => { this.reading = undefined; });
        await this.reading;
        return this.latest;
    }
    async update() {
        this.checkTime();
        if (this.closed)
            return;
        const scan = await this.driver.read();
        this.checkTime();
        if (this.closed)
            return;
        this.latest = scan;
        this.activeKey = undefined;
        const noEdits = scan.changes.length > 0 && scan.changes.every(c => c.kind !== "unavailable" && c.added === 0 && c.removed === 0);
        // A name alone (e.g. LF to CRLF) is not a useful external review.
        if (!scan.total || noEdits) {
            this.waiting = undefined;
            if (!this.suspended)
                this.blocked = undefined;
            return;
        }
        const packet = reviewPacket(scan, this.plan.lang, this.driver.redact, this.plan.goal);
        const key = createHash("sha256").update(packet).digest("hex");
        this.activeKey = key;
        if (this.suspended)
            return;
        this.blocked = blockedBy(scan, this.driver, packet, this.plan);
        if (this.blocked || this.running?.key === key || this.cache.has(key) || this.used >= this.plan.limit) {
            this.waiting = undefined;
            return;
        }
        const now = Date.now();
        const queued = this.waiting;
        this.waiting = { key, revision: scan.revision, first: queued?.first ?? now, changed: queued?.key === key ? queued.changed : now };
        if (this.running || now - this.lastLaunch < MIN_INTERVAL)
            return;
        if (now - this.waiting.changed < QUIET && now - this.waiting.first < MAX_WAIT)
            return;
        const allowed = await this.driver.canSend();
        this.checkTime();
        if (!this.active || !this.waiting || this.waiting.key !== key)
            return;
        if (allowed !== true) {
            this.halt("failed", allowed === "account" ? "account" : undefined);
            return;
        }
        const job = { key, revision: scan.revision, number: ++this.used, abort: new AbortController() };
        this.running = job;
        this.lastLaunch = Date.now();
        this.waiting = undefined;
        void this.run(job, packet);
    }
    async run(job, packet) {
        try {
            const text = await this.driver.review(packet, job.abort.signal);
            this.checkTime();
            if (this.closed || this.suspended || job.abort.signal.aborted || this.running !== job)
                return;
            if (!text.trim())
                throw new Error("empty review");
            this.last = { revision: job.revision, number: job.number, text: this.driver.redact(text).slice(0, 32_000) };
            this.cache.set(job.key, this.last);
        }
        catch {
            if (!this.closed && !job.abort.signal.aborted)
                this.halt("failed");
        }
        finally {
            if (this.running === job)
                this.running = undefined;
        }
    }
    halt(reason, block) {
        clearTimeout(this.timer);
        this.suspended = reason;
        this.blocked = block;
        this.waiting = undefined;
        this.running?.abort.abort();
    }
    pause() {
        if (!this.closed && this.suspended !== "expired")
            this.halt("paused");
    }
    resume() {
        this.pulse();
        if (this.closed || this.used >= this.plan.limit || !this.driver.connected() ||
            (this.suspended !== "paused" && this.suspended !== "failed"))
            return false;
        this.blocked = undefined;
        this.suspended = undefined;
        this.schedule();
        return true;
    }
    close() {
        this.closed = true;
        this.halt("paused");
        this.cache.clear();
        this.last = undefined;
    }
}
