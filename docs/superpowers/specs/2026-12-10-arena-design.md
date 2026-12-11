# Arena: the same task, several models, side by side

Status: approved to build by the owner on 2026-12-10 ("Empieza directamente"; "Que salga el coste de cada modelo de manera muy visual y todo mientras lo hace"; "haz la mejor función posible"). Design calls below are the builder's (Claude's) unless quoted.

## Why

The owner wants an Arena in freevibe: give one task, let several AI models solve it at the same time, and compare what each one built, how long it took, how many requests and tokens it used and, above all, **what it cost, shown very visually and live while they work**. It will be the centrepiece of a promo video, so the live race and the side-by-side results must look great in the terminal and in the web app, with real data (no mock output).

## Goals

1. `freevibe arena "task" --models a,b,c` in the terminal: a live board with one lane per model, refreshed several times a second, then a results podium.
2. An Arena page in the web app (`#/arena`): pick models with their prices, start, watch animated lanes, then compare results with live previews of what each model built.
3. Each model works in its own copy of the project, pinned to exactly that model (no fallback to another model), unattended, with hard caps on cost, requests and time.
4. Live, per model: cost in $ (counter plus a bar scaled against the most expensive lane), tokens in/out, requests, elapsed time, current activity (thinking, writing `file`, running `command`, done, failed), and the share of the total spend.
5. Results per model: finished or why it stopped, total cost, time, requests, tokens, files changed with line counts, a diff, an optional check command result (benchmark), and an "open" action (folder, and a browser preview when the result has an `index.html`).
6. The owner can pick a winner. Votes and results are saved so `freevibe arena history` (and the web history list) show a personal leaderboard per model: wins, runs, finish rate, median cost and time.
7. English and Spanish for every string (Localized), like the rest of freevibe.

## Non-goals

- No LLM judge in this version (it costs money and needs its own design); votes plus the check command are the benchmark.
- No slash command inside the chat app in this version (the parity gate makes that a separate change); the shell command and the web page are the entry points.
- No sandbox VM per contestant: copies run on the host with edits allowed and commands limited to the check command and an explicit allow-list.
- No new runtime dependencies.

## Anti-goals (a failure even if it "works")

- A contestant silently answered by a different model than the one on its lane. Pinning is mandatory and every lane shows the model that actually served each request (`request-done.origin`); a mismatch is shown, not hidden.
- Spending more than the cap. The arena-wide cap must stop every lane once reached, and the board must show the cap.
- Model-written HTML served on the web app's own origin. Previews come from a separate loopback port, inside sandboxed iframes without `allow-same-origin`.
- Touching the user's real project folder. Contestants only ever write inside their copy.
- Fake numbers. Every figure on the board comes from real `request-done` events and the run summary.

## Constraints found in the code (recon 2026-12-10)

