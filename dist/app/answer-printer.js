import { createMarkdownStream } from "../tui/markdown.js";
import { wrapText } from "../tui/wrap.js";
import { ThoughtLog } from "../agent/service/thought-log.js";
import { answerLines, answerWidth, thoughtSummaryLines } from "./views/turn.js";
/** A thought shorter than this gets no line of its own (it is still kept for Ctrl+T). */
export const MIN_THOUGHT_CHARS = 40;
export class AnswerPrinter {
    #options;
    #markdown;
    #text = "";
    /** The next committed answer row opens a message (gets the `●`). */
    #first = true;
    /** This step already printed answer text, or its thought line: later thoughts only merge. */
    #stepTextStarted = false;
    #stepThoughtShown = false;
    /** The session's thoughts, by the rule both clients share (agent/service/thought-log.ts). */
    #log;
    constructor(options) {
        this.#options = options;
        this.#log = new ThoughtLog(options.now);
        this.#markdown = createMarkdownStream(options.view().theme, () => answerWidth(options.view()));
    }
    /** The session's last thoughts, oldest first (Ctrl+T, /pensamiento). */
    get thoughts() {
        return this.#log.thoughts;
    }
    /** Characters of the thought still pending in this step (the live "thinking…" status). */
    get thinkingChars() {
        return this.#log.pendingChars;
    }
    /** When the pending thought started (its request was sent), for the live status timer; undefined when none. */
    get thinkingSince() {
        return this.#log.pendingSince;
    }
    /** The text still held back (a partial line), for the live region and the secret hold-back. */
    get partial() {
        return this.#text;
    }
    /** A request was sent (the loop's `attempt` event). Providers that send the whole thought in one chunk still get its time. */
    attempt() {
        this.#log.attempt();
    }
    reasoning(chars, text) {
        this.#log.reasoning(chars, text);
    }
    /** Streamed answer text: every complete line is rendered and committed, after the step's thought. */
    text(chunk) {
        const lines = `${this.#text}${chunk}`.split("\n");
        this.#text = lines.pop() ?? "";
        this.#commitAnswer(lines.flatMap((line) => this.#markdown.push(this.#options.clean(line))));
    }
    /** Ends a model step (a tool call, a new answer, the turn's end): thought, leftover text, fence. */
    endStep() {
        this.#flushThought();
        const rest = this.#text ? this.#markdown.push(this.#options.clean(this.#text)) : [];
        this.#text = "";
        this.#commitAnswer([...rest, ...this.#markdown.end()]);
        this.#first = true;
        this.#stepTextStarted = false;
        this.#stepThoughtShown = false;
        this.#log.endStep();
    }
    /** The live preview: the open fence and the visible part of the partial line, laid out as committed. */
    pending(visible) {
        const ctx = this.#options.view();
        const rows = [...this.#markdown.pending(), ...(visible ? wrapText(visible, answerWidth(ctx)) : [])];
        return answerLines(rows, this.#first, ctx);
    }
    #commitAnswer(rows) {
        const lines = answerLines(rows, this.#first, this.#options.view());
        if (lines.length === 0)
            return;
        this.#flushThought();
        this.#stepTextStarted = true;
        this.#first = false;
        this.#options.commit(lines);
    }
    /** Stores the pending thought; prints its one line only before any of the step's output. */
    #flushThought() {
        const thought = this.#log.flush();
        if (thought === undefined)
            return;
        if (this.#stepTextStarted || this.#stepThoughtShown || thought.chars < MIN_THOUGHT_CHARS)
            return;
        this.#stepThoughtShown = true;
        this.#options.commit(thoughtSummaryLines(thought.ms, thought.chars, this.#options.view()));
    }
}
