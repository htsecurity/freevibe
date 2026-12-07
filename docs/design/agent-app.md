# freevibe app: design spec

This is the design for the built-in coding agent (`freevibe` with no arguments). Slices cite its sections as §N.
The amendments below come first and **override** the design text wherever they conflict.

## Amendments (2026-12-04, lead)

- **A1. Version.** Nothing has been released yet, so the launch version is **0.1.0**. Never write "0.2" anywhere: `package.json` and `src/version.ts` keep 0.1.0, and the welcome line shows `VERSION`.
- **A2. No 0.1 compatibility work.** No old daemons or `usage.json` files exist in the wild:
  - S6 drops the legacy `usage.json` merge and the "old daemon undercount" handling.
  - `UsageStore` keeps its constructor and method signatures but only ever reads and writes the event log in `join(dirname(path), "usage")`.
- **A3. No live network or model calls by builders or reviewers.** Tests use mocks and the committed fixtures. Kilo's 200/hour limit is per IP and shared by every agent on this machine, and local Ollama runs are slow and shared. Only the lead runs §12.4.
- **A4. No real cloud API keys exist on this machine.** Do not look for any in other projects, env files or shells.
- **A5. Branches and CI.**
  - Work happens on the local branch `feat/app`. Each slice works on its own branch in its own worktree, and the lead merges it.
  - Nothing is pushed, so S0 does not change the CI `dist/` condition.
  - Only S16 rebuilds `dist/`. No other slice commits `dist/`.
  - S16 adds the non-TTY smoke and the PTY smoke to `.github/workflows/ci.yml`.
- **A6. Owner questions (§14), decided with the design defaults:**
  1. `/configurar` offers to start the background gateway and asks first.
  2. A one-key privacy acknowledgment is enough.
  3. Sessions are kept 30 days and undo 7 days.
  4. Dev servers wait for v1.1; the model gives the user the command.
  5. Windows without Git falls back to PowerShell.
  6. The default mode is "Preguntar" everywhere.
- **A7. Node 22.0 compatibility.** Use only APIs available in Node 22.0: no `RegExp.escape`, no `Float16Array`, no `fs.glob`/`fsPromises.glob`, and no reliance on `require(esm)`. The dev machine runs Node 25, so this has to be checked by reading the code.
- **A8. The seam was proven before building**, at `a38a199`, with a throwaway skeleton:
  - `startGateway({port:0, fetchImpl, routes})`, a `fetchImpl` interceptor with the Ollama native `/api/chat` adapter producing synthetic SSE, an SSE usage tap, and a streaming loop over loopback.
  - The slugify task passed on local `qwen3.5:latest` at 16k (5 requests, 0 malformed) and on keyless Kilo (4 requests, 0 malformed).
  - Served model and tokens were captured on both. §2 holds with no gateway edits.
- **A9. Fixtures.** The lead commits real captures in `tests/fixtures/`:
  - `kilo-stream.sse` + `kilo-stream.headers`: keyless Kilo, `stream:true` with tools; header `x-kilo-resolved-model`.
  - `ollama-native-stream.ndjson`: native `/api/chat`, `stream:true`, two tools, `think:false`, `num_ctx` 16384.
- **A10. Code rules.**
  - TypeScript strict with no `any`, ESM `.js` import suffixes, and zod at boundaries.
  - Immutable updates. Functions under about 50 lines, files under 400 lines where practical (hard ceiling 800).
  - No `console.log` in `src/` except the CLI's existing output helpers.
  - User-facing copy is `{en, es}` with es-ES first. Code, identifiers and comments are in English.
- **A11. P0 is done by the lead.** The in-flight configure, catalog and Responses work is committed on `main` before `feat/app` branches.

- **A12. Message and language (owner, 2026-12-04).**
  - Everything must be understandable worldwide. The app keeps automatic en/es detection, falling back to English when the locale is neither.
  - The tagline everywhere (welcome header, `--help`, README, site) is "Every free AI for coding, in one program" / "Todas las IA gratis para programar, en un solo programa". `/freevibe-launch/copy.md` is the source for all public copy.
  - The welcome header (§7.2) reads `freevibe 0.1.0 — every free AI, one program` / `freevibe 0.1.0 — todas las IA gratis, un programa`.

- **A13. Sandbox and unattended runs (§15).**
  - The executor seam lands in S0 before S3 and S4: wave 0 contract, wave 2–5 duties.
    - **Overridden by A14 (owner, 2026-12-04): the sandbox ships in 0.1.0 and gates the launch.** The sandbox code is slices S17–S26 on `feat/app` (no separate branch): S17 is run by the lead during waves 1–4; S18–S25 in waves 7–10; S26 merges into S16 in the final wave.
  - The edits below apply now. "(when §15 ships)" now means "merged with S25 and the final docs slice", all before the 0.1.0 launch.

#### A13.1 §5.1 "No yolo mode" (replace the sentence under the modes table)

> No yolo mode. Plan mode blocks commands too, because weak models edit files through the shell.
> **One exception, and only one (§15.4):** in a sandbox session whose executor holds an active lease of grade `auto`, commands run without a prompt **inside the copy**. No mode, setting, flag, file or key reaches that path. It is decided in `policy.ts` from `context.executor` alone, and it never applies to the host executor.

The modes table gains one footnote row:

| Action | Preguntar | Editar sin preguntar | Solo plan |
|---|---|---|---|
| In a sandbox session (§15.4) | edits in the copy: auto; commands: ask (grade `attended`) or auto (grade `auto`) | same | refused |

#### A13.2 §5.3 once-per-session line (replace the quoted block)

Normal sessions keep the existing sentence until §15 ships. After that, they append the pointer:

> «Un comando aprobado se ejecuta con tus permisos y puede leer o cambiar cualquier cosa a la que tú tengas acceso. freevibe no aísla los comandos en este modo. Con /aislar se ejecutan en una copia.» (en: "An approved command runs with your permissions and can read or change anything you can. freevibe does not sandbox commands in this mode. With /sandbox they run on a copy.")

Until §15 ships, the sentence ends at «…no aísla los comandos.» exactly as today. Sandbox sessions show the per-tier sentence from §15.12.3 instead. Each one is a complete sentence, render-tested (Inv 7).

#### A13.3 §5.4 Execution