- `runHeadless` (src/agent/headless.ts:245) can run several times in one process (the web hub already runs 3 live projects). It accepts `model`, `maxRequests`, `deadlineMs`, `budgetUsd`, `allowEdits`, `allowCommands`, `allowTests`, `signal` and `emit(AgentEvent)`, and returns `{code, summary: TurnSummary}`. `summary` has requests, byProvider, filesChanged, commandsRun, ms and stoppedBy. Cost and tokens come from `request-done` events; `SessionStatsTracker` (src/agent/stats.ts) with `costOfCall` (src/agent/session-setup.ts) turns events into a snapshot.
- Pinning: calling `runHeadless` **without** `fallback` and without `team` sends the bare model. `runApp` always passes `fallback`, so the arena must call `runHeadless` directly, not spawn `freevibe -p`.
- Copies cannot live under `FREEVIBE_HOME` or the work root (trust.ts, fs/deny.ts, host-executor.ts refuse them). Arena metadata goes in `~/.freevibe/arena/<runId>/`; the working copies go in a visible folder `~/freevibe-arena/<runId>/<lane>/` (override with `FREEVIBE_ARENA_DIR`). The copy logic follows `copy-in.ts` (respect .gitignore, skip .git, node_modules, the deny list, build output); extract a reusable helper rather than calling the sandbox-bound `copyProject`.
- Live models: `discoverAllReadyModels` (src/providers/live-catalog.ts:313) gives refs `provider/modelId` with `isFree`, `supportsTools`, `eligible` and prices.
- Web: routes are `RouteSpec`s (src/web/routes/*, plane.ts), bodies validated with strict zod (schemas.ts), wire types in protocol.ts, streaming with `createSseRegistry` (sse.ts). The client is plain TypeScript in `web/` with hash routes; `#/comparar` (web/views/compare-panes.ts) is chat-only and stays as it is. `static.ts` sets `default-src 'none'`; the arena page needs `frame-src` for the preview origin only.
- CLI: `COMMANDS` in src/cli.ts, help in src/cli-help.ts, and `models` must be added to `VALUE_FLAGS`.

## Approaches considered

1. **In-process engine on `runHeadless` (chosen).** One embedded gateway, N concurrent `runHeadless` calls, each with its own host executor rooted at its copy. Real pinning, live events for free, shared by the terminal and the web. Trade-off: shares one process and the provider rate-limit benches; a crash in one lane must not kill the others (each lane is try/caught and has its own AbortController).
2. **Child processes running `freevibe -p --json`.** Simple isolation, but no model pinning (`runApp` adds fallback), every copy gets written into the trusted folders, and the cost is not returned. Rejected.
3. **Extend the chat-only `#/comparar` page.** Cheap, but no files, no tools and no results to open, which is the point. Rejected; Arena is its own page and the old page stays.

## Design

### Engine (`src/arena/`)

- `arena/types.ts`: `ArenaSpec {task, models[], projectRoot?, caps {maxCostUsd, maxCostPerLaneUsd, maxRequests, minutes}, check?: string, allowCommands?: string[]}`; `LaneState {lane, model, status, costUsd, promptTokens, completionTokens, requests, elapsedMs, activity, servedBy[], error?}`; `ArenaEvent` (lane-update, lane-done, arena-done) and `ArenaResult`.
- `arena/run.ts`: `startArena(spec, deps): ArenaHandle` with `events` (subscribe), `stop()`, `done: Promise<ArenaResult>`. Steps: validate models against live models (eligible and supportsTools), create the run folder and the copies, start one embedded gateway, start every lane at once with its own `SessionStatsTracker`, executor, AbortController and `budgetUsd = maxCostPerLaneUsd`. Lane updates are throttled (about 10 per second per lane) and always flushed on `request-done` and on `turn-end`. A watcher sums the lanes' cost and aborts every lane when the arena cap is reached (status `budget`).
- Activity comes from events: `step-start` or `attempt` → thinking; `tool-start` write/edit → writing `<path>`; run/exec → running `<command>`; `turn-end` → done or the stop reason.
- After a lane ends: compute changed files against the copy's starting inventory (path → sha256), keep `summary.filesChanged` line counts, run the check command if given (inside the copy, with a timeout, output tail kept) and record pass or fail, and detect `index.html` (root, `dist/`, `public/` or `build/`) as the preview entry.
- Persist `~/.freevibe/arena/<runId>/run.json` (spec, lanes, results, vote) and `lane-<n>.jsonl` (the raw events), so the history and the web can reload a finished run.
- `arena/store.ts`: list runs, load a run, save a vote, compute the leaderboard per model (runs, wins, finish rate, median cost, median time).
- `arena/preview.ts`: a read-only static server on a separate loopback port serving `~/freevibe-arena/<runId>/<lane>/`, path-traversal-safe, with no access to anything else; started on demand by `freevibe arena open` and by the web arena page.
- Model defaults when `--models` is missing: up to 3 eligible tool-capable live models from different providers, free first, strongest coding score first.
- Paid models: before starting, show the worst-case cost (the caps) and ask for confirmation in a TTY, or require `--yes` when not interactive. Defaults: `maxCostUsd` 1.00, per lane cap = total / lanes, `maxRequests` 40, `minutes` 10.
- Unattended permissions: edits allowed inside the copy; commands refused except the check command and `--allow` entries (exact match), as `-p` does today.

### Terminal (`freevibe arena`)

- `freevibe arena "task" [--models a,b,c] [--max-cost 1] [--max-requests 40] [--minutes 10] [--check "npm test"] [--allow "npm install"] [--yes] [--json]`; `freevibe arena history`; `freevibe arena open <runId> [lane]`; `freevibe arena vote <runId> <lane>`.
- Live board (TTY): a header with the task, elapsed time and total cost against the cap (a bar). Then one lane per model: a coloured marker, the model name, a status glyph, a **big $ counter**, a cost bar scaled against the most expensive lane, tokens in/out, requests, time, and the current activity (truncated). The cheapest lane is marked as it goes. Redraw at about 8 fps in place with the existing TUI helpers, with no flicker; `--plain` and non-TTY output print one line per event instead. Respect `FREEVIBE_ASCII`.
- When everything is done: a podium (finished first, then by check result, then cheapest, then fastest), a table with every figure, each copy's path and the commands to open or vote.
- `--json` prints arena events as JSON lines (for recording and scripts).

### Web (`#/arena`)

- A form with the task, a model multi-select from live models showing the price per million tokens and a free badge (2 to 6 models), the caps and an optional check command. Start, then stop.
- Live lanes as cards in a grid: model name and provider, an animated $ counter (tweened), a cost bar relative to the most expensive lane plus a stacked "share of total" bar at the top, tokens, requests, a timer and an activity line with a pulsing status dot. Streamed over SSE.
- Results: a podium strip, then per lane a sandboxed preview iframe (`sandbox="allow-scripts"`, src on the preview port) when an `index.html` exists, the changed files with +/− counts, a diff viewer, the check result, and "Pick as winner". A history tab with past runs and the leaderboard.
- Server: routes under `/app/api/arena/*` (start, stop, get run, list runs, vote, start the preview), strict zod bodies, wire types in protocol.ts, and an SSE stream per run. The CSP for the arena page adds `frame-src http://127.0.0.1:<previewPort>`.

### Tests

- Engine: an offline end-to-end arena with `startMockUpstream` and two fake models (one writes a file and finishes, one is slower and more expensive): pinning (no fallback), live cost events, the arena cap stopping both lanes, the result inventory, the check command, persistence and the vote/leaderboard, and that the source project is untouched.
- CLI: argument parsing, the confirmation for paid models, the plain or non-TTY output and the board rendering (a snapshot of a frame at a fixed width).
- Web: route table, zod schemas, the SSE stream, the preview server refusing path traversal, and a Playwright e2e of the page against a mock arena.
- Run the whole `pnpm check`.

## Left to the builder

The exact lane layout per terminal width, colours from the existing theme tokens, the throttling numbers, the file names inside `src/arena/`, and how much of `copy-in.ts` to extract into a shared helper (without changing sandbox behaviour).
