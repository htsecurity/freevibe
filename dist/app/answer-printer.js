import { createMarkdownStream } from "../tui/markdown.js";
import { wrapText } from "../tui/wrap.js";
import { answerLines, answerWidth, thoughtSummaryLines } from "./views/turn.js";
/** A thought shorter than this gets no line of its own (it is still kept for Ctrl+T). */
export const MIN_THOUGHT_CHARS = 40;
const MAX_THOUGHTS = 20;
const MAX_THOUGHT_TEXT = 48_000;
export class AnswerPrinter {
    #options;
    #markdown;
    #text = "";
    /** The next committed answer row opens a message (gets the `●`). */
    #first = true;
    #thought;
    /** This step already printed answer text, or its thought line: later thoughts only merge. */
    #stepTextStarted = false;
    #stepThoughtShown = false;
    #stepThoughtStored = false;
    #thoughts = [];
    /** When the current request was sent: a thought's clock starts here, not at its first chunk. */
    #requestStart;
    constructor(options) {
        this.#options = options;
        this.#markdown = createMarkdownStream(options.view().theme, () => answerWidth(options.view()));
    }
    /** The session's last thoughts, oldest first (Ctrl+T, /pensamiento). */
    get thoughts() {
        return this.#thoughts;
    }
    /** Characters of the thought still pending in this step (the live "thinking…" status). */
    get thinkingChars() {
        return this.#thought?.chars ?? 0;
    }
    /** When the pending thought started (its request was sent), for the live status timer; undefined when none. */
    get thinkingSince() {
        return this.#thought?.start;
    }
    /** The text still held back (a partial line), for the live region and the secret hold-back. */
    get partial() {
        return this.#text;
    }
    /** A request was sent (the loop's `attempt` event). Providers that send the whole thought in one chunk still get its time. */
    attempt() {
        this.#requestStart = this.#options.now();
    }
    reasoning(chars, text) {
        const now = this.#options.now();
        const previous = this.#thought;
        const joined = `${previous?.text ?? ""}${text ?? ""}`.slice(-MAX_THOUGHT_TEXT);
        const start = previous?.start ?? this.#requestStart ?? now;
        this.#requestStart = undefined;
        this.#thought = { text: joined, chars: (previous?.chars ?? 0) + chars, start, end: now };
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
        this.#stepThoughtStored = false;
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
        const thought = this.#thought;
        this.#thought = undefined;
        if (thought === undefined || thought.chars <= 0)
            return;
        const ms = Math.max(0, thought.end - thought.start);
        this.#store({ text: thought.text, chars: thought.chars, ms });
        if (this.#stepTextStarted || this.#stepThoughtShown || thought.chars < MIN_THOUGHT_CHARS)
            return;
        this.#stepThoughtShown = true;
        this.#options.commit(thoughtSummaryLines(ms, thought.chars, this.#options.view()));
    }
    /** A second thought in the same step merges into the first, so one step is one thought. */
    #store(thought) {
        const last = this.#thoughts.at(-1);
        if (this.#stepThoughtStored && last !== undefined) {
            const merged = { text: `${last.text}${thought.text}`.slice(-MAX_THOUGHT_TEXT), chars: last.chars + thought.chars, ms: last.ms + thought.ms };
            this.#thoughts = [...this.#thoughts.slice(0, -1), merged];
            return;
        }
        this.#stepThoughtStored = true;
        this.#thoughts = [...this.#thoughts, thought].slice(-MAX_THOUGHTS);
    }
}
