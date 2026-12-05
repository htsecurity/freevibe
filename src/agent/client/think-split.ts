/**
 * Splits a leaked `<think>…</think>` block out of streamed answer text (§2.7 step 6, §12.1).
 *
 * Some models put their reasoning in `content` inside think tags. That text drives the "pensando…"
 * indicator only: it is never shown or stored. Tags may be cut across chunks, so a suffix that could
 * still become a tag is held back until the next chunk (or the end) decides it.
 *
 * An opening tag counts only while the visible text so far is whitespace: a `<think>` written after
 * real text is the model talking about the tag (prose or code), and stays visible.
 */

const OPEN = "<think>";
const CLOSE = "</think>";

export interface ThinkState {
  readonly inThink: boolean;
  /** A suffix that may be the start of a tag, not yet emitted. */
  readonly held: string;
  /** Visible text other than whitespace has been emitted. */
  readonly textSeen: boolean;
}

export interface ThinkOutput {
  readonly state: ThinkState;
  readonly text: string;
  readonly reasoning: string;
}

export const THINK_START: ThinkState = { inThink: false, held: "", textSeen: false };

/** Length of the longest suffix of `text` that is a proper prefix of `tag`. */
function partialTagLength(text: string, tag: string): number {
  for (let length = Math.min(text.length, tag.length - 1); length > 0; length -= 1) {
    if (tag.startsWith(text.slice(text.length - length))) return length;
  }
  return 0;
}

/** The tag that would change state now, if any is recognised in this state. */
function watchedTag(state: ThinkState): string | undefined {
  if (state.inThink) return CLOSE;
  return state.textSeen ? undefined : OPEN;
}

/** A closing tag always counts; an opening one only when nothing but whitespace precedes it. */
function opensHere(tag: string, before: string): boolean {
  return tag === CLOSE || before.trim() === "";
}

function emitted(state: ThinkState, text: string, reasoning: string, piece: string): { state: ThinkState; text: string; reasoning: string } {
  if (state.inThink) return { state, text, reasoning: reasoning + piece };
  return { state: { ...state, textSeen: state.textSeen || piece.trim() !== "" }, text: text + piece, reasoning };
}

/** Feeds one chunk of content. */
export function splitThink(state: ThinkState, chunk: string): ThinkOutput {
  let current: ThinkState = { ...state, held: "" };
  let rest = state.held + chunk;
  let text = "";
  let reasoning = "";
  for (;;) {
    const tag = watchedTag(current);
    const at = tag === undefined ? -1 : rest.indexOf(tag);
    if (tag !== undefined && at !== -1 && opensHere(tag, rest.slice(0, at))) {
      ({ state: current, text, reasoning } = emitted(current, text, reasoning, rest.slice(0, at)));
      current = { ...current, inThink: !current.inThink };
      rest = rest.slice(at + tag.length);
      continue;
    }
    const partial = tag === undefined ? 0 : partialTagLength(rest, tag);
    const keep = tag !== undefined && opensHere(tag, rest.slice(0, rest.length - partial)) ? partial : 0;
    ({ state: current, text, reasoning } = emitted(current, text, reasoning, rest.slice(0, rest.length - keep)));
    return { state: { ...current, held: rest.slice(rest.length - keep) }, text, reasoning };
  }
}

/** Ends the content: a held partial tag is released where it stands; an unclosed block stays reasoning. */
export function endThink(state: ThinkState): ThinkOutput {
  const released = emitted({ ...state, held: "" }, "", "", state.held);
  return { state: released.state, text: released.text, reasoning: released.reasoning };
}
