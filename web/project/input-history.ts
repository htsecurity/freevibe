/**
 * The composer's input history (web spec P10): ↑ in an empty box, or Ctrl+P anywhere in it, recalls the
 * project's earlier inputs from `GET /history` (redacted on the server, the TUI's own file); ↓ or Ctrl+N
 * walks back towards the newest, and past it the draft that was in the box comes back. Typing leaves the
 * history. While a card waits for an answer its keys come first (§5.4): the history does not take them. The
 * list is fetched when browsing starts, so a message sent from another tab or the terminal is there too.
 */
import { planeGet } from "../api.js";
import { stringsOf } from "./wire-tools.js";

export interface InputHistory {
  reset():void;
  /** The composer's keydown: true when it recalled an entry. */
  onKey(event: KeyboardEvent): boolean;
}

export interface InputHistoryDeps {
  readonly pid: () => string | undefined;
  readonly box: HTMLTextAreaElement;
  /** A list (the `@` files, the slash palette) owns the arrows while it is open. */
  readonly listOpen: () => boolean;
  /** A permission card waits: its keys come first (§5.4). */
  readonly cardPending: () => boolean;
  readonly changed: () => void;
}

export function initInputHistory(deps: InputHistoryDeps): InputHistory {
  const { box } = deps;
  let revision=0;
  let entries: readonly string[] = [];
  /** Position from the newest: undefined when not browsing. */
  let position: number | undefined;
  let loadedFor: string | undefined;
  /** What the box held when browsing started; it comes back past the newest entry. */
  let draft = "";

  function show(index: number | undefined): void {
    position = index;
    box.value = index === undefined ? draft : entries[entries.length - 1 - index] ?? "";
    box.setSelectionRange(box.value.length, box.value.length);
    deps.changed();
  }

  async function older(): Promise<void> {
    const pid = deps.pid();
    if (pid === undefined) return;
    if (position === undefined || loadedFor !== pid) {
      const version=++revision;
      const result = await planeGet(`/app/api/projects/${pid}/history`, stringsOf);
      if (!result.ok || pid!==deps.pid() || version!==revision) return;
      entries = result.data;
      loadedFor = pid;
    }
    const next = position === undefined ? 0 : position + 1;
    if (next >= entries.length) return;
    if (position === undefined) draft = box.value;
    show(next);
  }

  function newer(): void {
    if (position === undefined) return;
    show(position === 0 ? undefined : position - 1);
  }

  box.addEventListener("input", () => {
    revision++;
    position = undefined;
  });

  return {
    reset(){revision++;position=undefined;draft="";entries=[];loadedFor=undefined;},
    onKey(event) {
      if (deps.listOpen() || deps.cardPending() || event.isComposing || event.altKey || event.metaKey) return false;
      const ctrl = event.ctrlKey && !event.shiftKey;
      const up = (event.key === "ArrowUp" && !event.ctrlKey && (box.value === "" || position !== undefined)) || (ctrl && event.key.toLowerCase() === "p");
      const down = (event.key === "ArrowDown" && !event.ctrlKey && position !== undefined) || (ctrl && event.key.toLowerCase() === "n" && position !== undefined);
      if (!up && !down) return false;
      event.preventDefault();
      if (up) void older();
      else newer();
      return true;
    },
  };
}