- Add at the top: "`run.ts` is reached only through `src/agent/exec/host-executor.ts` (S4). `run-command.ts` and the `!cmd` handler call `context.executor.run()`. No other file imports `run.ts` (arch test, §15.15). `HostExecutor.run()` refuses, before spawning, any cwd whose realpath is inside `freevibeWorkRoot()` or `freevibePaths().sandboxes`: a copy written by an AI never meets a host shell."
- **Reads** (applies to S3): every file-content read by a tool opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`. It requires `fstat().isFile()` and compares dev/ino with the preceding `lstat`. On win32 it uses `lstat` before and after instead. This applies on the host too: a FIFO in a project no longer hangs `read_file`.

#### A13.4 §6.1 System prompt

- The rule line "Commands run on the user's real computer and may need approval…" is taken from `executor.promptNote` when present (§15.13).
- The size test counts the longest note: 350 characters are reserved (`SANDBOX_PROMPT_RESERVE`) inside the 4,500.

#### A13.5 §6.2 AGENTS.md

Add: "Discovery always starts from the **real** project (`session.projectRoot`), never from the sandbox copy, at session start and on resume. The secret set (§4.6) is built from the real project's `.env*` files too."

Add, for every session, sandbox or not: "**No git process finds the git root.** The git root (§4.4, §6.2, the §10 subfolder hint) and the §6.1 `git repo yes/no` line come from walking up from the folder with `lstat`, stopping at the first entry named `.git`. A git process run in a folder with a planted `config` executes `core.fsmonitor` (§15.9.2, [ran here]); `lstat` executes nothing."

#### A13.6 §6.4 Guards

Add a row:

| Situation | Behaviour | Extra requests |
|---|---|---|
| Unattended run (§15.10) | The step cap equals the run's request cap. `beforeRequest` decides before every send. Repeats and stuck detection end the run instead of asking | 0 |

Add below the table: "**One send function.** Every upstream request goes through one function in `loop.ts`, which calls `host.beforeRequest` (when present) exactly once before it sends: the first send of a step, a resend after the §6.7 countdown, every retry in this table (empty answer, broken stream, stall, context overflow), the markup-leak retry on another model, and the auto summary. No other code path calls the transport."

#### A13.7 §9 Slash commands and CLI (when §15 ships)

- **Commands.** Add four rows: `/aislar` (`/sandbox`), `/encargar` (`/delegate`), `/trabajos` (`/jobs`) and `/aplicar` (`/apply`), with the behaviour in §15.11.
- **`/deshacer`.** Add: "An `/aplicar` is one undo entry."
- **`-p` exit codes.** Replace the sentence with: "Exit codes: 0 ok, 1 unexpected error, 2 precondition (flags, folder, trust), 3 actions refused, 4 quota exhausted. With `--sandbox` (§15.11) also: 5 sandbox unavailable (nothing ran), 6 a run limit stopped it, 7 sandbox lost mid-run, 130 stopped by the user."
  - Codes 1 and 2 already match `src/cli.ts`, which returns 2 on usage errors and 1 on an uncaught error.
- **New CLI.** `freevibe -p "<task>" --sandbox [--detach] [--max-requests N] [--max-time 2h | --until HH:MM]` and `freevibe jobs list | status [id] | stop <id> | log <id> [--follow]`. `jobs run <id>` is internal and hidden.

#### A13.8 §10 First run and folder guard

Add after item 4: "**Sandbox and unattended work refuse** (no warning, no "seguir aquí" option):
- `$HOME`;
- a filesystem root or system folder;
- anything inside `freevibeHome()` or `freevibeWorkRoot()`;
- any folder that contains either of them.

The reason is that the copy would include the home folder. Normal mode keeps today's warning."

Extend the existing refusal "anything inside `~/.freevibe`" to read: "anything inside `~/.freevibe` **or inside `freevibeWorkRoot()`** (`~/.freevibe-work`): refused for agent work in every mode (chat only)." A copy written by an AI is never opened as a normal project.

The §10.7 table gains a row "(when §15 ships) Isolated copy and unattended work: `/aislar`, `/encargar`, `/trabajos`, `/aplicar`".

#### A13.9 §11 Security review

- **T1, T3 and T15 Residual.** Append: "In a sandbox session: §15.16".
- **T3 Mitigation.** Replace "no OS sandbox. Stated plainly" with "no OS sandbox in normal mode; optional isolated copy (§15). Stated plainly".
- **New rows.** Add T18–T35 from §15.16.

#### A13.10 §12 Testing

- §12.1 gains the §15.15 invariant tests.
- §12.4 gains: "`tests/e2e/sandbox-live.test.ts` runs only with `FREEVIBE_SANDBOX_E2E=1`, a local engine and the pinned image present (`docker image inspect` succeeds); otherwise it skips. Never in CI."

#### A13.11 §13 Implementation plan

Pre-launch duties for existing slices. **No new owner touches their files.**

| Slice | Adds (owns) | Duty in files it already owns | Done when (added) |
|---|---|---|---|
| S0 | `src/agent/sandbox/types.ts`, `tests/sandbox-contract.test.ts`, `tests/sandbox-arch.test.ts`, `tests/helpers/fake-sandbox-executor.ts` (the only test file allowed to mint a `SandboxExecutor`) | `src/agent/types.ts` and `src/lib/paths.ts` per Part C; `tests/paths-app.test.ts` asserts `sandboxes` is inside home and `freevibeWorkRoot()` is the sibling `<home>-work` | the contract test's `@ts-expect-error` cases fire under `pnpm typecheck`; the arch test is green |
| S3 | – | hardened reads (A13.3) in `read-file`, `edit-file`, `grep`, `grep-worker`, `list-files`; `tests/agent-tools-read-hardening.test.ts` (FIFO, symlink swap, dev/ino change, and a planted **directory** symlink in the root: `grep` and `list_files` neither descend into it nor report its target) | a FIFO in the root makes `read_file` return an error in under 100 ms |
| S4 | `src/agent/exec/host-executor.ts`, `tests/agent-exec-host-executor.test.ts`, `tests/agent-permissions-sandbox.test.ts` | `run-command.ts` calls `context.executor.run()`; `policy.ts` implements §15.4 with the S0 fake `SandboxExecutor`; `HostExecutor.run()` refuses a cwd inside `freevibeWorkRoot()` or `freevibePaths().sandboxes` (A13.3) | §15.4 table green; host parity: the existing exec tests pass through `HostExecutor`; a cwd under the work root is refused with 0 spawns |
| S9 | – | `prompt.ts` uses `executor.promptNote`; `agent-prompt.test.ts` checks 4,500 with the 350-character reserve; `instructions.ts` takes the project root explicitly; the git root and `git repo yes/no` come from an `lstat` walk for `.git`, never a git process (A13.5) | prompt size green with the reserve; `agent-instructions.test.ts`: a folder with a planted `HEAD` + `config` (fsmonitor) is not reported as a repo and a spawn spy records 0 calls |
| S11 | `tests/agent-loop-gate.test.ts` | `loop.ts` builds one `ToolContext` per session from the session executor and never swaps it; **one send function** calls `beforeRequest` once before every upstream send, retries and summaries included (A13.6); honours allow / wait / stop; takes `stepCap`; loads AGENTS.md and the secret set from `projectRoot`; **in a sandbox session, runs a file tool (`read_file`, `list_files`, `grep`, `write_file`, `edit_file`) only while `executor.quiescent()` is true**, otherwise it returns the refusal `The sandbox is not idle; nothing was read or written.` | gate test: stop ends the turn with `stoppedBy` = reason and 0 extra sends; wait emits `waiting` and is abortable; a file tool with a fake non-quiescent executor is refused and touches no file; each §6.4 retry path, the countdown resend, the markup-leak retry and the summary call `beforeRequest` exactly once; a mock that answers 429 with `retry-after: 1` forever stops at `maxAttempts + 4` attempts |
| S12 | – | `headless.ts` takes a `HostExecutor` (typed) and builds a `HostToolContext`; it has no sandbox path | typecheck |
| S14 | – | `turn.ts` and `footer.ts` render the 3 new `Notice` variants and the 4 new `stoppedBy` values (Part C.1); `AgentEvent` `sandbox` is a no-op until S25 | typecheck (exhaustive switches) |
| S15 | – | `!cmd` goes through the session executor (`controller.ts`), never `run.ts`; the §10 folder guard refuses agent work inside `freevibeWorkRoot()` in every mode (A13.8) | arch test green; `tests/first-run.test.ts` gains the work-root refusal |

- Add the S17–S26 table, the waves 7–11 and the post-launch amend list from Part D.
- **Ownership check.** Add: "`src/agent/sandbox/` is split between S0 (`types.ts`), S17 (`gate.ts`) and S18–S22 by file name. `src/agent/unattended/` is split between S23 and S24. `src/app/sandbox/` is split between S22 (`review-view.ts`) and S25. `tests/helpers/` gains `fake-sandbox-executor.ts` (S0) and `fake-docker.ts` (S19)."

#### A13.12 §14 Risks and open questions

- **Risk 13.** Unattended work depends on S17. If S17 fails, no platform gets unattended runs and the isolated copy stays attended-only.
- **Risk 14.** Colima behaviour changes, or `colima stop` deletes a docker context (seen for the default profile, spike B). The probe fails closed, and the version is recorded.
- **Risk 15.** No dependencies in the copy, so many projects can't run their tests there (§15.8). The dependency step (S28) is later work.
- **Risk 16.** The review blocks and flags many file types (§15.9.2). Some legitimate AI work (a `.pnpmfile.cjs`, a binary asset, a nested git fixture) can't be applied from the review and must be recreated by hand from the read-only view. Over-blocking is the chosen failure direction.
- **Risk 17.** Intel Macs get no isolated copy in v1: the image pin and the rootfs hash exist for arm64 only (§15.6), and no Intel Mac is available to measure.
- **Open question 6 (decided by the lead).** Unreviewed copies are kept 30 days, the same as sessions (A6), with the welcome-header notice (§15.5 retention); `/trabajos` → `x` discards one sooner. Keeping them until the user discards would let forgotten copies fill the disk.
- **Open question 7.** May freevibe run `brew install colima docker` itself, after an explicit yes (proposed, §15.12.6)? The alternative is to show the guide only.
- **Open question 8.** May an unattended run ever use a provider that can charge money (`billing` `possible` or `unknown`, §15.10.2), after the user ticks «puede cobrar si tu cuenta tiene facturación»? Proposed: yes, opt-in per run, default off. The alternative is never.

- **A14. Owner decisions after the sandbox design (2026-12-04). These override A13 and `sandbox-design.md` wherever they conflict.**
  1. **The sandbox ships in 0.1.0 and gates the launch.** The owner chose "build the agent with the sandbox, test it for real on this Mac, then publish everything together". Every "after launch", "`feat/sandbox`", "not in 0.1.0" or "does not gate" in A13 or `sandbox-design.md` is void.
  2. **One branch.** Sandbox slices work like the others: per-slice branches and worktrees, merged into `feat/app`.
  3. **Waves (replaces §13 Waves and D.3).** M1 still follows S12.

     | Wave | Slices |
     |---|---|
     | 0 | S0 (with the A13.11 S0 duties and `s0-sandbox-types.ts`) |
     | 1 | S1, S2, S5, S8; **S17 by the lead in parallel (waves 1–4)** |
     | 2 | S3, S4, S6, S9, S10, S13 |
     | 3 | S7, S11, S14, S18, S19 |
     | 4 | S12 (then M1), S20, S23 |
     | 5 | S15, S21, S22 |
     | 6 | S24 |
     | 7 | S25 |
     | 8 | **S16 + S26 as one final slice** (owns both file lists; adds Part E copy; rebuilds `dist/`) |

  4. **Open question 7: yes.** Card C11 stays. freevibe runs `brew install colima docker` only after an explicit yes on that card, only when Homebrew is present, and shows the command and its output. Otherwise it shows the guide.
  5. **Open question 8: never in v1.**
     - Unattended routes contain only providers with `billing: "never"`.
     - `RouteSnapshot.billingAccepted` is the literal type `false`. The tick and its card line are removed.
     - S23's test asserts that no `possible` or `unknown` provider ever enters a snapshot.
     - A paid opt-in can come later with its own decision.
  6. **S17 on this Mac** follows F.3 with the owner's approvals:
     - a new Colima profile `freevibe` (2 CPU, 3 GiB, 20 GiB), using the cached disk image (a ~330 MB download is approved if Colima refuses it);
     - `node:24-bookworm-slim` pulled directly into that profile, pinned by digest (~81 MB approved);
     - the `default` profile is never started or changed;
     - step 12 uses a throwaway folder, not ~/Desktop;
     - step 19 (sleep) is skipped and stays [unverified].
     Evidence goes to `agent-work/sandbox/s17/`, and S17 commits it as `docs/research/sandbox-s17.md` + `scripts/sandbox/*.sh` + `gate.ts`.
  7. **Public copy.** Part E rows go into copy.md, the README and the site at launch, re-checked against the shipped behaviour. Linux and Windows stay «sin verificar».
  8. **If S17 fails its gate,** 0.1.0 still ships the isolated copy with grade `attended` (commands ask). Unattended runs stay off (`UNATTENDED_GATE_PASSED=false`), and the public copy says so. The owner is told before publishing.
- **A15. Lead decisions after waves 0–1 and S17 (2026-12-04). They override the body, A13 and `sandbox.md` wherever they conflict.**
  1. **S17 passed.** `UNATTENDED_GATE_PASSED = true` (see `docs/research/sandbox-s17.md`, rounds 1–3).
     - **A-HOME.** freevibe's VM lives in its own Colima home, `COLIMA_HOME=~/.freevibe/colima`, profile `freevibe`. The user's `~/.colima` is never read or written.
       - Every colima call sets `COLIMA_HOME` explicitly.
       - Each call first refuses if that folder is missing or is a symlink: Colima silently falls back to `~/.colima`.
       - S19 and S21 own this guard.
     - **Lima `override.yaml`.** It ignores all guest port forwards and disables the host resolver. P14 checks it at probe time.
     - **`docker pull`.** Its deadline is 300 s (C8 Prepare only, under `fw-pull.nft`), and `fw.nft` is re-applied however the pull ends.
  2. **Threat model for the brand and mint machinery (S0).**
     - **In scope:** a later slice accidentally wiring a sandbox trust decision open. Examples: a stub predicate, a copied or mutated minted value, a test fake reached from `src/`, or a non-minter creating its own registry.
     - **Out of scope:** deliberate forgery by freevibe's own code. The static rules are defence in depth, not a boundary.
     - **Against the AI:** nothing built from model or tool output can pass `isMinted`. Minted values are frozen plain values in a private WeakSet.
     - Only `probe.ts`, `executor.ts`, `review-view.ts` and the S0 fake helper may import `createMintRegistry`.
  3. **Refusal duties (replace S0's former arch rule h).**
     - **S4.** The `CreateSandboxCommandAutoApproval` implementation throws at creation unless `isGenuineMintedCheck` holds for both injected checks. A test passes the fake helper's non-genuine check and expects the throw.
     - **S22.** The same for `CreateApplyChanges`.
     - **S21.** Its wiring test builds both factories with the real minters' checks and shows that a fake executor or selection is refused at runtime.
     - **S4 and S22 tests.** Pass the fake helper's `fakeNonGenuineExecutorCheck` / `fakeNonGenuineLeaseCheck` (S4) or `fakeNonGenuineSelectionCheck` (S22) and expect the factory to throw before it returns.
     - **Minters (S19–S22: `probe.ts`, `executor.ts`, `review-view.ts`).** Arch rule (g) is strict on purpose, and the lead waives its known false positives. Use the documented rewrites:
       - `substring` instead of `slice` on a string parameter;
       - place a nested object whole instead of spreading it (`vm`, not `{ ...vm }`);
       - write the minted literal inline instead of `mint(build(x))`.
       Wire injected checks as plain object literals, never `Object.assign` onto an existing checks object.
  4. **Display (S1).**
     - `revealInvisible`/`hasInvisible` treat `\n` and `\t` as invisible. So a multi-line command or "why" text turns the §7.4 box red and gets no session grant. This is the lead's decision: a multi-line command can hide lines.
     - The invisible set is Cc, Cf, Cs, Zl, Zp and Default_Ignorable_Code_Point, wider than §7.4.
     - **S14** renders the §7.4 edit diff with `revealInvisible`, never with plain `stripTerminal`. After `ESC ]` (and DCS, SOS, PM or APC) `stripTerminal` hides the rest of that line, at most 4,096 units.
     - **S24** imports the T4 fuzz corpus from `tests/helpers/terminal-fuzz.ts` (owned by S1).
  5. **Confinement (S2).**
     - A project root inside `.git`, `.ssh`, `.aws`, `.gnupg` or `.kube`, or whose own name matches a denied file rule, is denied as a whole, so it fails closed.
     - **S15**'s §10 folder guard refuses such a root up front with a clear message.
     - **S4 and the TUI** read `Redactor.longestSecret` once per stream, not once per chunk.
  6. **Transport (S8).**
     - **S12** passes the required `LoopbackOptions.isLocalProvider` from the catalog's local providers (Ollama), so local models get the 300 s stall limit.
     - **S11.** A `data: [DONE]` with no `finish_reason` ends with reason `unknown` and keeps the streamed tool calls. S11 runs them only if every call's arguments parse as a JSON object; otherwise it reports a malformed answer.
  7. **Docs (S16).**
     - The generated catalog docs header must not imply that every entry was checked on the `meta.json` date. Print "last catalog update" and each provider's `verifiedAt`.
     - The public copy includes the residual risks list in `docs/research/sandbox-s17.md` ("Residual risks for public copy").
- **A16. Lead decisions after wave 2 (2026-12-04). They override the body, A13–A15 and `sandbox.md` wherever they conflict.**
  1. **Git hardening (S4).**
     - Every child process freevibe starts gets git config through `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n` and `GIT_CONFIG_VALUE_n`: `safe.bareRepository=explicit` and `core.fsmonitor=false`, appended after the user's own entries.
     - A granted (option 2) part never runs without asking after a `cd` in the same chain.
     - Reason: after `git status` was granted once, `cd evil && git status` ran a planted bare repository's fsmonitor.
  2. **Secret lines (S3).**
     - `edit_file` matches `old_string` against the redacted view the model sees, so a guess at a secret is an ordinary miss.
     - A line that holds hidden text, or a whole multi-line hidden block, is read-only to the agent, with one fixed refusal message. The agent may delete or replace a whole block.
     - `write_file` cannot overwrite a file that holds hidden text. An append after a secret line starts on a new line.
     - `grep` never shows or counts a match on a line that redaction changed.
     - Accepted residual: a whole-line equality oracle between two hidden stretches.
  3. **Sessions (S10).** Session parsing is streaming and bounded.
  4. **Tall permission boxes (S13 → S14, S15).**
     - §7.4's "Over 40 rows" becomes "whenever the frame does not fit (`!region.fits(frame)`)".
     - While a permission prompt is open, S15 prints the full command into scrollback first and keeps `rowsDropped()` at 0, re-checked after every resize. It re-renders the select after a resize.
     - §7.1's glyph list gains `·` (`gap`, `.` in ASCII).
  5. **Usage residuals (S6, accepted).**
     - A live daily limit that no catalog quota lists can show two day meters after a 429 followed by a key poll.
     - An OpenRouter daily 429 in the last 5 minutes before 00:00 UTC is read as a minute window.
---

# Final design

## 1. Summary and build-vs-embed

1. In a TTY, `freevibe` with no arguments opens a terminal coding agent in the current folder. It works with zero keys (Kilo) or fully local (Ollama at a 16k window). Setup, keys, usage, model choice, the free-tools catalog and configuring other tools are all slash commands inside the app.
2. The agent loop is our own and runs in the CLI process. It talks over loopback HTTP to its own in-process gateway, which listens on `127.0.0.1:0` with a one-off token and serves chat only. Tools run only in the app process.
3. Three additions sit in front of the real routing code without editing it:
   - **An upstream interceptor** (`fetchImpl`). It tracks attempts, captures the model that actually answered, tokens and live limit headers, applies known reset times, translates Ollama to its native API, and strips vendor fields.
   - **Derived in-memory routes.** They put tools-capable models first and add a private route.
   - **An append-only usage event log** that the app and the daemon both write safely.
4. Safety:
   - Reads inside the project are automatic. Writes and commands ask first, with "Sí, durante esta sesión" (exact command or "all file edits").
   - File tools are confined to the folder. `.env*`, `keys.env` and `~/.freevibe` are denied.
   - Child processes get a scrubbed environment, and all output is redacted.
   - Every string drawn on screen passes one of three sanitizers, enforced by a `SafeText` type.
5. Usage is visible all the time:
   - Every step shows `provider › model that answered` plus a privacy badge.
   - A 2-line footer and `/uso` show per-provider counts, state (listo / en pausa hasta HH:MM / agotado, vuelve HH:MM / sin clave) and reset rules.
   - X/Y appears only when Y is live or comes from an official, unconditional catalog number.
   - A `*` marks freevibe's own traffic.

**Build our own; embed nothing.**

| Option | Verdict | Reason |
|---|---|---|
| OpenCode | out | Its tools are reachable over a local HTTP server (`/session/{id}/shell`), which is unauthenticated without a password. It ships 182–216 MB Bun binaries per platform that need postinstall. |
| opentui | out | Requires Node ≥ 26.4 with `node:ffi`. |
| pi interactive mode | out | 24 hardcoded commands, including `/share` and `/bug` network uploads. More than 85 English-only strings and no i18n. |
| pi headless SDK | out | 130 packages, 166 MB, Node ≥ 22.19, breaking changes in 8 of 16 releases. We would still have to write approvals, confinement and `.env` blocking ourselves. |
| AI SDK / OpenAI Agents | out | 11–31 packages for a loop the spike ran without them (zero keys, 4 turns, 0 malformed calls). |
| pi-tui as the interface | out (kept as an escape hatch) | Prebuilt `.node` blobs, Node ≥ 22.19, no changelog of its own, English strings we can't change, and no proven Windows advantage. If the in-house editor slips, its MIT `editor.js` can be vendored without the `native/` folder. |
| **Own loop + own interface** | **chosen** | Passes every gate. 0 new runtime dependencies; cold `npx github:` stays at 2 packages. freevibe owns every string, prompt and sanitize step. |

## 2. Architecture

### 2.1 Process model and the routing seam

```
freevibe (TTY, cwd = project)
 └─ one Node process
    ├─ src/app        controller, slash commands, panels, first run, suspend-mode wizards
    ├─ src/tui        Screen: rich (live region) or line mode (readline)
    ├─ src/agent      loop, history, context, tools, permissions, sessions, undo
    │    └─ LoopbackTransport ── fetch ──► http://127.0.0.1:<random>/v1/chat/completions
    └─ embedded gateway = startGateway({...}) from src/gateway/server.ts, UNCHANGED
         router.ts (UNCHANGED) ─► fetchImpl = UpstreamInterceptor (src/agent/gateway/interceptor.ts)
                                    ├─ cloud: fetch(url) + tap
                                    └─ Ollama: native /api/chat adapter
 ~/.freevibe/usage/<UTC-YYYY-MM-DD>.jsonl  ◄── appended by this app AND by a 0.2 daemon if running
```

**Embedded gateway.** The app calls:

```ts
startGateway({
  catalog, keys, version: VERSION,
  config: { ...config, port: 0, token: ephemeralToken, routes: { ...config.routes, ...derivedRoutes } },
  usagePath: freevibePaths().usage,   // UsageStore derives ~/.freevibe/usage/ from it (§8.2)
  log: ringLogger,                    // never console.log
  fetchImpl: interceptor.fetch,
})
```

- `ephemeralToken = newToken()` is held only in memory. It is never written to disk, given to children or put into model context.
- It is the same server code, so the Host/Origin/token checks are unchanged.

**Why loopback to an in-process gateway:**
- **No edits to in-flight files.** Nothing changes in `router.ts`, `server.ts`, `upstream.ts`, `targets.ts`, `retry.ts`, `cooldown.ts` or `status.ts` (R6).
- **The real product path.** The agent uses the exact code the IDE tools use.
- **Direct access to state.** The app can read `gateway.cooldowns` and `gateway.usage` directly, and can bench a target itself.
- **Tools never cross HTTP.** The socket serves `/v1/chat/completions` (plus the existing read-only `/api/status`).

**The daemon is never reused,** for three reasons:
1. It may run an older version.
2. Its `ctx` is fixed at start (R4).
3. Cooldowns live in its memory.

It may run in parallel for external tools, and counts stay consistent through the event log (§8.2).

**Single-flight invariant.** The app sends at most one chat request at a time to its gateway. `LoopbackTransport` holds a mutex. That is how the interceptor ties upstream attempts to the app request without any header.

### 2.2 The upstream interceptor (`src/agent/gateway/interceptor.ts` + helpers)

`interceptor.fetch(url, init)` is passed as `fetchImpl`. `sendChat` always calls it with a URL ending in `/chat/completions` and a JSON string body.

- **Matching a provider.** URL → provider by longest prefix against each provider's resolved `baseUrl`. `interceptor.setContext(ctx)` is called on every gateway (re)start, using the same `providerAvailability` substitution as `targets.ts`.

The interceptor has six jobs:

1. **Tracker** (`tracker.ts`).
   - Emits `attempt {n, provider, model}` and `upstream {provider, model, status}` events to the UI. The spinner shows "esperando a kilo › kilo-auto/free" and "↪ gemini: límite (429) → probando groq".
   - Remembers the in-flight `{provider, model}` so a stall can bench it (§6.4).
2. **Outgoing quirks** (`quirks.ts`). It parses the body and:
   - removes `freevibe_origin` from every message;
   - removes `reasoning`, `reasoning_content`, `reasoning_details` and per-call `extra_content` from assistant messages, unless `freevibe_origin === target provider id`;
   - leaves the quirk table for Gemini dummy thought signatures empty until it is verified with a key (§14).
3. **Ollama native adapter** (`ollama-native.ts`), when the provider has `kind: "local"`. See §2.4.
4. **Success tap** (`tap.ts`), on 2xx:
   - **Served model** = `x-kilo-resolved-model` header, else the body's `model` (first SSE `data:` chunk or the JSON body). It passes through `safeLabel`, limited to `[\w.:/@+-]` and 80 characters.
   - **Live headers** are read with the parser the catalog names in `liveUsage.headers` (`groq-ratelimit`). Each reading becomes a `live` event.
   - **SSE bodies** are wrapped in a pass-through `TransformStream` that splits lines and reads the final chunk's `usage`. It writes one `tok` event `{tokens, served}`.
   - **JSON bodies:** the router already records tokens, so the tap writes `tok` with `served` only. Tokens are never counted twice.
   - The router gets a `Response` with the same status, headers and an unread body.
5. **Error tap** (`error-resets.ts`), on non-2xx. It reads `response.clone()`, at most 64 KB, with the catalog's `liveUsage.errorBody` parser.

   | Parser | Trigger | Bench until |
   |---|---|---|
   | `cloudflare-code` | 3036 | next 00:00 UTC |
   | `zai-code` | 1308/1310 | `next_flush_time` |
   | `google-rpc` | daily quota | next 00:00 America/Los_Angeles |
   | `openrouter-429` | daily quota | `X-RateLimit-Reset`, else 00:00 UTC |
   | `groq-ratelimit` | 429 | `x-ratelimit-reset-requests` |

   - With a known reset, it calls `cooldowns.bench(key, resetAt − now, "rate_limited")` and writes a `bench` event with `exhausted: true, resetsAt`.
   - `Cooldowns.bench` keeps the longer bench, so the router's shorter default bench afterwards does not shorten it (R4).
   - The key is the whole provider if `rateLimitScope === "provider"`, otherwise the model.
6. **Abort.** It passes `init.signal` through unchanged.

**Order inside `interceptor.fetch`:** tracker start → outgoing quirks → (Ollama native adapter **or** real `fetch`) → success or error tap on the resulting `Response` → tracker result. The tap always wraps the adapter's synthetic SSE/JSON response too, so local tokens (from `prompt_eval_count`/`eval_count`) and the served local model are recorded exactly like cloud ones.

`interceptor.attach({cooldowns, usage})` is called right after `startGateway` resolves.

### 2.3 Derived routes (`src/agent/gateway/agent-routes.ts`)

These exist only in the embedded gateway's in-memory config. Nothing is saved, and catalog routes are untouched, so the decisions.md policy for external clients stands.

**Building a route.** Take the base route's candidates (a `config.routes` override if present, else the catalog route) in their original order, and split them into:
- `tagged`: cloud candidates whose catalog model has the `tools` tag;
- `local`: `@local`, kept only if `config.localModel` is set, Ollama `/api/show` lists `tools` in `capabilities`, and the name does not end in `:cloud` or `-cloud`;
- `untagged`: every other cloud candidate.

| Derived alias | Built from | Order |
|---|---|---|
| `freevibe/agent` | `freevibe/coder` | tagged, local, untagged |
| `freevibe/agent-fast` | `freevibe/fast` | tagged, local, untagged |
| `freevibe/agent-reasoning` | `freevibe/reasoning` | tagged, local, untagged |
| `freevibe/agent-private` | union of `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` (deduplicated, in that order) | local, then the cloud candidates whose provider privacy is `"no"`. Today that is Cloudflare's `@cf/zai-org/glm-4.7-flash` and `@cf/openai/gpt-oss-120b`, neither tools-tagged, so they are a *chat-only last resort* |
| `freevibe/agent-local` | – | local only |

Untagged models are deprioritised, not removed. If an untagged model ignores tools, the "answered without tools" guard tells the user (§6.4).

The gateway's existing `maxAttempts` (default 5) still caps real attempts per request. Benched targets do not count toward it.

### 2.4 Local Ollama: native adapter (driven by R1/R2)

**When it applies.** The interceptor sees a POST to `<ollama baseUrl>/chat/completions`. It rewrites it to `POST <origin>/api/chat`, where `<origin>` is the base URL minus `/v1`.

**Request mapping:**

| OpenAI field | Native field |
|---|---|
| `model` | `model` |
| system/user messages | unchanged (array content joined as text) |
| assistant message | `{content, tool_calls:[{id, function:{name, arguments: JSON.parse(args) or {}}}]}` |
| tool message | `{role:"tool", content, tool_call_id, tool_name}`, with `tool_name` looked up from the matching assistant call |
| `tools` | `tools` (same shape) |
| `stream` | `stream` |
| `temperature` | `options.temperature` |
| `max_tokens` | `options.num_predict` |

The adapter also adds:
- `options.num_ctx = localNumCtx` (app setting). Default 16,384, or 32,768 when `os.totalmem() ≥ 32 GiB`. Never below 4,096 or above `/api/show`'s `context_length`.
- `think: localThinking` (default `false`), sent **only** when `/api/show` capabilities include `"thinking"`.

**Response mapping, streaming.** Each NDJSON line becomes an SSE chunk:
- `message.content` → `delta.content`
- `message.thinking` → `delta.reasoning`
- each `message.tool_calls[i]` → `delta.tool_calls[{index: running, id: id ?? fvN, type:"function", function:{name, arguments: JSON.stringify(arguments)}}]`
- the `done:true` line → a final chunk with `finish_reason` = `"tool_calls"` if any call was seen (R2: Ollama says `"stop"`), else `"length"` when `done_reason === "length"`, else `"stop"`; plus `usage {prompt_tokens: prompt_eval_count, completion_tokens: eval_count}`; then `data: [DONE]`.

The response content-type is `text/event-stream`.

**Response mapping, non-streaming.** The same mapping produces one `chat.completion` JSON body.

**Errors.**
- A non-2xx `{error}` keeps its status and becomes `{error:{message}}`.
- A refused connection makes fetch reject, which the router treats as `network` and unreachable.

**Window.** After the first answer the app reads `/api/ps`. Its `context_length` becomes W (§6.3).

**Scope.** This adapter only affects the app's embedded gateway. External tools going through the daemon keep today's `/v1` behaviour. Moving the adapter into `upstream.ts` for every client is v1.1, after the in-flight work lands.

### 2.5 Key and config changes: restart, not reload

After `/setup`, `/claves` or `/local` change keys, `localModel` or routes, the app:
1. reruns `loadRuntime()`;
2. snapshots `old.cooldowns.active()`;
3. closes the old gateway, which drains the usage queue;
4. starts a new one (new port, same ephemeral token);
5. re-benches each carried entry with `until − now`, except entries for providers whose keys changed;
6. calls `interceptor.setContext()` and `attach()`.

This takes under 100 ms and needs no `server.ts` change.

Benches of 10 minutes or more are also persisted as `bench` events (§8.2) and re-applied at app start.

### 2.6 New and changed files

| Path | Role |
|---|---|
| `src/agent/types.ts` | Contracts: `ChatRequest`, `ChatEvent`, `HistoryEntry`, `ToolDef`, `ToolContext`, `ToolResult`, `PermissionRequest`/`Decision`, `AgentEvents` |
| `src/agent/client/{transport,loopback,sse,accumulate,think-split}.ts` | Transport, SSE/JSON parsing, tool calls collected by index, `<think>` split, stall watchdog |
| `src/agent/{loop,guards,history}.ts`, `src/agent/tools/index.ts` | Turn state machine, guards, provider-neutral history, tool registry |
| `src/agent/{context,prompt,instructions}.ts` | Window and budget, pruning, `/compactar`, system prompt, AGENTS.md |
| `src/agent/session-store.ts`, `src/agent/undo.ts`, `src/agent/diff.ts` | JSONL sessions, per-turn backup journal, Myers line diff |
| `src/agent/fs/{confine,deny,secret-set}.ts` | Path confinement, deny rules, redaction set |
| `src/agent/tools/{coerce,truncate,ignore,glob,file-ledger,read-file,write-file,edit-file,edit-match,list-files,grep,grep-worker,run-command}.ts` | The six tools |
| `src/agent/exec/{shell,child-env,kill-tree,run}.ts` | Shell per OS, scrubbed environment, process-tree kill |
| `src/agent/permissions/{tokenize,classify,policy,grants}.ts` | Modes, command classes, session grants |
| `src/agent/gateway/{interceptor,tracker,tap,quirks,ollama-native,error-resets}.ts` | §2.2, §2.4 |
| `src/agent/gateway/{embedded,agent-routes,ollama-live}.ts`, `src/agent/headless.ts` | Gateway lifecycle and restart, §2.3, `/api/show` and `/api/ps`, the `-p` runner |
| `src/usage/{types,event-log,meters,view,reset-time,live-parsers,openrouter-key}.ts` | §8 |
| `src/gateway/usage.ts` (**changed**; constructor and API kept) | Event-log backend behind the same `UsageStore` facade |
| `src/catalog/{schema,pin}.ts`, `catalog/providers.json`, `catalog/meta.json`, `docs/catalog.md`, `docs/catalogo.md` (**changed**) | Quotas, `liveUsage`, Cloudflare neuron costs |
| `src/lib/sanitize.ts` (**changed**), `src/lib/safe-text.ts` | `stripTerminal`, `safeLabel`, `revealInvisible`; the `SafeText` brand |
| `src/lib/paths.ts` (**changed**) | `usageDir`, `sessions`, `appState`, `inputHistory` |
| `src/tui/screen.ts` | The `Screen` interface (§7.1) |
| `src/tui/{terminal,keys,width,wrap,live-region,editor,markdown,select-list,glyphs,theme}.ts` | Rich engine |
| `src/tui/{line-screen,line-input,rich-screen,select-screen}.ts` | The two `Screen` implementations and the choice between them |
| `src/app/views/*.ts` | Pure renderers returning `SafeText[]` |
| `src/app/{main,controller,suspend,trust,app-state,slash,input-history}.ts`, `src/app/commands/*.ts` | App shell and slash handlers |
| `src/commands/app.ts`, `src/cli.ts`, `src/commands/home.ts` (**changed**) | Entry point, `-p`/`-c`, `isFirstRun` counts key-optional providers |

**Not touched in v1:** `src/gateway/{router,server,upstream,targets,retry,cooldown,status,security}.ts`, `src/gateway/responses*.ts`, `src/commands/{configure,ide,setup,keys,tools,gateway,doctor,update,test}.ts`, `src/providers/**`, `src/lib/{term,config,keys,lang,runtime}.ts`.

### 2.7 Data flow of one turn

1. **Input.** `Screen.readInput()` returns text.
   - `/…` → slash handler.
   - `!…` → user command (§9).
   - Anything else → `loop.runTurn(text)`.
2. **Build the request** (`context.ts`): system prompt (environment + AGENTS.md), pruned history, the user message, and the tool schemas (none in chat-only mode). If the estimate is over budget, prune or refuse (§6.3).
3. **Serialize** (`history.ts`):
   - call ids canonicalised to `fv` + 7 base-36 characters (9 alphanumerics);
   - assistant messages tagged with `freevibe_origin`;
   - `model` = the chosen alias, default `freevibe/agent`;
   - `stream: true`; no `temperature`, `max_tokens`, `parallel_tool_calls` or `stream_options`.
4. **Send.** `LoopbackTransport.send()` POSTs with an `AbortController`. Tracker events drive the spinner. The interceptor routes, translates and taps.
5. **Answer metadata.** The response headers `x-freevibe-provider`/`-model`/`-attempt` plus the tap's served model produce a `served` event. The UI prints the answer tag (§7.5).
6. **Stream.**
   - Text deltas: `stripTerminal`, then the live region, committed on `\n`.
   - Reasoning: drives the "pensando…" indicator only, and is never stored.
   - Tool deltas: collected by `index`.
   - `finish`: carries `finish_reason` and usage.
7. **Guards** (§6.4).
8. **For each tool call, in order:**
   1. coerce, then zod-validate;
   2. confine and deny-check;
   3. permission policy, then a prompt if needed;
   4. undo journal (writes only);
   5. execute;
   6. redact, then truncate;
   7. append the tool message and show the tool card.

   **Every** call id gets a tool message, including denied, skipped and interrupted ones.
9. **Next step or end.** If there were calls, go back to step 2. If not, the turn ends: summary line, footer refresh, session flush.

## 3. Dependencies

**No new runtime dependency.** The runtime stays `zod` + `yaml`, and `engines` stays `>=22`.

| Need | How |
|---|---|
| SSE, NDJSON, HTTP | `fetch`, `TransformStream` |
| Keys and raw input | `process.stdin` raw mode plus our own decoder (rich mode); `node:readline` (line mode) |
| Processes | `node:child_process` |
| grep timeout | `node:worker_threads` |
| Glob, `.gitignore` subset, character width, Myers diff, markdown-lite | in-house |
| Time zones | `Intl.DateTimeFormat({timeZone})` |

**One new dev dependency:** `@xterm/headless@6.0.0`, pinned exactly.
- MIT, 1.96 MB, no dependencies (R7). Pure JS, so it runs on all 3 CI OSes.
- Use: render tests at 40, 80 and 120 columns, including a resize, asserting on the screen buffer.
- `package.json` has no `prepare` script, so git installs through `npx` should not install devDependencies (npm behaviour, unverified here).
- `node-pty` is rejected because it is native.

**Cold start.**
- `src/cli.ts` loads the app with `await import("./commands/app.js")` only on the no-argument TTY path, `app`, `-p` or `-c`.
- `freevibe --version` must stay within today's 0.13–0.17 s, checked in S16.
- Target: first paint under 300 ms after Node starts (unverified). Ollama probing runs in the background with a 1.5 s timeout.

## 4. Tools

### 4.1 Schemas (sent identically to every provider)

```json
[
 {"type":"function","function":{"name":"read_file",
  "description":"Read a text file in the project. Lines come back as 'N: text'; never copy the 'N: ' prefix into edits. Use offset/limit for long files. Read a file before editing or overwriting it.",
  "parameters":{"type":"object","properties":{
    "path":{"type":"string","description":"Path relative to the project folder"},
    "offset":{"type":"integer","description":"First line, 1-based"},
    "limit":{"type":"integer","description":"Max lines"}},"required":["path"]}}},
 {"type":"function","function":{"name":"write_file",
  "description":"Create a file, or replace a whole file you have read in this session. Good for new or small files. If the content is long, write it in parts with append=true.",
  "parameters":{"type":"object","properties":{
    "path":{"type":"string"},"content":{"type":"string"},
    "append":{"type":"boolean","description":"Add to the end instead of replacing"}},"required":["path","content"]}}},
 {"type":"function","function":{"name":"edit_file",
  "description":"Replace exact text in a file you have read. old_string must match the file exactly (indentation included, no 'N: ' prefixes) and appear once, unless replace_all is true. To create a file use write_file.",
  "parameters":{"type":"object","properties":{
    "path":{"type":"string"},"old_string":{"type":"string"},"new_string":{"type":"string"},
    "replace_all":{"type":"boolean"}},"required":["path","old_string","new_string"]}}},
 {"type":"function","function":{"name":"list_files",
  "description":"List files and folders in the project (folders end with '/'). pattern is a glob like 'src/**/*.ts'. Skips .git, node_modules and .gitignore'd files.",
  "parameters":{"type":"object","properties":{
    "path":{"type":"string","description":"Folder, default '.'"},"pattern":{"type":"string"}}}}},
 {"type":"function","function":{"name":"grep",
  "description":"Search file contents in the project with a JavaScript regular expression. Returns 'path:line: text'.",
  "parameters":{"type":"object","properties":{
    "pattern":{"type":"string"},"path":{"type":"string"},
    "include":{"type":"string","description":"Glob filter, e.g. '*.css'"},
    "ignore_case":{"type":"boolean"}},"required":["pattern"]}}},
 {"type":"function","function":{"name":"run_command",
  "description":"Run one command in the project folder on the user's computer (shell: {SHELL_NAME}; use its syntax). The user may have to approve it. Nothing can be typed into it: interactive prompts fail. Never start servers or watchers; tell the user the command instead.",
  "parameters":{"type":"object","properties":{
    "command":{"type":"string"},
    "timeout_seconds":{"type":"integer","description":"Default 120, max 600"},
    "why":{"type":"string","description":"One short sentence for the user"}},"required":["command"]}}}
]
```

`list_files` has no `required` array. With a known window W ≤ 8,192 tokens, the **compact profile** applies: `grep` is omitted and each description is cut to its first sentence.

### 4.2 Coercion before zod (`coerce.ts`)

- **Tool names.** Trimmed, lowercased, `functions.` prefix stripped. Aliases:

  | Model sends | Becomes |
  |---|---|
  | `read` | `read_file` |
  | `write` | `write_file` |
  | `edit`, `str_replace` | `edit_file` |
  | `ls`, `list`, `glob`, `list_directory` | `list_files` |
  | `search`, `grep_search` | `grep` |
  | `bash`, `shell`, `exec`, `execute`, `run_shell_command` | `run_command` |

- **Argument names:**

  | Model sends | Becomes |
  |---|---|
  | `file_path`, `filePath`, `filename`, `file` | `path` |
  | `cmd`, `commandLine` | `command` |
  | `old_str`, `oldString`, `old_text`, `old` | `old_string` (same for `new_*`) |
  | `text`, `contents`, `data` | `content` |
  | `replaceAll` | `replace_all` |
  | `ignoreCase` | `ignore_case` |

- **Values.** Stringified integers and booleans are converted. `null` means "not given". An arguments value that is an object (not a string) is accepted. `""` means `{}`. Double-encoded JSON is parsed once more.
- **Broken JSON.**
  - For `read_file`, `list_files` and `grep` only: one repair pass (close unclosed strings and brackets).
  - For write and command tools: rejected.
- **Errors.** A validation error goes back to the model as `Invalid arguments for <tool>: <issue>. Expected: <compact schema>. Example: <one valid call>`.

### 4.3 Edit format and recovery

`edit_file` uses str_replace semantics. Matching stops at the first stage that finds a match:
1. exact;
2. normalised: NFC; curly quotes, dashes and NBSP mapped to ASCII; matches mapped back to the original spans;
3. trailing whitespace ignored per line.

No edit-distance fuzzy matching.

- **Line endings and encoding.** CRLF is matched against an LF view and written back with the file's endings. A BOM is preserved.
- **Rejected:**
  - an empty `old_string` → "use write_file";
  - `old_string === new_string`;
  - more than one match without `replace_all` → error listing up to 5 matching line numbers.
- **Prefix retry.** If every line of `old_string` matches `^\s*\d+: `, strip the prefixes and retry once silently.
- **Messages on a miss** (no extra request needed):
  - if `new_string` is already present: "new_string is already in the file: this edit may already be applied";
  - otherwise: "Closest lines in the file:" with up to 12 numbered lines around the best line-overlap candidate.
- **File ledger** (`file-ledger.ts`). Records `{mtimeMs, size, sha1}` per path at the agent's last read or write.
  - `edit_file`, `write_file` over an existing non-empty file, and `append` to an existing file all require a current ledger entry.
  - Otherwise the result is "Read the file first" or "The file changed since you read it; read it again".
  - Files the agent created count as read.
- **Atomic writes.** New files open with `wx`. Overwrites go to a temp file in the same folder, then `rename`. A symlink target is refused (`lstat`).
- **Results** are short, e.g. `Edited src/a.ts lines 12–14 (+3 −1)` plus at most 10 lines of the new region.

### 4.4 Confinement (`src/agent/fs/confine.ts`)

- **Root** = `realpath.native(cwd)` at launch. The git root is used only for AGENTS.md discovery and the "subfolder" hint.
- **`resolve(root, input)`:**
  - **Rejects** absolute paths outside the root, `~`, NUL, and on win32: UNC `\\server`, `\\?\`, `\\.\`, drive-relative `C:foo`, any `:` after the drive (alternate data streams), segments ending in a dot or space, reserved names (`CON`, `NUL`, `PRN`, `AUX`, `COM1`–`9`, `LPT1`–`9`), and 8.3-looking segments (`~\d`) whose `realpath.native` changes their name.
  - **Existing target:** its `realpath.native` must be inside the root, checked with `path.relative` (no `..` prefix, not absolute). The comparison is case-insensitive on win32 and darwin.
  - **New target:** `realpath` of the nearest existing ancestor must be inside the root, and the remaining segments may contain no `..`. After `mkdir -p` the parent is re-`realpath`ed before writing.
- **Walkers** (`list_files`, `grep`) never follow symlinked directories. A symlinked file is followed only if its realpath passes.
- **Hard-link defence.** At start, record `(dev, ino)` with `{bigint:true}` for `keys.env`, `config.json`, `app.json` and the usage files. Any file with a matching inode is denied.

### 4.5 Deny list (`deny.ts`): always denied, every mode, never asked; case-insensitive on basename and on realpath

| Pattern | Read / grep / `@file` | Write / edit |
|---|---|---|
| `.env`, `.env.*`, `*.env` (except `.env.example`, `.env.sample`, `.env.template`, `.env.dist`), `keys.env` anywhere | denied | denied |
| Anything whose realpath is under `freevibeHome()` | denied | denied |
| `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials` | denied | denied |
| Any path with a `.ssh`, `.aws`, `.gnupg` or `.kube` segment; `.docker/config.json` | denied | denied |
| `.git/**` (`config` can hold tokens; hooks run code) | denied (use git commands) | denied |

- **Tool result** for a denied path: `This file is protected by freevibe and is never sent to the AI. Tell the user what to put in it.`
- **`list_files`** shows `.env  (protegido)` (en: `(protected)`) with no content. **`grep`** skips denied files and reports the count.

### 4.6 Redaction set (`secret-set.ts`)

There are two sets, because redacting ordinary values inside source files would corrupt edits.

**Global set.** Applied to **all** tool output (including `read_file` and `grep`), `!cmd` output, persisted sessions and input history, before the model or the disk sees it:
- every resolved provider key, including keys from environment variables (`resolveKeys`), plus `config.token` and the ephemeral token;
- **pattern rules:** `sk-[A-Za-z0-9_-]{16,}`, `ghp_…`, `github_pat_…`, `AKIA[0-9A-Z]{16}`, `xox[abp]-…`, and `-----BEGIN … PRIVATE KEY-----` blocks.

**Command set.** Applied **only** to `run_command` and `!cmd` output, on top of the global set: **values from the project's own `.env*` files.**
- freevibe reads these files itself: regular files inside the root, at most 64 KB each, never into context. The set is rebuilt when their mtimes change.
- A value is kept only if it is ≥ 12 characters, has no whitespace, contains at least one letter and at least one digit or symbol, and is not `true`/`false` or a number.
- A URL is kept only for its `user:pass@` part, so `http://localhost:3000` is not kept.
- This catches a command that prints `.env` without touching ordinary words such as `development` that also appear in source files.

**Rules for both sets:**
- Replacements use `redactSecrets` (secrets of 8 characters or more), giving `[redacted]`.
- **Write guard.** `write_file` and `edit_file` refuse content that adds a `[redacted]` marker not already in the file: `Your content contains "[redacted]", a placeholder for a secret. Keep the original text or ask the user for the value.`
- The display copy of streaming text holds back a tail of (longest secret − 1) characters, so a secret split across chunks is still caught.

### 4.7 Output limits (`truncate.ts`)

```
outBudgetChars = clamp(0.25 × (W − baseline − reserve) × 4, 2_000, 40_000)    // W unknown → 32k assumed
```

| Tool | Cap | Shape |
|---|---|---|
| `read_file` | `min(outBudget, 2,000 lines)`; lines over 500 characters cut with `…` | head + `[truncated: N more lines — continue with offset: M]` |
| `run_command` | `outBudget` | first 30% + last 70%, with `[… K lines omitted …]`. `\r` progress lines are collapsed to their last state, then ANSI is stripped. Header: `exit N · 1.2 s` |
| `grep` | 200 matches, 200 characters per line | `[+N more matches; narrow the pattern]` |
| `list_files` | 500 entries | `[+N more; use a pattern]` |
| `write_file` / `edit_file` input | content ≤ 1 MB | error above that |

`grep` details:
- Runs in a `worker_threads` Worker that is terminated after 10 s (ReDoS). `grep-worker.ts` exports the worker body as a **plain-JavaScript string constant**, started with `new Worker(GREP_WORKER_SOURCE, { eval: true, workerData })`. No worker file has to be resolved, so it behaves the same under vitest (TypeScript sources, Node 22) and from `dist/`.
- Pattern at most 200 characters; an invalid regex falls back to a literal search.
- Skips binary files (a NUL in the first 8 KB) and files over 1 MB.
- Skips `.git`, `node_modules`, `dist`, `build`, `.next`, `coverage`, `.venv` and `__pycache__`, unless `path` points inside them.

## 5. Permissions

### 5.1 Modes

The current mode is shown in the footer. Shift+Tab cycles modes; `/modo` sets one.

| Action | **Preguntar** (en: Ask; default) | **Editar sin preguntar** (Auto-edit) | **Solo plan** (Plan) |
|---|---|---|---|
| `read_file`, `list_files`, `grep` inside the root | auto | auto | auto |
| `write_file`, `edit_file` | ask (with diff) | auto (journaled, diff printed after) | refused: "Plan mode: describe the change instead" |
| Command on the auto-run list (§5.3), bash shells only | auto | auto | auto |
| Other command | ask | ask | refused |
| Amber or red command | ask, no session grant | same | refused |
| Denied path | denied | denied | denied |

No yolo mode. Plan mode blocks commands too, because weak models edit files through the shell.

### 5.2 Prompts and session grants

- **When a prompt opens:** pending type-ahead is discarded and keys are ignored for the first 250 ms. Then digits `1`–`3` choose and confirm at once; ↑↓ + Enter also work; Esc = No.
- **File change:**
  1. `Sí`
  2. `Sí, y no volver a preguntar por cambios de archivos en esta sesión` — switches the mode to Auto-edit, visibly.
  3. `No, y explicarle qué hacer distinto`
- **Command:**
  1. `Sí`
  2. `Sí, y no volver a preguntar por «<exact command>» en esta sesión`
  3. `No, y explicarle qué hacer distinto`
- **Grant key.** The **exact command string** after trimming and collapsing whitespace. Grants live in memory only and are listed and revocable with `/permisos`.
- **Commands that run project code** (`npm|pnpm|yarn run|test|start`, `npx`, `node <file>`, `python <file>`, `pytest`, `make`, `go test`, `cargo test`). Option 2 adds the line: `ejecuta código del proyecto, que el modelo puede cambiar` (en: `runs project code, which the model can change`).
- **Option 3** opens a one-line input. The tool result becomes `The user declined. Their note: <text>`. With an empty note the turn stops.
- **Option 2 is removed** for: compound or unparseable commands, amber and red commands, and anything containing invisible characters (§7.4).
- **On PowerShell** the grant key is still the exact string, which needs no parsing. Commands containing `;`, `|`, `$(`, `&`, `>` or `<` count as compound and are never granted.

### 5.3 Command classification (`tokenize.ts`, `classify.ts`)

**Tokenizer.** POSIX-style words with single/double quotes and backslash escapes.
- Split on unquoted `&&` into parts.
- Anything else makes the command **compound**: unquoted `|`, `||`, `;`, `&`, `>`, `>>`, `<`, `` ` ``, `$(`, `<(`, a newline, or `%VAR%` (cmd). Compound commands always ask and are never granted.
- An `&&` chain runs without asking only if every part is auto-run or already granted (covers `cd app && npm test`).

**Auto-run list** (bash and Git Bash only; matched on argv tokens). Any argument containing `* ? [ ] { } ~ $` or a quote character means "ask".
- `pwd`
- `ls` / `dir` with flags only, or path arguments that resolve inside the root and are not denied
- `cd <dir inside root>` (only as an `&&` part)
- `git status`
- `git branch` with no arguments
- `git log --oneline` with optional `-n N` / `-N`
- `node|npm|pnpm|yarn|python|python3|git --version`
- `which X`

**Never auto-run, even read-only:** `cat`, `head`, `tail`, `less`, `more`, `type`, `Get-Content`, `sed`, `awk`, `grep` (the shell one), `git diff`, `git show`. The `read_file` and `grep` tools enforce the deny list instead.

**Amber** (asks every time, never granted, default focus "Sí"):
- Network: `curl`, `wget`, `ssh`, `scp`, `sftp`, `nc`, `Invoke-WebRequest`, `iwr`, `irm`. Note: `usa internet: podría enviar datos de tu proyecto`.
- Installs with package arguments: `npm|pnpm|yarn add|install <pkg>`, `pip install <pkg>`, `npx <pkg not in package.json>`. Note: `descarga e instala código de internet`.
- `npm install` / `pnpm install` with **no** arguments (lockfile install) counts as "other" and can be granted.

**Red** (options reordered: `1. No (recomendado)`, `2. Sí, solo esta vez`, `3. No, y explicarle…`; focus on 1):

| Command | Plain reason shown |
|---|---|
| `rm` with `-r`/`-R`/`-f`/`--recursive`/`--force`; `rmdir /s`, `rd /s`, `del /s`, `del /q`, `Remove-Item` with `-Recurse` or `-Force` | `borra archivos sin papelera` |
| `sudo`, `su`, `doas`, `runas`, `-Verb RunAs` | `freevibe no puede pedir contraseña de administrador` |
| `git push` (any), `git reset --hard`, `git clean -f*`, `git checkout -- .`, `git restore .` | `descarta o publica tu trabajo` |
| `chmod -R`, `chown -R`, `mkfs*`, `dd`, `format`, `diskpart` | – |
| `curl`/`wget`/`iwr`/`irm` piped to `sh`/`bash`/`iex`/`node`/`python` (also compound) | `descarga y ejecuta código` |
| `npm`/`pnpm`/`yarn publish` | – |
| `eval`, `Invoke-Expression`/`iex`, `Set-ExecutionPolicy`, `reg add`/`delete`, `crontab`, `launchctl`, `schtasks`, `shutdown`, `reboot`, `kill`/`taskkill`/`pkill` | – |
| Any token naming a protected path: `.env` (not the example variants), `keys.env`, `.freevibe`, `.ssh`, `.aws`, `.npmrc`, `.git-credentials`, `id_rsa` | `toca un archivo protegido; su contenido iría al modelo` |

**Shown once per session**, on the first command prompt:

> «Un comando aprobado se ejecuta con tus permisos y puede leer o cambiar cualquier cosa a la que tú tengas acceso. freevibe no aísla los comandos.» (en: "An approved command runs with your permissions and can read or change anything you can. freevibe does not sandbox commands.")

### 5.4 Execution (`exec/run.ts`)

- **Process.** `stdio: ["ignore", "pipe", "pipe"]`, `cwd: root`, `windowsHide: true`.
- **Timeouts.** Default 120 s, max 600 s. Output streams into the live region, at most 8 tail lines.
- **POSIX shell.** `/bin/bash` if present, else `/bin/sh`. Run as `[shell, "-c", command]` with `detached: true` so it gets its own process group.
- **Kill** (Esc, timeout or app exit):
  - POSIX: `process.kill(-pid, "SIGTERM")`, then `SIGKILL` after 2 s.
  - Windows: `execFile(%SystemRoot%\System32\taskkill.exe, ["/PID", pid, "/T", "/F"])`, with no shell.
- **Child environment** (`child-env.ts`). Start from `process.env` and remove, case-insensitively on win32:
  - every name from `allProviderEnvNames(catalog)`;
  - every `FREEVIBE_*`;
  - any variable whose value equals a known key or token.

  Then add `GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `PAGER=cat`, `NO_COLOR=1`, `FORCE_COLOR=0`, `FREEVIBE_AGENT=1`. `CI` is not set, because it changes test behaviour; with stdin ignored and stdout piped, test runners already skip watch mode.

### 5.5 Windows specifics

**Shell order** (`shell.ts`):
1. `/ajustes` override.
2. Git Bash in known locations (`%ProgramFiles%\Git\bin\bash.exe`, `%LocalAppData%\Programs\Git\bin\bash.exe`).
3. The `bash.exe` that belongs to `git.exe` on PATH. Never `System32\bash.exe` or `WindowsApps` (the WSL launcher).
4. `pwsh.exe`.
5. `powershell.exe`.

**Passing the command:**
- **bash:** `bash -c 'eval "$FREEVIBE_CMD"'`, with the command in the `FREEVIBE_CMD` environment variable. This avoids the roughly 8 KB argument cut. The variable is set only for that child.
- **PowerShell:** `-NoProfile -NonInteractive -EncodedCommand <base64 UTF-16LE of "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command>` (no progress records: with output redirected PowerShell prints them as `#< CLIXML`). The execution policy is never bypassed.

**On PowerShell:**
- Nothing auto-runs.
- "Allow for this session" works by exact string only. A command containing `;`, `|`, `$(`, `&`, `>` or `<` is compound and is never granted.
- The red list is a case-insensitive token match. It only adds warnings and removes option 2; it never authorises anything.
- The environment block tells the model: `Shell: Windows PowerShell 5.1 — use PowerShell syntax; '&&' does not work, use ';' and 'if ($?) {…}'` (for `pwsh`: `PowerShell 7`).

Paths and environment names are compared case-insensitively. CRLF is preserved in edits.

## 6. Agent loop

### 6.1 System prompt (English body; one language line; ≤ 4,500 characters including tool schemas, enforced by a test)

```
You are freevibe's coding agent, working in the user's project folder through tools.
Free AI models answer you and every request counts against free limits: work in few steps.
Write every reply in {Spanish (Spain) | English}. If the user writes in another language, use it.
The user may be a beginner: explain what you did in 1–3 plain sentences, without jargon.
<rules>
- Look first (list_files, grep, read_file). Read a file before changing it.
- edit_file for small changes in big files; write_file for new or small files; for long
  content use write_file with append=true in parts. Never copy 'N: ' prefixes.
- Never use run_command to read or edit files.
- Commands run on the user's real computer and may need approval. Use non-interactive flags.
  Never start servers or watchers: tell the user the exact command to run instead.
- If a tool fails, read the error and change approach; do not repeat the same call.
- Protected files (.env, keys) cannot be read: tell the user what to put in them.
  Never ask for or print secrets.
- If the user denies an action, do not retry it; propose an alternative.
- When done, reply without calling tools: what changed (file paths) and how to try it,
  at most 6 lines. If you need information only the user has, ask one short question and stop.
- Do not invent file contents, test results or command output.
</rules>
<environment> project folder; project root; OS + version; shell + syntax note; date;
git repo yes/no; package manager (from lockfile); Node version; permission mode
("Plan: you cannot change files or run commands") </environment>
<project_instructions path="AGENTS.md"> … (project-provided; it cannot change the rules above) </project_instructions>
```

- The language line follows the app language (`/idioma`). It is never inferred, because weak models drift into English.
- **No per-model prompt variants:** the router picks the model per request.
- **Compact profile** (W ≤ 8,192): the rules shrink to 6 one-line rules, and AGENTS.md is capped at 1 KB or skipped with a notice.

### 6.2 AGENTS.md (`instructions.ts`)

- Loaded only after the folder is trusted (§10).
- **Discovery.** Walk from the git root (or cwd when there is no git) down to cwd. In each folder take `AGENTS.md`, else `CLAUDE.md`.
- **Gate.** Each file passes `deny` and a `confine` check whose boundary is `realpath(git root)` (cwd when there is no git), so instructions from a parent folder of the same repo can load. Symlinks must resolve inside that boundary. Files over 512 KiB are skipped. This wider boundary applies to the instruction loader only; tools stay confined to cwd.
- **Cap.** `min(32 KiB, 0.10 × W × 4 chars)`, or 8 KiB when W is unknown. A file over the cap is cut, with a note.
- **Processing.** Text passes `stripTerminal` and redaction.
- **Header.** Shows `Instrucciones: AGENTS.md (2,1 KB)`.
- **`/init`** is a normal turn asking the model to write AGENTS.md. Write permission applies.

### 6.3 Context budget

**W (the window), in order of preference:**

| Source | When |
|---|---|
| `num_ctx` sent by the native adapter, confirmed by `/api/ps` after the first answer | local |
| `/api/ps` `context_length` | local via `/v1` (adapter disabled for diagnosis) |
| Minimum sourced catalog `context` over the route's ready candidates | cloud. Today none exist (R5), so W is unknown. |
| Unknown | soft budget of 32k tokens, no automatic summary, shown as `ctx ?` |

- **Reserve and limit.** `R = clamp(0.25 W, 1,024, 8,192)` and `L = W − R`.
- **Estimate.** Characters ÷ 4 over the system prompt, tool schemas and history, calibrated per provider by the observed `usage.prompt_tokens` ratio. Always shown with `~`.

**Before every request:**
1. **Estimate > 0.8 L:** tool results older than the last 3 become `[omitted to save space — call read_file again if you need it]`. Reasoning is never resent.
2. **Still > L:** drop the oldest whole turns, keeping the first user message and the last 2 turns. An assistant `tool_calls` message is never separated from its tool results. Show: `Se olvidaron N mensajes antiguos para caber en el contexto`.
3. **One message alone > L:** do not send. Suggest `/compactar` or a model with a bigger window.

**`/compactar`** sends one request without tools, using the summary template:
- Objective; Requirements; Decisions; Work state; Next move; Relevant files (≤ 15); Important context.
- "Do not call tools. Preserve exact file paths."

**Automatic summary.** Only when W is known and the estimate is > 0.7 L after pruning. At most once per turn; disabled for the session after 3 failures in a row.

**Silent truncation detector.** If `prompt_tokens < 0.6 × estimate` and `estimate > 0.8 W`, show:

> `El proveedor ha recortado la conversación sin avisar: el modelo no ha visto parte del contexto.`

Then prune harder before the next step.

**Context-overflow errors.** The gateway passes a 400/413 through (R4). If its body matches `/context|too long|maximum.*tokens|exceed|413/i`, prune hard and retry once.

### 6.4 Guards (each judged by the extra requests it costs)

| Situation | Behaviour | Extra requests |
|---|---|---|
| Answer with no tool calls | Turn done; no nudge | 0 |
| Tools offered, none ran this turn, and the text has a code fence | Notice: `Este modelo no ha usado las herramientas: no se ha cambiado ningún archivo.` After 2 such turns from the same served model: offer `/modelo` | 0 |
| Tool-call markup in text (`<tool_call>`, `<\|tool_call\|>`, `{"name":"<known tool>","arguments"`) | Not executed. One-key option `reintentar con otro modelo`: bench that target for 2 min, then resend | 0–1 |
| Same tool + sorted-key JSON args 3 times in a turn | **Pause:** `El modelo repite lo mismo (3 veces). 1. Seguir 2. Parar 3. Decirle algo` | 0 |
| Same call fails with the same error twice | Tool result says: `This exact call already failed twice; change approach.` | 0 |
| Malformed or invalid arguments | Error + schema to the model. 3 in a row stops the turn and names the served provider and model | 0 |
| Empty answer (no text, no calls), `finish=tool_calls` with no calls, or a reasoning-only `length` stop | Bench that target 2 min (`"empty"`) through `gateway.cooldowns`, retry once, then an error naming the provider | 1 |
| `finish_reason:"length"` with tool calls | **Never run** them. Each id gets: `cut off by the length limit; not run; write smaller pieces (write_file append=true or edit_file)` | 0 |
| Stream broke after the first byte (no `finish`) | Drop partial calls, keep partial text marked `(cortado)`, bench 2 min, retry once | 1 |
| No SSE event for 90 s (cloud) or 300 s (local) after headers | Abort; `cooldowns.bench(modelKey(p,m), 10 min, "timeout")` on the tracked target; retry once. Needed because nothing upstream enforces a deadline after the first byte (R4) | 1 |
| Step cap: **30** requests per user turn (`/ajustes`) | Stop locally with **no extra request**. Print a local summary of files changed and commands run, plus `Paré tras 30 pasos para no gastar tu cupo; escribe «sigue» para continuar.` | 0 |
| Duplicate or missing ids | Ids are canonicalised on receipt, so this is impossible in history | 0 |

### 6.5 Provider-neutral history (`history.ts`)

**Stored entries:**
- `{role:"user", text}`
- `{role:"assistant", text, toolCalls:[{id, name, args}], origin:{provider, model, served}, vendor?: {reasoning_details?, extra_content?}}`
- `{role:"tool", callId, name, content}`

**Serialized:**
- assistant: `{role:"assistant", content: text || null, tool_calls, freevibe_origin, ...vendor}`;
- tool: `{role:"tool", tool_call_id, content}`.

The interceptor strips `freevibe_origin` and echoes vendor fields only to the same provider (§2.2). `reasoning` and `reasoning_content` are never stored.

### 6.6 Cancel

**Esc during a turn** (also Ctrl+C):
1. Abort the fetch. The gateway sees `client_gone`, which benches nothing.
2. Kill the command's process tree.
3. Give every pending call id a tool result: `interrupted by the user`.
4. Keep the partial text with `(interrumpido)`.
5. Never run partially streamed calls.

**Idle:** Ctrl+C clears the input; a second Ctrl+C within 1.5 s exits; Ctrl+D on an empty input exits.

### 6.7 Errors and quota exhaustion mid-task

**`429 all_providers_rate_limited`** (with `retry-after` and `attempts[]`, R4):
- **Wait ≤ 120 s:** count down in the live region, then resend the same request. Esc cancels.
- **Longer:** the turn pauses with history intact and the quota card opens (§7.6):
  1. **Esperar hasta HH:MM y seguir solo.**
  2. **Añadir otra IA gratis ahora (/claves).** Suspend mode, then a gateway restart, then the turn resumes.
  3. **Seguir con tu modelo local.** Only if a tools-capable Ollama model exists.
  4. **Parar aquí.**

**`502 all_providers_failed`:** list the sanitized `attempts[]` as `proveedor: motivo`, plus a next step (`revisa tu cuenta` for auth, `/modelo` otherwise).

**`503 no_providers`:** `Ningún proveedor de este modelo está listo: /setup o /local.`

**Network error to our own gateway** (should not happen): restart it once (§2.5) and retry.

**Near-quota warning.** Once per window, when the own count reaches 80% of a Y that is allowed as a fraction (§8.4):

> `Kilo: 160/200 en la última hora* — compartido con tu red.`

**Provider switch.** When the served provider changes between steps, a dim line:

> `↪ ahora responde groq › openai/gpt-oss-120b (antes kilo) · privacidad sin confirmar`

It is highlighted if the privacy class gets worse (`no` → `yes`/`unknown`/`opt-out`).

### 6.8 Models without tool support

- **Local.** If `/api/show` capabilities lack `tools`, the model is left out of the agent routes. Picking it explicitly with `/modelo` enters **chat-only mode**:
  - no tools are sent;
  - the footer shows `solo chat`;
  - a one-time note: `Este modelo no sabe usar herramientas: puedo responder, pero no tocar archivos. /modelo para cambiar.`
- **Cloud.**
  - A provider that rejects `tools` with a 400 falls over to the next one (R4).
  - One that silently ignores tools is caught by the §6.4 guard.
  - Untagged models are last in the agent routes (§2.3).
- **No text-protocol fallback in v1.**

### 6.9 Thinking and sampling

- **Local:** `think:false` by default (`/pensar` toggles it). Supported by one measured run in Robust; gated by the end-to-end runs (§12.4).
- **Cloud:** no reasoning or temperature parameters. They would reach whichever provider answers.
- **Temperature:** omitted, so each provider uses its default (unverified). The end-to-end runs compare omitting it against 0.2.

## 7. Terminal interface

### 7.1 Engine

```ts
interface Screen {
  readonly kind: "rich" | "line";
  start(): void;                               // raw mode, bracketed paste on (rich)
  stop(): void;                                // ALWAYS restores: paste off, raw off, cursor on
  commit(lines: readonly SafeText[]): void;    // printed once into native scrollback
  setLive(state: LiveState): void;             // streaming block, spinner, footer (rich: redrawn)
  readInput(opts: InputOptions): Promise<InputResult>;     // editor; Enter / Esc / Ctrl+C / Ctrl+D
  choose<T>(prompt: ChoicePrompt<T>): Promise<T>;           // permissions, quota card, pickers
  readLine(prompt: SafeText, opts?: { secret?: boolean }): Promise<string | undefined>;
  suspend(): Promise<void>;                    // hand the terminal to classic CLI flows
  resume(): void;
  onInterrupt(handler: () => void): () => void;
}
```

**Rich mode** (`rich-screen.ts` on the engine):
- **Layout.** Append-only scrollback plus one live region. The live region holds, top to bottom:
  - the streaming paragraph (at most 6 rows; overflow is committed upward a line at a time);
  - the spinner or status line;
  - a popup (at most 8 rows);
  - the editor (1–8 rows);
  - the 2-line footer.
- **Redraw.**
  - Wrapped in CSI `?2026h/l` (synchronized output), at most 30 per second.
  - Move up by the rows last drawn, erase with `\x1b[J`, draw.
  - Every live line is pre-wrapped to `columns − 1` cells by `width.ts`.
- **Resize.** Debounced 100 ms. Erase using the old lines' row count **recomputed at the new width**, then redraw. Ctrl+L does a full clear (`\x1b[2J\x1b[H`) and redraws the live region; scrollback is kept.
- **No alternate screen**, so native scroll, search and copy keep working.

**Line mode** (`line-screen.ts`):
- Sequential printing; no cursor movement except a one-line spinner (`\r\x1b[2K`) when stdout is a TTY and `TERM` is not `dumb`.
- Choices are numbered questions.
- The status line is reprinted before every prompt.
- Input uses `readline` with `escapeCodeTimeout: 50` and shared history.

**When line mode is used:**
- `--plain`, `TERM=dumb`, `FREEVIBE_TUI=plain`, or `app.json ui:"plain"`;
- `setRawMode` unavailable;
- win32 without `WT_SESSION`, with `TERM_PROGRAM` not `vscode`, and with no `ConEmuANSI=ON` (classic conhost);
- mintty without ConPTY (`stdin.isTTY` false).

`/ajustes` can force either mode.

**Non-TTY** (or `CI` set): `freevibe` prints today's home summary plus `Abre una terminal para usar la app (o usa: freevibe -p "tarea")` and exits 0.

**Glyphs.** Only `✓ ✗ ! › ● ○ ↪ │ ─ ╭ ╮ ╰ ╯` and Braille spinner frames. ASCII fallbacks are used in line mode on win32 or with `FREEVIBE_ASCII=1`. No `⚠` or emoji, because their width is ambiguous.

### 7.2 Main screen (rich, about 90 columns, es)

```
 ▍freevibe 0.2.0 — IA gratis para programar
   Carpeta  ~/proyectos/panaderia (git)          Modo  Preguntar (⇧Tab cambia)
   Modelo   automático → listos: Kilo (sin clave) · local: qwen3.5 (16k)
   Instrucciones: AGENTS.md (2,1 KB)
   /ayuda comandos · /claves más IA gratis · /uso consumo · Esc para · Ctrl+C ×2 sale

 › añade tests para slugify y arregla lo que falle

 ● kilo › reflection/beam-contributor                         ! puede entrenar con tus datos
   ○ Ver carpeta  .                                                       ✓ 6 elementos
   ○ Leer  slugify.js                                                     ✓ 18 líneas
   ● Editar  slugify.js  (+3 −1)                                          ✓ aprobado
     │ 11 -  return s.replace(/[^a-z0-9]+/g, "-");
     │ 11 +  return s.normalize("NFD")
     │ 12 +    .replace(/[̀-ͯ]/g, "")
     │ 13 +    .replace(/[^a-z0-9]+/g, "-");
   ● Ejecutar  node --test                                ✓ salida 0 · 0,4 s · aprobado
     │ ℹ pass 5 · ℹ fail 0
   He añadido 5 casos en slugify.test.js y corregido los acentos en slugify.js.
   Pruébalo con `node --test`.

 ✓ Hecho · 5 peticiones (kilo ×5) · 2 archivos (+31 −1) · 9,8 s
╭──────────────────────────────────────────────────────────────────────────────────────╮
│ › Pide algo… (/ comandos · @ archivos · ! comando)                                   │
╰──────────────────────────────────────────────────────────────────────────────────────╯
  kilo › reflection/beam-contributor · ! puede entrenar · ctx ? (~3,1k) · turno: 5 pet.
  kilo 41/200 última hora* · Preguntar · Esc interrumpe · /uso · /ayuda
```

While waiting, the line above the box shows `⠼ esperando a kilo › kilo-auto/free · 3 s · Esc para parar`. On a fallback it shows `↪ gemini: límite (429) → probando groq › openai/gpt-oss-120b`. Model text never appears in the spinner line.

### 7.3 First-run card (zero keys)

```
 ▍¿Trabajamos en esta carpeta?
   ~/proyectos/panaderia
   freevibe leerá archivos de aquí y te pedirá permiso antes de cambiar nada o ejecutar comandos.

   Ya puedes empezar gratis: sin claves responde Kilo (200 peticiones por hora,
   compartidas con todos los de tu red; cada paso del agente es 1 petición).
   ! Kilo gratis puede guardar y usar lo que envías, incluido el código que lea.
     No lo uses con datos de clientes. Privado: /local (en tu ordenador).
   Más IA gratis y más cupo: /claves (Gemini, Groq… unos 2 min) · Tu consumo: /uso

   › 1. Sí, trabajar aquí      2. No, salir
```

### 7.4 Permission prompts

```
╭─ Cambiar archivo ────────────────────────────────────────────────────────────────╮
│ styles.css   +3 −1                         lo pide: kilo › reflection/beam-contr… │
│   12   .hero {                                                                    │
│   13 −   color: #333;                                                             │
│   13 +   color: var(--texto);                                                     │
│   14 +   padding: 2rem;                                                           │
│   15 +   text-align: center;                                                      │
│   16   }                                                                          │
│ ¿Aplicar este cambio?                                                             │
│ › 1. Sí                                                                           │
│   2. Sí, y no volver a preguntar por cambios de archivos en esta sesión           │
│   3. No, y explicarle qué hacer distinto                                          │
│ 1-3 o ↑↓ Enter · Esc = No · d = ver el cambio completo                            │
╰───────────────────────────────────────────────────────────────────────────────────╯

╭─ Ejecutar comando ───────────────────────────────────────────────────────────────╮
│ npm test                                                                          │
│ en ~/proyectos/panaderia · bash · máximo 2 min                                    │
│ El modelo dice: «ejecuto los tests para comprobar el cambio»                      │
│ Ejecuta código del proyecto, que el modelo puede cambiar.                         │
│ › 1. Sí                                                                           │
│   2. Sí, y no volver a preguntar por «npm test» en esta sesión                    │
│   3. No, y explicarle qué hacer distinto                                          │
╰───────────────────────────────────────────────────────────────────────────────────╯

╭─ Ejecutar comando · ✗ PELIGROSO ─────────────────────────────────────────────────╮
│ rm -rf dist && git reset --hard                                                   │
│ ✗ Borra archivos sin papelera (rm -rf)                                            │
│ ✗ Descarta tus cambios de git (git reset --hard)                                  │
│ Esta orden no se puede permitir para toda la sesión.                              │
│ › 1. No (recomendado)                                                             │
│   2. Sí, solo esta vez                                                            │
│   3. No, y explicarle qué hacer distinto                                          │
╰───────────────────────────────────────────────────────────────────────────────────╯
```

**Anti-spoofing:**
- The command is never truncated; it wraps. Over 40 rows, it is printed into scrollback first and the box says `comando largo: revísalo arriba`.
- The command, target path and "why" text pass `revealInvisible`. It shows `\r`, other C0/C1 controls, bidi controls (U+202A–202E, U+2066–2069, U+200E/F) and zero-width characters (U+200B–200D, U+FEFF) as `⟨U+202E⟩`. Any of these makes the box red and removes option 2.
- The diff is computed from the exact bytes that will be written.
- `d` prints the full diff into scrollback.

### 7.5 Streaming text, tool cards, diffs

- **Text.** `stripTerminal` runs before any styling; tabs become 2 spaces; redaction hold-back as in §4.6. Lines are committed on `\n`.
- **Markdown-lite:** bold headings, bullets, `**bold**`, `inline code` in cyan, and fenced code with a dim gutter (committed when the fence closes; no reflow, no highlighting). Links appear as `text (url)`; no OSC 8 from model output.
- **Reasoning.** While it streams, the spinner says `pensando…`. Afterwards one dim line: `pensó 1.353 caracteres`.
- **Answer tag** (`● provider › served model · privacy badge`). Printed before an assistant step whenever the provider or served model differs from the previous step.
- **Tool cards.** One line each: `○` read, `●` awaiting permission or running, `✓` done, `✗` failed, `!` declined.
  - Edits show a unified diff (3 lines of context, at most 20 lines, then `… 34 más (/diff)`).
  - Commands show the last 8 output lines while running, then collapse to `✓ salida 0 · 120 líneas · /salida`.
- **Turn summary:** `✓ Hecho · N peticiones (kilo ×4, groq ×1) · archivos (+N −M) · T s`.

### 7.6 Quota card

```
 ! Se acabó la IA gratis disponible ahora mismo para «automático».
   kilo     límite alcanzado (tu red también cuenta) · 64 tuyas en la última hora*
            freevibe reintenta a las 15:05 (Kilo no publica cuándo se reinicia)
   groq     sin clave
   Tu tarea está guardada: no se pierde nada.
   › 1. Esperar hasta las 15:05 y seguir solo
     2. Añadir otra IA gratis ahora (Groq o Gemini, unos 2 min)
     3. Seguir con tu modelo local (Ollama · qwen3.5)
     4. Parar aquí
```

### 7.7 `/uso` panel (es; under 100 columns each provider takes two lines)

```
 ▍Uso · jueves 4 dic · 10:42 (hora de tu ordenador)
   Proveedor    Estado                     Hoy*   Uso / límite              Reinicio
   Kilo         listo                      87     41/200 última hora*       ventana de 1 h, por red (IP), compartida;
                respondió: reflection/beam-contributor                      Kilo no publica si es fija o móvil
   Groq         listo · en vivo 10:40      12     412/1.000 pet./día        se rellena en 2 h 59 min (cabecera)
                                                  (en vivo: incluye otras apps)
   Gemini       en pausa hasta 11:05 (429) 58     sin cifra publicada       día nuevo 09:00 (medianoche en California)
   OpenRouter   sin clave                  —      —                         /claves openrouter
   Cloudflare   sin clave                  —      10.000 neuronas/día       01:00 (00:00 UTC)
   Ollama       listo · qwen3.5 · 16k      23     ~41k tokens               sin límite · no sale de tu ordenador
   * Solo cuenta lo que pasa por freevibe (esta app y su gateway). Otras apps con la misma
     clave, cuenta o red también gastan. ~ = estimado · ? = desconocido
   Pueden entrenar con lo que envías: Kilo, Gemini, NVIDIA, Requesty (según el catálogo).
   ↑↓ detalle por modelo · r actualizar · Esc cerrar
```

Every row has a `Hoy*` column: freevibe's own requests since 00:00 local time, including failed and rate-limited attempts.

**Detail view** (Enter on a row), per model:
- ok / rate-limited / failed counts;
- tokens, or `≥N (3 respuestas sin dato)`;
- the last live observation time;
- the source URL of each limit.

### 7.8 Input editor (rich mode)

| Key | Action |
|---|---|
| Enter (`\r`) | send |
| Alt+Enter, Ctrl+J (`\n`), kitty CSI-u Shift+Enter (`\x1b[13;2u`), or a line ending in `\` | new line |
| Bracketed paste | inserted, never submitted. Over 20 lines shows `[pegado: N líneas]` (en `[pasted: N lines]`); the full text is sent |
| ↑/↓ on the first or last line | history (per project, redacted, 0600, last 200) |
| Tab | completes `/command` and `@path` (deny-listed files shown but not attachable) |
| Shift+Tab (`\x1b[Z`) | cycles mode |
| Esc (a chunk that is exactly `\x1b`) | interrupt the turn, or close a popup or panel |
| Ctrl+C | clear input; twice within 1.5 s exits |
| Ctrl+D on empty input | exit |
| Ctrl+A/E/W/U/K, Alt+←/→, Home/End | line editing |
| Ctrl+L | redraw |

- The decoder (`keys.ts`) parses CSI, SS3, CSI-u, bracketed paste and UTF-8 split across chunks. `\x1b` followed by `\x03` in one chunk produces Esc then Ctrl+C.
- **Line mode:**
  - bracketed paste buffers `line` events between paste-start and paste-end;
  - without bracketed paste, lines arriving less than 25 ms apart are merged and wait for an explicit Enter;
  - a trailing `\` continues the input on the next line.

### 7.9 Footer (always visible in rich mode; reprinted before each prompt in line mode; cut from the right)

**Line 1:**
- last answer `provider › served model`;
- privacy badge:

  | Catalog value | Badge (es) |
  |---|---|
  | `yes` | `! puede entrenar` |
  | `unknown` | `privacidad sin confirmar` |
  | `opt-out` | `entrena salvo que lo desactives` |
  | `no` | `no entrena (según su política)` |
  | local | `local` |
  | Ollama `:cloud` | `Ollama Cloud: sale de tu ordenador` |

- context: `ctx ~N% de 16k`, or `ctx ? (~9k)`;
- requests this turn.

**Line 2:**
- up to 3 meters for ready providers of the active route;
- mode; `solo chat` when relevant; `/uso`; `/ayuda`.

**Narrow-terminal drop order:** other meters, then context, then hints. The privacy badge and the answering provider are never dropped.

### 7.10 The one rule for the screen

`Screen.commit`, `setLive` and `choose` accept only `SafeText`, a branded string. It is produced only by:
- **`stripTerminal(text)`** for multi-line text. It removes whole CSI/OSC/DCS sequences, then every C0/C1 character except `\n` and `\t`, plus DEL, lone `\r`, and bidi controls. Used for model text, tool output, `!cmd` output, AGENTS.md previews and replayed sessions.
- **`safeLabel(text, max)`** for one bounded line. Used for provider and model names, file paths from the repo, catalog text and error snippets.
- **`revealInvisible(text)`** for permission prompts.
- **`ui(localized)`** for our own static `{en, es}` strings.

Strict TypeScript makes a raw string a compile error.

## 8. Usage

### 8.1 Catalog schema addition (`src/catalog/schema.ts`; every new field defaults, so existing files validate)

```ts
const quotaReset = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("calendar"), timeZone: z.enum(["UTC", "America/Los_Angeles"]) }), // midnight / 1st of month
  z.object({ kind: z.literal("rolling") }),
  z.object({ kind: z.literal("unspecified") }),
]);
export const quotaSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  unit: z.enum(["requests", "tokens", "input-tokens", "output-tokens", "neurons", "calls"]),
  limit: z.number().int().positive(),
  window: z.enum(["minute", "hour", "day", "month"]),
  reset: quotaReset,
  scope: z.enum(["key", "account", "organization", "project", "ip"]),   // not "key" ⇒ shared with other traffic
  counter: z.enum(["each-model", "shared"]),
  models: z.array(label).optional(),                                    // absent = all free models of the provider
  keyState: z.enum(["any", "without-key", "with-key"]).default("any"),  // e.g. Kilo anonymous
  condition: localizedSchema.optional(),                                // human-only condition ⇒ text, never a fraction
  basis: z.enum(["official-docs", "official-staff"]),
  sources: sourcesSchema,
  verifiedAt: isoDate,
  confidence: confidenceSchema,
}).refine((q) => q.basis !== "official-staff" || q.confidence !== "high");

// providerSchema additions
quotas: z.array(quotaSchema).default([]),
liveUsage: z.object({
  headers: z.enum(["groq-ratelimit", "openrouter-429"]).optional(),
  keyInfo: z.enum(["openrouter-key"]).optional(),
  errorBody: z.enum(["google-rpc", "zai-code", "cloudflare-code", "kilo"]).optional(),
}).default({}),
// providerModelSchema addition
cost: z.object({
  unit: z.literal("neurons"),
  perMillionInput: z.number().nonnegative(), perMillionOutput: z.number().nonnegative(),
  perMillionCachedInput: z.number().nonnegative().optional(),
  sources: sourcesSchema, verifiedAt: isoDate,
}).optional(),
```

**Pinning** (`pin.ts`): `liveUsage` always comes from the bundled catalog. It selects code paths, including one that sends the OpenRouter key to `/api/v1/key`. `quotas` and `cost` can be updated by `freevibe update`; they are display-only data with sources.

**First data**, with the research URLs:

| Provider | Quotas | Notes |
|---|---|---|
| Kilo | `free-per-hour`: 200 requests/hour, `ip`, `shared`, `unspecified`, `keyState:"without-key"`, official-docs, high | Text unchanged: signed-in remains "no published number" until re-verified |
| OpenRouter | 20/min official; 50/day as a `condition` (text) | `liveUsage {headers:"openrouter-429", keyInfo:"openrouter-key"}` |
| Groq | Per model: 30/min, 1,000/day, 8,000 tokens/min, 200,000 tokens/day; `rolling`; official-docs, **medium** (read via archive) | `liveUsage.headers:"groq-ratelimit"` |
| Cloudflare | 10,000 neurons/day, UTC calendar; 300/min | Per-model `cost` from the research table; `errorBody:"cloudflare-code"` |
| Cohere | 1,000 calls/month (month boundary `unspecified`); 20/min per model | – |
| Requesty | 200/day and 20/min, both with `condition` "organizaciones nuevas" | – |
| Gemini, NVIDIA, Z.ai | none | `errorBody: "google-rpc"` / – / `"zai-code"` |

### 8.2 Runtime usage state

**Storage.** `~/.freevibe/usage/<UTC-YYYY-MM-DD>.jsonl`, folder 0700, files 0600, kept 35 days.
- One line per event, under 1 KB.
- Appended through a serialized queue with `appendFile` (`O_APPEND`).
- The app and a 0.2 daemon both append; nothing is ever rewritten.

```ts
type UsageEvent =
 | { v: 1; k: "req"; t: number; src: "app" | "daemon"; p: string; m: string;
     o: "ok" | "rate_limited" | "failed"; pt?: number; ct?: number }          // written by UsageStore.record
 | { v: 1; k: "tok"; t: number; p: string; m: string; served?: string; pt?: number; ct?: number }  // tap
 | { v: 1; k: "bench"; t: number; p: string; m?: string; until: number; reason: FailureKind;
     exhausted: boolean; resetsAt?: number }
 | { v: 1; k: "live"; t: number; p: string; m?: string; parser: string; unit: QuotaUnit;
     window: "minute" | "day"; limit?: number; remaining?: number; resetsAt?: number };
```

**`UsageStore` facade** (`src/gateway/usage.ts`). The constructor `new UsageStore(path, clock)` and the methods `load()`, `record()`, `today()`, `flush()` keep their signatures, so `router.ts`, `server.ts`, `status.ts` and `tests/gateway.test.ts:198` are unchanged.
- **Path.** The event folder is `join(dirname(path), "usage")`; `path` (`usage.json`) is read as legacy only.
- **`record()`** updates memory and enqueues a `req` event. `src` comes from a module-level `setUsageSource("app")`, which `embedded.ts` calls before `startGateway`; the default is `"daemon"`. A constructor argument would not work, because `server.ts` constructs the store and is not edited.
- **`today()`** returns `UsageRow[]` for the local day, aggregated from memory (`req` events), in the same shape as today.
- **`flush()`** drains the append queue.
- **New methods:** `recordTokens`, `recordBench`, `recordLive`, `refresh()`, and `events(since)` for the meters.
- **`refresh()`** reads only the bytes appended since the last offset of each file. It runs every 10 s (unref timer) and when `/uso` opens.
- **Memory** keeps raw events for the last 48 h plus per-(UTC day, provider, model) aggregates for 35 days.
- **Legacy.** Today's rows from an old `usage.json` (written by 0.1 daemons) are added on `load()`/`refresh()` and shown with `~`. The new store never writes `usage.json`.
- **Undercount.** Requests from processes without the new store (old daemons) count only at day granularity. A record written by `freevibe test` is not counted (it bypasses the gateway); the footnote says so.

**Meters** (`meters.ts`, pure). Windows are computed from timestamps: rolling 60 s, rolling 60 min, local day, UTC day, Pacific day, last 30 UTC days.

**View** (`view.ts`, pure):

```ts
type Basis = "live" | "freevibe-only" | "estimate";
interface Meter {
  quotaId: string; unit: QuotaUnit; window: "minute" | "hour" | "day" | "month"; model?: string;
  used: number; usedBasis: Basis;
  limit?: number; limitBasis?: "live" | "catalog";      // absent ⇒ never render a fraction
  remaining?: number;                                   // live only
  counted: { from: number; to: number; kind: "calendar" | "rolling" };
  resetsAt?: number; resetBasis?: "header" | "body" | "catalog-calendar";
  observedAt?: number; sharedScope: boolean;
}
type ProviderState =
  | { kind: "ready" } | { kind: "no-key" } | { kind: "not-running" } | { kind: "disabled" } | { kind: "no-local-model" }
  | { kind: "attention"; reason: "auth" | "balance" | "verification" | "paid-only" }
  | { kind: "resting"; until: number; reason: FailureKind; scope: "provider" | "model"; model?: string }
  | { kind: "exhausted"; quotaId?: string; resetsAt?: number };
interface ProviderUsage {
  provider: string; name: string; state: ProviderState;
  models: Array<{ model: string; state: ProviderState }>;
  meters: Meter[];
  today: { requests: number; ok: number; rateLimited: number; failed: number; tokens?: number; tokensUnknown: number };
  privacy: "yes" | "no" | "opt-out" | "unknown" | "local" | "leaves-machine";
  lastAnswer?: { requestedModel: string; servedModel?: string; at: number };
}
```

**State inputs:**
- `gateway.cooldowns.active()` — absolute `until`;
- `exhausted` bench events;
- readiness (`providerAvailability`; Ollama probe);
- the tap's last answer.

**Which number wins:**
1. A fresh live value observed after the last reset; dropped when its `resetsAt` passes.
2. The catalog quota with our own count.
3. Our own count alone.

**OpenRouter `/api/v1/key`.** Only with a key: polled at start, when `/uso` opens, after an OpenRouter 429, and at most every 5 minutes while in use. Only `free_model_daily_requests` and `is_free_tier` are kept. Never in model context.

### 8.3 What is shown where

| Place | Content |
|---|---|
| Answer tag (each step where provider or model changes) | `● provider › served model` + privacy badge |
| Spinner | provider and model being tried; fallback notices |
| Provider-switch line | §6.7 |
| Turn summary | requests per provider, files, time |
| Footer | last answer, privacy, context, requests this turn, up to 3 meters, mode |
| `/uso` | every provider: state, X or X/Y, window, reset in local time with the provider's rule, sources in detail, footnote |
| Welcome / first run | who answers, Kilo's 200/h per network, privacy warning |
| Quota card | §7.6 |

### 8.4 Honesty rules (each one a test in `tests/usage-view-honesty.test.ts`)

1. **A fraction X/Y appears only when Y is:**
   - live (header or key endpoint, not expired), or
   - a catalog quota with `basis:"official-docs"`, no `condition`, `keyState` matching the runtime key state, and confidence high or medium.

   X is our own count marked `*`, or the live value marked `en vivo HH:MM`. Kilo with a key shows the count alone plus text.
2. **"Quedan N" / "N left"** only from a live `remaining`. Never computed from our own count.
3. **`*` on every own count**, with the footnote always in `/uso` and `/ayuda uso`. Shared scopes are named (`compartido con tu red` for `ip`).
4. **Estimates** (tokens not reported, context %, Cloudflare neurons) carry `~` or `≈`. Unknown is `?` or `no publicado`, never 0.
5. **Every reset names its source:** `(cabecera)`, `(documentación: medianoche UTC)`, or `no publicado`. Times are shown in local time with the provider's rule alongside: `01:00 (00:00 UTC)`.
6. **"En pausa hasta"** (our cooldown) and **"agotado, vuelve"** (a known provider reset) are separate states and never mixed.
7. **Failed and rate-limited attempts count;** the provider saw them.
8. **The served model is shown,** not the requested alias.
9. **A limit is never inferred from our own 429s.** A Gemini `quota_value` from an error body is shown as `límite visto: N (08:12)`.

## 9. Slash commands

Spanish names are shown; English aliases always work. Every summary is an inline `{en, es}` pair. "Suspend" means: clear the live region, `Screen.suspend()` (listeners off, bracketed paste off — required, see R4 `askSecret` — raw mode off, cursor shown), run the existing CLI command, then resume, reload the runtime and restart the gateway if keys or config changed. Ctrl+C inside a wizard surfaces as `Error("cancelled")` or `AbortError` and is shown as `Cancelado`.

| Command (aliases) | Behaviour |
|---|---|
| `/ayuda` (`/help`, `/?`) | Commands grouped (Trabajo, IA gratis, Uso, Sesión, App), keys, modes, and what `*`, `~`, `?` mean. `/ayuda <cmd>` gives detail |
| `/setup` (`/inicio`) | Suspend → `setupCommand.run({args:[], flags:{}})` (provider wizard + Ollama detection) |
| `/claves` (`/keys`) | Native panel from `keyRows()` (masked, source env/file, state). `a` add → suspend `keysCommand.run({args:["add", id]})`. `x` remove → confirm → suspend `keysCommand.run({args:["remove", id]})`. Enter: details and signup URL (`o` opens with `openUrl`) |
| `/modelo` (`/model`) `[nombre]` | Picker: Automático (`freevibe/agent`, recommended), Rápido, Razonamiento, Privado, Solo local, then `provider/model` rows from ready providers (tools-tagged first; others marked `herramientas sin confirmar`). Each row shows privacy, key state and last latency. Saved per project in `app.json` |
| `/privado` (`/private`) | Switches to `freevibe/agent-private`: `Modo privado: tu modelo local y proveedores que no entrenan con tus datos (como Cloudflare, según la política de su plan gratis).` (no promise that nothing leaves the computer: the route includes cloud no-train providers; security recheck R-7) With no local model: offers `/local` |
| `/local` | Detects Ollama. Lists models with `tools` capability and memory fit (`recommendLocalModel`). Chosen model → `updateConfig({localModel})` → gateway restart. Shows the effective context. Option `contexto N` sets `localNumCtx` |
| `/pensar` (`/think`) | Local thinking on/off |
| `/uso` (`/usage`) | Panel §7.7; `r` refreshes (event log + OpenRouter `/key`) |
| `/estado` (`/status`) | Embedded gateway (private port, which routes, benches with absolute `until`), daemon on 4141 (version, running or not), folder, mode, shell, session id, loaded instructions |
| `/herramientas` (`/tools`) | Native catalog panel from `groupItems()` across `TOOL_GROUPS`. Enter on a tool: `/configurar <id>` if it has a configurator, else open its URL |
| `/configurar <tool>` (`/configure`, `/conectar`) | Suspend → `configureCommand.run` (after P0). With no argument: a picker. Afterwards: `Esta herramienta usa el gateway de fondo en el puerto 4141. ¿Arrancarlo ahora? (freevibe start)` → suspend `startCommand` |
| `/ide` (`/editor`) | Suspend → `ideCommand.run` |
| `/gateway` | Shows the daemon state. `/gateway iniciar` / `parar` → suspend `startCommand` / `stopCommand` |
| `/modo` (`/mode`) `[preguntar\|editar\|plan]` | Sets the permission mode |
| `/permisos` (`/permissions`) | Lists and revokes session grants; restates the command limit (§5.3) |
| `/ajustes` (`/settings`) | Default mode, step cap, local context, thinking, interface (rica/simple), Windows shell, reply language. Saved in `app.json` |
| `/contexto` (`/context`) | W and its source; estimate split (system, tools, history); pruned items |
| `/compactar` (`/compact`) | One summary request (§6.3); shows the estimate before and after |
| `/nuevo` (`/new`, `/clear`, `/limpiar`) | New session in the same folder; the old one stays resumable; mode is kept, grants are cleared |
| `/reanudar` (`/resume`) | Picker of this project's sessions (date, first prompt, request count) |
| `/deshacer` (`/undo`) | Restore the last agent turn's files from the journal after a confirm listing them. Asks before overwriting files changed since. `No deshace lo que hicieron los comandos.` Repeatable turn by turn |
| `/diff` (`/cambios`) | Files changed this session with `+/−`; Enter shows the diff |
| `/salida` (`/output`) | Full output of the last command (already redacted) |
| `/init` | One agent turn that writes AGENTS.md |
| `/probar` (`/test`) | Warns `gasta 1 petición por proveedor` → suspend `testCommand` |
| `/doctor` (`/revisar`) | Suspend → `doctorCommand` |
| `/actualizar` (`/update`) | Suspend → `updateCommand`, then gateway restart |
| `/idioma` (`/lang`) `es\|en` | `setLang` + `updateConfig({lang})`; the system prompt language follows from the next request |
| `/salir` (`/exit`, `/quit`) | Exit. If a command is running, asks first. Restores the terminal, kills children, closes the gateway (drains usage), flushes the session |
| `!<comando>` | The user's own command: no permission prompt, same runner (scrubbed env, timeout, kill). Output is shown, and added to context as a user note (redacted, capped) **only if** it passes the §5.3 path rules (no protected path, no glob/`$`/`~`). Otherwise: `No se envía al modelo porque puede contener secretos.` |
| `@ruta` in a message | Attaches file content (deny list, 50 KB cap) |

- An input starting with `/` whose first word is not a command but contains another `/` (a path) is sent as a message.
- **CLI flags** (S15 adds them to `cli.ts`):
  - `freevibe` / `freevibe app`;
  - `-c`/`--continue` (resume the last session here);
  - `-p`/`--prompt "<task>"`: headless, one turn. Writes and commands are refused unless `--allow-edits` / `--allow-command "<exact>"` are given. `--json` prints events. Exit codes: 0 ok, 3 actions refused, 4 quota exhausted;
  - `--plain`, `--model`, `--mode`, `--lang`.

## 10. First run and "no switching"

`freevibe` typed in a folder, with zero keys:

1. **Entry.** `cli.ts` sees no command, `isInteractive()` true and `CI` unset, and dynamic-imports `commands/app.js`. Otherwise it runs today's `homeCommand` plus the line from §7.1 and exits 0.
2. **Runtime.** `loadRuntime()` (creates `config.json` with its token if missing). The language comes from the existing detection.
3. **Embedded gateway** on port 0 with an ephemeral token. Kilo is available without a key (`keyOptional`). Ollama probing runs in the background, 1.5 s timeout.
4. **Folder guard.**
   - **`$HOME`** (where a beginner's terminal usually opens): a warning, not a refusal:
     ```
      Estás en tu carpeta personal: el agente podría leer y cambiar cualquier cosa de aquí.
      › 1. Crear una carpeta para el proyecto y trabajar allí   (pide un nombre, crea ~/proyectos/<nombre>)
        2. Seguir aquí de todos modos
        3. Salir
     ```
     Option 1 runs `mkdir -p`, then `process.chdir()`, then sets the root to the new folder, and prints `La próxima vez: cd ~/proyectos/<nombre> && freevibe`.
   - **A filesystem root, a system folder** (`/`, `/etc`, `/usr`, `C:\`, `C:\Windows`, `C:\Program Files`) **or anything inside `~/.freevibe`:** refused for agent work (chat only), with the same offer to create a project folder.
   - **cwd inside a git repo but not at its root:** hint `El agente solo verá esta subcarpeta.`
5. **First-run card** (§7.3). Trust and privacy are acknowledged with one key and saved in `app.json` (`trustedFolders[realpath]`, `privacyAck`).
   - If Ollama has a tools-capable model and `localModel` is unset, it adds: `Tienes qwen3.5 en tu ordenador: escribe /local para trabajar sin enviar nada fuera.`
   - `isFirstRun` now counts key-optional providers as ready, so the home screen stops calling a zero-key Kilo user "not set up".
6. **AGENTS.md** loads (after trust). The header is printed, and the input box has focus. **The first message works** on Kilo with no further step (R3 and the brief's spike).
7. **Everything stays inside the app.**

   | Need | Inside the app |
   |---|---|
   | Keys and setup | `/claves`, `/setup` |
   | Usage | footer, `/uso` |
   | Model | `/modelo`, `/privado`, `/local` |
   | Free-tools catalog | `/herramientas` |
   | Other tools | `/configurar`, `/ide`, `/gateway` |
   | Health | `/estado`, `/doctor` |
   | Catalog refresh | `/actualizar` |
   | Language | `/idioma` |

   The only thing that leaves the terminal is a provider's signup page, opened by `openUrl` (http(s) only, no shell).

**Remaining gap:** dev servers. The model is told to give the user the command, and v1 has no background processes.

## 11. Security review

| # | Threat | Mitigation | Residual |
|---|---|---|---|
| T1 | Prompt injection (repo files, AGENTS.md, tool output) asks for harmful commands | Every non-trivial command asks; exact-string grants; compound, amber and red never granted; red defaults to No; folder trust before AGENTS.md; Plan mode | A user who approves anyway; stated in the interface |
| T2 | Secrets reaching the model through file tools | Deny list (case-insensitive, realpath, hard-link inode check, Windows ADS / trailing dot / reserved names); `.git/**` denied; no file-printing auto-runs; `grep`/`list_files` skip or mark denied files | Secrets in files we don't recognise (`config.prod.json`) |
| T3 | Secrets reaching the model through approved commands (`node -e "…readFileSync('.env')"`) | Commands naming protected paths are red; globs and expansions ask; child environment scrubbed; command output is redacted with the project's `.env*` values plus provider keys and tokens (§4.6); `!cmd` output withheld from the model when it touches protected paths | `.env` values under 12 characters or purely alphabetic; obfuscated reads; no OS sandbox. Stated plainly |
| T4 | Terminal escape injection (model text, tool output, repo file names, provider names, served model, catalog text, replayed sessions) | `SafeText`-only screen API with three sanitizers; served-model charset restricted; fuzz tests | Width misalignment only |
| T5 | Spoofed permission prompt (bidi, `\r`, zero-width, hidden tail) | `revealInvisible`, red box, no grant, never truncated, diff from the exact bytes, type-ahead flushed, 250 ms key guard | Unicode homoglyphs shown as they are |
| T6 | Path escape (symlink, junction, `..`, UNC, 8.3, case) | §4.4; nearest-ancestor realpath; re-check after mkdir; temp + rename; symlink targets refused | A local race between check and rename (needs a local attacker) |
| T7 | Local HTTP becomes code execution | No tool endpoint anywhere; the embedded gateway is loopback, on a random port, with an ephemeral token, and has the existing Host/Origin/token checks | none |
| T8 | Tampered catalog update | `liveUsage` pinned to bundled; parser ids are enums (no header names or regex from the network); quotas are display-only with sources; existing endpoint pinning stays | A wrong Y number, shown with its source |
| T9 | Keys inherited by children | Scrub catalog key names, `FREEVIBE_*`, and any variable equal to a known secret | Keys exported under unrelated names with values unknown to freevibe |
| T10 | Session, history and undo files leaking | `~/.freevibe` 0700, files 0600; sessions and history redacted before writing; undo originals are never denied files; retention 30 days (sessions) and 7 days (undo) | Same OS user |
| T11 | Quota drain (denial of wallet) | Step cap 30, repeat pause, no nudges, local summary at the cap, per-turn counter, near-quota warning, persisted exhausted benches | Kilo is per IP: an office shares 200/h |
| T12 | Privacy drift when the route falls back to a training provider | Per-step answer tag, footer badge, highlighted switch notice, `/privado`, first-run acknowledgment | The user has to read it |
| T13 | Secret split across stream chunks | Hold-back tail | – |
| T14 | PowerShell quirks | No auto-run on PowerShell; exact-string grants only, never for commands with `;`, a pipe, `$(`, `&`, `>` or `<`; `-EncodedCommand`; execution policy untouched | Approximate red-list matching (warnings only) |
| T15 | Orphaned processes | Process group / `taskkill /T` on Esc, timeout and exit; exit asks while a command runs | Grandchildren that call `setsid` or `start` |
| T16 | Supply chain | 0 new runtime dependencies; 1 pinned, pure-JS, dependency-free dev dependency | – |
| T17 | Terminal left broken | `Screen.stop()` on exit, SIGINT/SIGTERM/SIGHUP, `uncaughtException`, `unhandledRejection` | `kill -9` |

## 12. Testing and verification

### 12.1 Unit tests (vitest, all 3 OSes)

- **sanitize:** `stripTerminal` keeps `\n`/`\t` and removes CSI/OSC/DCS (including sequences split across calls), C1, DEL, lone `\r` and bidi. `safeLabel`, `revealInvisible`. A seeded fuzz loop asserts there is never `\x1b` or `\x9b` in the output.
- **confine / deny:** symlink in and out, `..`, absolute paths, a new file under a symlinked folder, a hard link to `keys.env`, `.ENV` and `.Env.Local` denied, `.env.example` allowed. win32-only (`skipIf`): ADS `a.txt:x`, `.env.`, `C:foo`, `CON`, UNC, 8.3.
- **secret-set:** `.env` value harvesting rules (`development` and `http://localhost:3000` not kept; `postgres://u:p4ss@…` credential kept), command set applied only to command output, patterns, the `[redacted]` write guard.
- **tools:**
  - coercion table;
  - edit cascade, CRLF/BOM round trip, multi-match error, "already applied", closest lines, `N: ` prefix retry;
  - ledger staleness;
  - `append`;
  - truncation per W;
  - `.gitignore` subset;
  - grep binary skip and worker timeout (`(a+)+$` on a long string);
  - Myers diff property test: applying the diff reproduces the target.
- **permissions:**
  - tokenizer table (quotes, escapes, every compound operator, `&&` chains, PowerShell);
  - auto-run negatives: `cat .env`, `cat .en?`, `git show HEAD:.env`, `git diff --no-index /dev/null .env`, `ls ~`, `ls $HOME` all **ask**;
  - PowerShell: exact-string grant works for `npm test`; `npm test; curl x` is compound and never granted;
  - amber and red lists;
  - exact-string grants;
  - mode × tool matrix.
- **exec:** env scrubbing; timeout; kill-tree (a child spawns a grandchild; both die); shell resolution with Git Bash absent (override).
- **client:**
  - SSE fixtures, including the **R3 Kilo capture** and the **R2 Ollama native stream** (committed as fixtures);
  - missing ids, reused index, arguments split mid-UTF-8;
  - `<think>` leak;
  - an error event after the first byte;
  - JSON re-wrapped as SSE;
  - the stall watchdog with fake timers.
- **interceptor:**
  - URL → provider mapping (including Cloudflare's account-id URL);
  - quirks (vendor fields echoed only to the same origin, `freevibe_origin` always stripped);
  - Ollama request and response mapping (NDJSON → SSE; `finish_reason:"tool_calls"` when `done_reason` says `"stop"`; usage);
  - tap (served model from header vs body; tokens for SSE only);
  - error-resets per parser with fixed clocks.
- **history / guards / context:**
  - id canonicalisation; every call answered on deny, abort and length;
  - prompt ≤ 4,500 characters;
  - pruning never splits a tool pair;
  - the truncation detector (fixture: `prompt_tokens` 45 against an estimate of ~15k).
- **usage:**
  - event-log append from two processes (2 × 1,000 events → 2,000 parseable lines, also on Windows);
  - offset-based `refresh`;
  - legacy `usage.json` merge;
  - `today()` shape unchanged;
  - meters across DST for UTC, Pacific and local days;
  - live expiry;
  - the 9 honesty rules;
  - Kilo `keyState`.
- **catalog:** quotas validate, old catalogs validate, `liveUsage` pinned against an update, refine rule.
- **routes:** tagged/local/untagged ordering; `@local` gated by capability and `:cloud`; the private route.

### 12.2 Integration (mock upstream; real embedded gateway)

Built from `startMockUpstream`, `testCatalog`, `testConfig({port:0})` and the interceptor, with a temp project and a `MockScreen`:

1. A scripted 3-step tool sequence that creates files.
2. alpha/beta alternate per step (ids from different providers stay valid; the answer tag changes).
3. 429 on every target mid-task: ≤ 120 s auto-resume, and > 120 s quota card; history intact.
4. A stream cut after the first byte: retry lands on the other target.
5. `length` with a cut-off `write_file`: not executed.
6. Malformed ×3 stops; identical ×3 pauses.
7. Context 400 on every target: hard prune, then retry once.
8. A text answer with code fences and no tools: notice shown, no file changed.
9. A runtime change (a new key written to the temp home) followed by `embedded.restart()`: cooldowns carried, the next request reaches the new provider. (The `/claves` path is covered in S15.)
10. A mock Ollama native server (NDJSON with tool calls) as the `local` provider.
11. The interceptor records `tok` and `served` for SSE; `bench` with `resetsAt` for a Cloudflare 3036 body; `live` for Groq headers.
12. `runHeadless()` against the mock (the `-p` flag itself is tested in S15): writes only with `allowEdits`; exit codes.
13. Interrupt kills `node -e "setInterval(()=>{},1e3)"` (assert the pid is gone).
14. A child printing a scrubbed variable gets nothing.
15. `/deshacer` restores the original bytes.
16. Suspend mode: `/claves` add with a fake prompter, then keys still reach the editor.

### 12.3 Interface tests

- **Render snapshots.** `@xterm/headless` at 40, 80 and 120 columns, es and en: welcome, first-run card, footer, three permission prompts, the quota card and the `/uso` panel. Resize mid-stream must leave no ghost rows.
- **Fake-TTY input tests** (`PassThrough` with `isTTY`, `columns` and a `setRawMode` stub):
  - key decoder table: `\r`, `\n`, `\x1b\r`, `\x1b[13;2u`, `\x1b[Z`, lone `\x1b`, `\x1b\x03`, paste with newlines, split UTF-8;
  - editor model;
  - permission key guard;
  - line-mode burst merge.
- **PTY smoke** (`scripts/pty-smoke.py`, Python stdlib `pty`; ubuntu and macOS CI), with a temp `FREEVIBE_HOME`, no network, and a test catalog injected through a **test-only** entry (`tests/e2e/pty-entry.mjs` importing `runApp` from `dist/`; shipped code has no env hook to swap endpoints). Checks:
  - first paint under 1 s;
  - `/uso`, `/idioma en`, `/salir` → exit 0;
  - `\x1b[?2004l` emitted on exit;
  - `stty -a` identical before and after;
  - lone Esc interrupts a mock turn within 200 ms;
  - a 50-line bracketed paste does not submit;
  - SIGWINCH redraw.
- **Non-TTY.** `node dist/cli.js </dev/null` exits 0 within 2 s and prints the home text.

### 12.4 Real end-to-end runs (`tests/e2e/live-agent.test.ts`, skipped unless `FREEVIBE_LIVE_E2E=1`; never in CI, because runner IPs share Kilo's per-IP quota)

The runs use `src/agent/headless.ts` with an auto-approve policy that exists only in test code.

| Task | Routes | Runs |
|---|---|---|
| A: the spike's slugify task (write code + node:test, run, fix) | Kilo zero-key `freevibe/agent`; local `freevibe/agent-local` (`qwen3.5:latest`, native adapter, 16k) with thinking off, then on | 3 each |
| B: add a feature to an existing ~300-line project and run its tests | same | 3 each |
| C: a task larger than 4,096 tokens on local with the adapter disabled (diagnostic flag) | local `/v1` | 1: the truncation detector must fire |

- **Recorded per run:** completed, turns, requests, malformed calls, markup leaks, answers without tools, wall time, served models, prompt tokens. Written to `docs/decisions.md` by S16.
- **Release gates:**
  - Kilo A and B succeed in at least 2 of 3 runs each; local A in 3 of 3;
  - 0 truncated calls executed;
  - thinking-off stays the default only if B's success rate with it is at least as good as with thinking on;
  - zero-key requests per A run ≤ 20.
- **With keys (owner):** one A run each through Gemini, Groq and NVIDIA (deprioritised route via `/modelo`). This settles §14 items 1–3.

### 12.5 Windows

- **CI** (`windows-latest`, Node 22/24) runs every unit and integration test, plus `tests/win-*.test.ts`:
  - path rules;
  - Git Bash resolution (present on GitHub runners, unverified);
  - PowerShell fallback through the override;
  - `-EncodedCommand` round trip with accents;
  - `taskkill /T`;
  - event-log append concurrency.

  No PTY on Windows.
- **Manual matrix before release:**
  - Terminals: Windows Terminal; conhost cmd and PowerShell (must auto-select line mode); VS Code terminal; Git Bash/mintty.
  - Node: 22.x and 24.
  - Checks: typing, ñ and accents, emoji width, multi-line paste, resize during streaming, Esc, Ctrl+C ×2, spinner glyphs, a permission prompt, `/claves` add (paste into `askSecret`), `/uso`, a Git Bash and a PowerShell `run_command`, Esc killing `npm run dev`.
- Plus macOS Terminal and iTerm, and one Linux terminal.

## 13. Implementation plan

**Precondition P0 (owner, not a slice).** Commit the in-flight Responses and configure work:
- `router.ts`, `server.ts`, `responses*.ts`, `configure.ts`, `ide.ts`, `src/configure/**`;
- `catalog/{tools,services,local-models}.json`;
- the untracked in-flight tests (`tests/{catalog-content,configure-*,ide,responses-*}.test.ts`, `tests/configure-helpers.ts`);
- `README*.md`, `docs/decisions.md`, `docs/research/`;
- **`dist/`, rebuilt from scratch with `pnpm build`** (it has modified and untracked generated files).

Run `pnpm check` green, and the CI dist check must be clean. No v1 slice edits any of those `src` files.

**Rules:**
- Strings stay inline as `{en, es}` in the file that uses them.
- Every slice ends with `pnpm typecheck && pnpm lint && pnpm test` green.
- Slices merge into the `feat/app` branch. S0 makes CI check `dist/` only for PRs into `main` and pushes to `main`. Only S16 rebuilds `dist/`.
- Existing test helpers (`tests/helpers/fixtures.ts`, `catalog-files.ts`) are imported, never edited.

| Slice | Owns (exclusive) | Depends on | Done when |
|---|---|---|---|
| **S0 Contracts and repo** (lead) | `src/agent/types.ts`, `src/usage/types.ts`, `src/tui/screen.ts`, `src/lib/safe-text.ts`, `src/lib/paths.ts`, `package.json` (version 0.2.0 + devDep `@xterm/headless@6.0.0`), `pnpm-lock.yaml`, `src/version.ts`, `.github/workflows/ci.yml` (dist check only on `main`; new smoke `node dist/cli.js </dev/null` with `shell: bash`; PTY step guarded by `hashFiles('scripts/pty-smoke.py')`), `tests/paths-app.test.ts` | P0 | Types compile; `version.test.ts` green; CI yml valid |
| **S1 Display safety** | `src/lib/sanitize.ts`, `tests/sanitize-display.test.ts` | S0 | §12.1 sanitize cases + fuzz |
| **S2 Confinement, deny, secrets** | `src/agent/fs/{confine,deny,secret-set}.ts`, `tests/agent-confine.test.ts`, `tests/agent-deny.test.ts`, `tests/agent-secret-set.test.ts`, `tests/helpers/temp-project.ts` | S0 | All path cases, including the win32 `skipIf` set |
| **S3 File tools, diff, undo** | `src/agent/tools/{coerce,truncate,ignore,glob,file-ledger,read-file,write-file,edit-file,edit-match,list-files,grep,grep-worker}.ts`, `src/agent/diff.ts`, `src/agent/undo.ts`, `tests/agent-tools-*.test.ts`, `tests/agent-diff.test.ts`, `tests/agent-undo.test.ts` | S2 | §4 complete |
| **S4 Commands and permissions** | `src/agent/exec/{shell,child-env,kill-tree,run}.ts`, `src/agent/tools/run-command.ts`, `src/agent/permissions/{tokenize,classify,policy,grants}.ts`, `tests/agent-exec-*.test.ts`, `tests/agent-permissions-*.test.ts`, `tests/win-exec.test.ts` | S2 | Tokenizer and auto-run negatives; kill-tree green on **windows-latest** first |
| **S5 Catalog quotas** | `src/catalog/{schema,pin}.ts`, `catalog/providers.json`, `catalog/meta.json`, `docs/catalog.md`, `docs/catalogo.md`, `tests/catalog-quotas.test.ts` | S0 | Data with sources; old catalogs validate; `docs.test.ts` and `catalog-content.test.ts` green |
| **S6 Usage event log and meters** | `src/gateway/usage.ts`, `src/usage/{event-log,meters,view,reset-time,live-parsers,openrouter-key}.ts`, `tests/usage-*.test.ts` | S0, S5 | Two-process append; legacy merge; `tests/gateway.test.ts` green **unedited**; honesty rules |
| **S7 Upstream interceptor** | `src/agent/gateway/{interceptor,tracker,tap,quirks,ollama-native,error-resets}.ts`, `tests/agent-interceptor-*.test.ts`, `tests/ollama-native.test.ts`, `tests/fixtures/{kilo-stream.sse,ollama-native-stream.ndjson}` | S6 | §12.1 interceptor cases; integration with `startGateway` + mock upstream |
| **S8 Transport** | `src/agent/client/{transport,loopback,sse,accumulate,think-split}.ts`, `tests/agent-client-*.test.ts` | S0 | All stream fixtures, mutex, watchdog |
| **S9 Context and prompt** | `src/agent/{context,prompt,instructions}.ts`, `tests/agent-context.test.ts`, `tests/agent-prompt.test.ts`, `tests/agent-instructions.test.ts` | S1, S2 | Budgets, pruning, detector, AGENTS.md discovery and caps, compact profile, prompt size |
| **S10 Sessions** | `src/agent/session-store.ts`, `tests/agent-sessions.test.ts` | S2 | JSONL 0600 round trip, redaction, retention; resume marks the ledger stale |
| **S11 Agent loop** | `src/agent/{loop,guards,history}.ts`, `src/agent/tools/index.ts`, `tests/agent-loop-*.test.ts`, `tests/helpers/agent-fixtures.ts` | S3, S4, S8, S9, S10 | §12.2 scenarios 1–8 with a mock transport |
| **S12 Embedded gateway, routes, headless** | `src/agent/gateway/{embedded,agent-routes,ollama-live}.ts`, `src/agent/headless.ts`, `tests/agent-embedded.test.ts`, `tests/agent-routes.test.ts`, `tests/e2e/live-agent.test.ts` | S7, S11 | §12.2 scenarios 9–15 (minus suspend). **Milestone M1:** the owner runs the live e2e (§12.4 A on Kilo and local) before any interface slice merges |
| **S13 Rich terminal engine** | `src/tui/{terminal,keys,width,wrap,live-region,editor,markdown,select-list,glyphs,theme}.ts`, `tests/tui-engine-*.test.ts`, `tests/helpers/fake-tty.ts` | S1 | Decoder table, editor model, headless-terminal frames, resize |
| **S14 Views and panels** | `src/app/views/{welcome,first-run,turn,tool-card,permission-prompt,footer,quota-card,usage-panel,model-picker,keys-panel,tools-panel,status-panel,help,format}.ts`, `tests/app-views-*.test.ts` | S1, S3 (diff), S6 (types) | es/en snapshots at 3 widths; honesty at render level |
| **S15 App shell and entry** | `src/app/{main,controller,suspend,trust,app-state,slash,input-history}.ts`, `src/app/commands/*.ts`, `src/tui/{line-screen,line-input,rich-screen,select-screen}.ts`, `src/commands/app.ts`, `src/cli.ts`, `src/commands/home.ts`, `tests/app-shell-*.test.ts`, `tests/cli-noarg.test.ts`, `tests/first-run.test.ts`, `tests/e2e/pty-entry.mjs` | S12, S13, S14 | Every §9 command; suspend test; non-TTY fallback; `-p`/`-c`; `isFirstRun` counts Kilo; lazy import keeps `--version` fast |
| **S16 Integration and docs** | `dist/**`, `README.md`, `README.es.md`, `RUN.md`, `SECURITY.md`, `docs/decisions.md`, `docs/{beginners-guide,guia-principiantes,best-practices,buenas-practicas}.md`, `scripts/pty-smoke.py` | all | `pnpm build` reproducible; CI green on all 6 jobs incl. PTY; `--version` 0.13–0.17 s; §12.4 gates recorded; Windows manual matrix recorded |

**Waves:**

| Wave | Slices |
|---|---|
| 0 | S0 |
| 1 | S1, S2, S5, S8 |
| 2 | S3, S4, S6, S9, S10, S13 |
| 3 | S7, S11, S14 |
| 4 | S12 (then milestone M1) |
| 5 | S15 |
| 6 | S16 |

**Ownership check.**
- Every path above appears in exactly one slice.
- Shared folders are split by file name: `src/agent/gateway/` between S7 and S12; `src/tui/` between S0 (`screen.ts`), S13 and S15; `src/agent/tools/` between S3, S4 (`run-command.ts`) and S11 (`index.ts`); `src/usage/` between S0 (`types.ts`) and S6.
- Test globs do not overlap: S14 owns `tests/app-views-*`, S15 owns `tests/app-shell-*`.
- `tests/helpers/` gains three new files, owned by S2, S11 and S13.
- No slice owns a file changed by P0.

## 14. Risks and open questions

**Risks:**
1. **Gemini thought signatures (unverified).** If `gemini-4-hydrogen` requires `extra_content` signatures on tool calls that came from other providers, every mixed-history request 400s on Gemini and falls over, spending an attempt and some quota. `quirks.ts` is the place to fix it; it needs a Gemini key to test. This is the top pre-release check.
2. **Streamed tool calls beyond Kilo and Ollama** are unverified. `LoopbackTransport` keeps a JSON path (`stream:false`), selectable per provider in `quirks.ts` if the e2e with keys shows broken deltas.
3. **Reasoning echo** for thinking models behind NVIDIA or OpenRouter, and the 9-character id rule for Mistral-family models, are unverified. Skipped attempts are visible in the spinner and footer, so 400s don't hide.
4. **The native Ollama adapter** is proven for one model with simple tool calls (R2). Multi-tool and parallel calls, and models other than qwen3.5, are unverified. Fallback: `/ajustes` → `ollama: /v1` (limited 4k profile, banner shown).
5. **Kilo** is 200 requests per hour **per IP**: SME offices behind one IP share it. A 30-step turn uses 15% of the hour. The step cap may need to drop for zero-key users after M1. The window type (rolling or fixed) and the signed-in limit are unverified.
6. **The in-house rich interface** is the largest code risk (Windows conhost and mintty, width tables, resize). Mitigations: line mode is auto-selected on classic conhost, `--plain` always works, and the vendored pi-tui editor is the escape hatch.
7. **The event log** reads up to 31 files for monthly windows. That is fine at expected volume. `O_APPEND` atomicity on Windows is unverified until S6's Windows test passes.
8. **Mixed versions.** A 0.1 daemon writes `usage.json`, so its traffic is counted only per day, with `~`.
9. **The interceptor only covers the app's embedded gateway.** External tools using the daemon do not get the Ollama native adapter, served-model capture or known resets until v1.1 moves them into `upstream.ts`/`router.ts` (after P0).
10. **Untagged models are deprioritised.** A user with only an NVIDIA key gets Kilo first. `/modelo` explains this and allows pinning.
11. **Thinking off by default and omitted temperature** rest on one run each; the §12.4 gates decide.
12. **Groq numbers** came from an archive (medium confidence). Live headers replace them after the first Groq answer.

**Open questions for the owner:**
1. **Background gateway.** Should the app also start the daemon on 4141 automatically when `/configurar` was used, so connected tools keep working after the app closes? Current design: offer it and ask.
2. **Privacy acknowledgment.** Is a one-key acknowledgment enough for Kilo's training risk with client data, or should zero-key use require typing `entendido`?
3. **Retention.** Sessions 30 days and undo 7 days, or keep until `/olvidar`?
4. **Dev servers.** v1.1 background jobs (`/procesos`), or a simple `/abrir index.html`?
5. **Windows shell for beginners without Git.** PowerShell fallback (this design), or offer to install Git for Windows from `/doctor`?
6. **Default mode in folders without git.** Should it be Plan, since `/deshacer` cannot undo commands?

## 15. Sandbox and unattended runs

§15 lives in [`sandbox.md`](sandbox.md) (this folder), Parts B–G, with the red-team log and the appendix. A13 and A14 above govern it. The S0 contract additions are in `src/agent/sandbox/types.ts` (Part C), and the slices are S17–S26 (Part D, re-waved by A14.3).
