import { ThoughtLog } from "./thought-log.js";
export function createSessionRecord(now) {
    let nextIndex = 0;
    let changed = [];
    let diffs = new Map();
    let output;
    /** Tool calls that started (a call a guard rejected never reaches tool-start, so it shows no diff). */
    let started = new Set();
    const thoughts = new ThoughtLog(now);
    const noteChanged = (file) => {
        const existing = changed.find((item) => item.path === file.path);
        if (existing !== undefined) {
            changed = changed.map((item) => (item.path === file.path ? { ...item, added: file.added, removed: file.removed } : item));
            return;
        }
        changed = [...changed, { index: nextIndex, path: file.path, added: file.added, removed: file.removed }];
        nextIndex += 1;
    };
    const observe = (event) => {
        switch (event.type) {
            case "attempt":
                thoughts.attempt();
                return;
            case "reasoning":
                thoughts.reasoning(event.chars, event.text);
                return;
            case "answer":
            case "error":
                thoughts.endStep();
                return;
            case "tool-start":
                thoughts.endStep();
                started = new Set([...started, event.call.id]);
                return;
            case "tool-end": {
                if (!started.has(event.callId))
                    return;
                started = new Set([...started].filter((id) => id !== event.callId));
                if (event.result.diff !== undefined)
                    diffs = new Map([...diffs, [event.result.diff.path, event.result.diff]]);
                if (event.name === "run_command" && !event.declined)
                    output = event.result.fullOutput ?? event.result.content;
                return;
            }
            case "turn-end":
                thoughts.endStep();
                for (const file of event.summary.filesChanged)
                    noteChanged(file);
                return;
            default:
                return;
        }
    };
    return {
        observe,
        nativeChanges(values) {
            const next = new Map(diffs);
            for (const value of values) {
                noteChanged(value);
                next.set(value.path, value);
            }
            diffs = next;
        },
        noteOutput: (text) => { output = text; },
        changes: () => changed,
        diffAt(index) {
            const file = changed.find((item) => item.index === index);
            return file === undefined ? undefined : diffs.get(file.path);
        },
        diffOf: (path) => (changed.some((item) => item.path === path) ? diffs.get(path) : undefined),
        output: () => output,
        thoughts: () => thoughts.thoughts,
        forget(paths) {
            const gone = new Set(paths);
            changed = changed.filter((item) => !gone.has(item.path));
            diffs = new Map([...diffs].filter(([path]) => !gone.has(path)));
        },
        newSession() {
            changed = [];
            diffs = new Map();
            started = new Set();
        },
    };
}
