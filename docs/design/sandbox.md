# freevibe sandbox and unattended runs: final design (A13 + §15)

Status: final design for the lead to paste into `agent-work/spec/agent-app.md`. Written 2026-12-04. Nothing here has been built.

**Base.** This design starts from the unattended design. It keeps that design's required executor, its S3 file tools rooted at a copy, its required `beforeRequest` with an honest overshoot bound, and its detached runner. From the security design it takes the lease, the grades, the dedicated VM, the probe suite (now P1–P14; P14 added in S17 round 2), `canonical()`, the flag and block tables, `ReviewedSelection` and the client hygiene. From the beginner design it takes the no-backend cards, the `stop.request` file, the `real-path-symlink` block, the "open before you select" rule and the protects / does-not-protect lines on every card. Every judge must-fix is closed; the trace table is at the end. **A red team then attacked this design; every finding is resolved in place, and the Red-team log at the end of this file maps each one to its fix and test.**

**Evidence labels.**
- `[ran here]` means it was run on this Mac (macOS, APFS, Colima 0.10.3, Node 25.8.2) in this session, in the spikes (`sandbox/spikes.md`), or by the red team (`scratchpad/sandbox-spikes/redteam/`) and re-run by the lead (`scratchpad/sandbox-spikes/verify2/`).
- `[read]` means it was read in source or docs, not run.
- `[S17]` means it is unmeasured and the S17 gate measures it before any unattended release.
- `[unverified]` means nobody has checked it and no slice is planned to check it before release.

**What was checked while writing this, all [ran here]:**
- **Contract compiles.** `s0-sandbox-types.ts` and the `types.ts` / `paths.ts` delta compile against the real `freevibe/src` with the S0 overlay. tsc 6.0.3 returns rc 0 both with the project tsconfig and with `--exactOptionalPropertyTypes`. Project eslint returns rc 0.
- **Every `@ts-expect-error` case fires** (9 of 9, Part C.5). Case 9 was also checked the other way: with its directive removed, tsc reports TS2741 (`[sandboxExecutorBrand]` missing).
- **The brand-cast eslint selector** flags all 5 cast forms (4 on `SandboxLease` / `ReviewedSelection`, 1 on `SandboxExecutor`) and flags neither `Promise<SandboxLease>` nor `Promise<SandboxExecutor>`.
- **The §13 ownership check** found 0 overlaps (Part D.4).
- **Red-team re-runs (lead, git 2.54.0, Node 25.8.2), in `verify2/`:**
  - A folder holding `HEAD`, `config` (`worktree = ..`, `fsmonitor = …`) and `objects/` and `refs/` ran the fsmonitor command on `git status` in that folder and in a subfolder. It also ran with **empty** `objects/` and `refs/` folders, and with **no** parent repository. `-c safe.bareRepository=explicit` stopped it.
  - The same plant spelled `head` and `CONFIG` also ran it (APFS is case-insensitive), so the names must be matched through `canonical()`.
  - A `HEAD` + `commondir` variant did not run it in the lead's construction. The filename block covers it anyway.
  - `fs.copyFileSync(…, COPYFILE_FICLONE)` of a 512 MiB file used 524,344 KB of disk; `COPYFILE_FICLONE_FORCE` threw `ENOSYS`; `cp -c` of the same file used about 0 KB.
  - `mdfind -onlyin` returned 0 items for the hidden folders `~/.colima` and `~/.cache`, and 518 `.md` files under a visible folder. Two folders on one Mac: S17 still checks the work root with a canary.
- **The CLI flags exist.** `colima start --help` lists `-V/--mount`, `--activate`, `--port-forwarder none`, `-i/--disk-image`, `--ssh-agent` and `--mount-type`. `docker create --help` lists every flag in §15.6. (S17 round 2) `--port-forwarder none` exists but does not stop Lima's forwarding on its own; §15.6 has the tested fix.
- **What lands in `.git` on APFS.** Writing `.GIT/x` landed in `.git`. `.gİt` (U+0130), `.g‌it` (ZWNJ) and fullwidth `．ｇｉｔ` each created a separate directory.
- **`canonical()` prototype.** It maps all 12 fixture rows as intended (§15.9.3).
- **Colima's cached VM image.** A 332,354,401-byte image is in `~/Library/Caches/colima/caches/`, and it is the image the default profile uses (`lima.yaml` `images:`).
- **The default profile mounts the home folder.** Its `lima.yaml` mounts `~` writable.
- **What is installed.** The Colima `default` profile is Stopped. `container` and `podman` are not installed. `/usr/bin/sandbox-exec` is present.
- **Man pages.** `caffeinate -s` "is valid only when system is running on AC power"; `-i` has no such condition. `cp -c` falls back to `copyfile(2)` (a full copy) when cloning is not possible. `ditto --clone` exists.

**Not re-run by the lead (red-team evidence only):** `.pnpmfile.cjs` running under `pnpm install --offline --ignore-scripts` (pnpm 10.33.2), a planted `.so` shadowing `mod.py` (Python 3.14.3), and the APFS sparse-file results. `binding.gyp` and `server.js` defaults are `[read]` in npm 11.11.1 source. Nothing here started Colima.

---

## Part A. Amendment A13 (paste under the A12 amendment)

- **A13. Sandbox and unattended runs (§15).**
  - The executor seam lands in S0 before S3 and S4: wave 0 contract, wave 2–5 duties.
    - **Overridden by A14 (owner, 2026-12-04): the sandbox ships in 0.1.0 and gates the launch.** The sandbox code is slices S17–S26 on `feat/app` (no separate branch): S17 is run by the lead during waves 1–4; S18–S25 in waves 7–10; S26 merges into S16 in the final wave.
  - The edits below apply now. "(when §15 ships)" now means "merged with S25 and the final docs slice", all before the 0.1.0 launch.

### A13.1 §5.1 "No yolo mode" (replace the sentence under the modes table)

> No yolo mode. Plan mode blocks commands too, because weak models edit files through the shell.
> **One exception, and only one (§15.4):** in a sandbox session whose executor holds an active lease of grade `auto`, commands run without a prompt **inside the copy**. No mode, setting, flag, file or key reaches that path. It is decided in `policy.ts` from `context.executor` alone, and it never applies to the host executor.

The modes table gains one footnote row:

| Action | Preguntar | Editar sin preguntar | Solo plan |
|---|---|---|---|
| In a sandbox session (§15.4) | edits in the copy: auto; commands: ask (grade `attended`) or auto (grade `auto`) | same | refused |

### A13.2 §5.3 once-per-session line (replace the quoted block)

Normal sessions keep the existing sentence until §15 ships. After that, they append the pointer:

> «Un comando aprobado se ejecuta con tus permisos y puede leer o cambiar cualquier cosa a la que tú tengas acceso. freevibe no aísla los comandos en este modo. Con /aislar se ejecutan en una copia.» (en: "An approved command runs with your permissions and can read or change anything you can. freevibe does not sandbox commands in this mode. With /sandbox they run on a copy.")

Until §15 ships, the sentence ends at «…no aísla los comandos.» exactly as today. Sandbox sessions show the per-tier sentence from §15.12.3 instead. Each one is a complete sentence, render-tested (Inv 7).

### A13.3 §5.4 Execution

- Add at the top: "`run.ts` is reached only through `src/agent/exec/host-executor.ts` (S4). `run-command.ts` and the `!cmd` handler call `context.executor.run()`. No other file imports `run.ts` (arch test, §15.15). `HostExecutor.run()` refuses, before spawning, any cwd whose realpath is inside `freevibeWorkRoot()` or `freevibePaths().sandboxes`: a copy written by an AI never meets a host shell."
- **Reads** (applies to S3): every file-content read by a tool opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`. It requires `fstat().isFile()` and compares dev/ino with the preceding `lstat`. On win32 it uses `lstat` before and after instead. This applies on the host too: a FIFO in a project no longer hangs `read_file`.

### A13.4 §6.1 System prompt

- The rule line "Commands run on the user's real computer and may need approval…" is taken from `executor.promptNote` when present (§15.13).
- The size test counts the longest note: 350 characters are reserved (`SANDBOX_PROMPT_RESERVE`) inside the 4,500.

### A13.5 §6.2 AGENTS.md

Add: "Discovery always starts from the **real** project (`session.projectRoot`), never from the sandbox copy, at session start and on resume. The secret set (§4.6) is built from the real project's `.env*` files too."

Add, for every session, sandbox or not: "**No git process finds the git root.** The git root (§4.4, §6.2, the §10 subfolder hint) and the §6.1 `git repo yes/no` line come from walking up from the folder with `lstat`, stopping at the first entry named `.git`. A git process run in a folder with a planted `config` executes `core.fsmonitor` (§15.9.2, [ran here]); `lstat` executes nothing."

### A13.6 §6.4 Guards

Add a row:

| Situation | Behaviour | Extra requests |
|---|---|---|
| Unattended run (§15.10) | The step cap equals the run's request cap. `beforeRequest` decides before every send. Repeats and stuck detection end the run instead of asking | 0 |

Add below the table: "**One send function.** Every upstream request goes through one function in `loop.ts`, which calls `host.beforeRequest` (when present) exactly once before it sends: the first send of a step, a resend after the §6.7 countdown, every retry in this table (empty answer, broken stream, stall, context overflow), the markup-leak retry on another model, and the auto summary. No other code path calls the transport."

### A13.7 §9 Slash commands and CLI (when §15 ships)

- **Commands.** Add four rows: `/aislar` (`/sandbox`), `/encargar` (`/delegate`), `/trabajos` (`/jobs`) and `/aplicar` (`/apply`), with the behaviour in §15.11.
- **`/deshacer`.** Add: "An `/aplicar` is one undo entry."
- **`-p` exit codes.** Replace the sentence with: "Exit codes: 0 ok, 1 unexpected error, 2 precondition (flags, folder, trust), 3 actions refused, 4 quota exhausted. With `--sandbox` (§15.11) also: 5 sandbox unavailable (nothing ran), 6 a run limit stopped it, 7 sandbox lost mid-run, 130 stopped by the user."
  - Codes 1 and 2 already match `src/cli.ts`, which returns 2 on usage errors and 1 on an uncaught error.
- **New CLI.** `freevibe -p "<task>" --sandbox [--detach] [--max-requests N] [--max-time 2h | --until HH:MM]` and `freevibe jobs list | status [id] | stop <id> | log <id> [--follow]`. `jobs run <id>` is internal and hidden.

### A13.8 §10 First run and folder guard

Add after item 4: "**Sandbox and unattended work refuse** (no warning, no "seguir aquí" option):
- `$HOME`;
- a filesystem root or system folder;
- anything inside `freevibeHome()` or `freevibeWorkRoot()`;
- any folder that contains either of them.

The reason is that the copy would include the home folder. Normal mode keeps today's warning."

Extend the existing refusal "anything inside `~/.freevibe`" to read: "anything inside `~/.freevibe` **or inside `freevibeWorkRoot()`** (`~/.freevibe-work`): refused for agent work in every mode (chat only)." A copy written by an AI is never opened as a normal project.

The §10.7 table gains a row "(when §15 ships) Isolated copy and unattended work: `/aislar`, `/encargar`, `/trabajos`, `/aplicar`".

### A13.9 §11 Security review

- **T1, T3 and T15 Residual.** Append: "In a sandbox session: §15.16".
- **T3 Mitigation.** Replace "no OS sandbox. Stated plainly" with "no OS sandbox in normal mode; optional isolated copy (§15). Stated plainly".
- **New rows.** Add T18–T35 from §15.16.

### A13.10 §12 Testing

- §12.1 gains the §15.15 invariant tests.
- §12.4 gains: "`tests/e2e/sandbox-live.test.ts` runs only with `FREEVIBE_SANDBOX_E2E=1`, a local engine and the pinned image present (`docker image inspect` succeeds); otherwise it skips. Never in CI."

### A13.11 §13 Implementation plan

Pre-launch duties for existing slices. **No new owner touches their files.**

| Slice | Adds (owns) | Duty in files it already owns | Done when (added) |
|---|---|---|---|
| S0 | `src/agent/sandbox/types.ts`, `tests/sandbox-contract.test.ts`, `tests/sandbox-arch.test.ts`, `tests/helpers/fake-sandbox-executor.ts` (the only test file allowed to mint a `SandboxExecutor`) | `src/agent/types.ts` and `src/lib/paths.ts` per Part C; `tests/paths-app.test.ts` asserts `sandboxes` is inside home and `freevibeWorkRoot()` is the sibling `<home>-work` | the contract test's 9 `@ts-expect-error` cases fire under `pnpm typecheck`; the arch test is green |
| S3 | – | hardened reads (A13.3) in `read-file`, `edit-file`, `grep`, `grep-worker`, `list-files`; `tests/agent-tools-read-hardening.test.ts` (FIFO, symlink swap, dev/ino change, and a planted **directory** symlink in the root: `grep` and `list_files` neither descend into it nor report its target) | a FIFO in the root makes `read_file` return an error in under 100 ms |
| S4 | `src/agent/exec/host-executor.ts`, `tests/agent-exec-host-executor.test.ts`, `tests/agent-permissions-sandbox.test.ts` | `run-command.ts` calls `context.executor.run()`; `policy.ts` implements §15.4 with the S0 fake `SandboxExecutor`; `HostExecutor.run()` refuses a cwd inside `freevibeWorkRoot()` or `freevibePaths().sandboxes` (A13.3) | §15.4 table green; host parity: the existing exec tests pass through `HostExecutor`; a cwd under the work root is refused with 0 spawns |
| S9 | – | `prompt.ts` uses `executor.promptNote`; `agent-prompt.test.ts` checks 4,500 with the 350-character reserve; `instructions.ts` takes the project root explicitly; the git root and `git repo yes/no` come from an `lstat` walk for `.git`, never a git process (A13.5) | prompt size green with the reserve; `agent-instructions.test.ts`: a folder with a planted `HEAD` + `config` (fsmonitor) is not reported as a repo and a spawn spy records 0 calls |
| S11 | `tests/agent-loop-gate.test.ts` | `loop.ts` builds one `ToolContext` per session from the session executor and never swaps it; **one send function** calls `beforeRequest` once before every upstream send, retries and summaries included (A13.6); honours allow / wait / stop; takes `stepCap`; loads AGENTS.md and the secret set from `projectRoot`; **in a sandbox session, runs a file tool (`read_file`, `list_files`, `grep`, `write_file`, `edit_file`) only while `executor.quiescent()` is true**, otherwise it returns the refusal `The sandbox is not idle; nothing was read or written.` | gate test: stop ends the turn with `stoppedBy` = reason and 0 extra sends; wait emits `waiting` and is abortable; a file tool with a fake non-quiescent executor is refused and touches no file; each §6.4 retry path, the countdown resend, the markup-leak retry and the summary call `beforeRequest` exactly once; a mock that answers 429 with `retry-after: 1` forever stops at `maxAttempts + 4` attempts |
| S12 | – | `headless.ts` takes a `HostExecutor` (typed) and builds a `HostToolContext`; it has no sandbox path | typecheck |
| S14 | – | `turn.ts` and `footer.ts` render the 3 new `Notice` variants and the 4 new `stoppedBy` values (Part C.1); `AgentEvent` `sandbox` is a no-op until S25 | typecheck (exhaustive switches) |
| S15 | – | `!cmd` goes through the session executor (`controller.ts`), never `run.ts`; the §10 folder guard refuses agent work inside `freevibeWorkRoot()` in every mode (A13.8) | arch test green; `tests/first-run.test.ts` gains the work-root refusal |

- Add the S17–S26 table, the waves 7–11 and the post-launch amend list from Part D.
- **Ownership check.** Add: "`src/agent/sandbox/` is split between S0 (`types.ts`), S17 (`gate.ts`) and S18–S22 by file name. `src/agent/unattended/` is split between S23 and S24. `src/app/sandbox/` is split between S22 (`review-view.ts`) and S25. `tests/helpers/` gains `fake-sandbox-executor.ts` (S0) and `fake-docker.ts` (S19)."

### A13.12 §14 Risks and open questions

- **Risk 13.** Unattended work depends on S17. If S17 fails, no platform gets unattended runs and the isolated copy stays attended-only.
- **Risk 14.** Colima behaviour changes, or `colima stop` deletes a docker context (seen for the default profile, spike B). The probe fails closed, and the version is recorded.
- **Risk 15.** No dependencies in the copy, so many projects can't run their tests there (§15.8). The dependency step (S28) is later work.
- **Risk 16.** The review blocks and flags many file types (§15.9.2). Some legitimate AI work (a `.pnpmfile.cjs`, a binary asset, a nested git fixture) can't be applied from the review and must be recreated by hand from the read-only view. Over-blocking is the chosen failure direction.
- **Risk 17.** Intel Macs get no isolated copy in v1: the image pin and the rootfs hash exist for arm64 only (§15.6), and no Intel Mac is available to measure.
- **Open question 6 (decided by the lead).** Unreviewed copies are kept 30 days, the same as sessions (A6), with the welcome-header notice (§15.5 retention); `/trabajos` → `x` discards one sooner. Keeping them until the user discards would let forgotten copies fill the disk.
- **Open question 7.** May freevibe run `brew install colima docker` itself, after an explicit yes (proposed, §15.12.6)? The alternative is to show the guide only.
- **Open question 8.** May an unattended run ever use a provider that can charge money (`billing` `possible` or `unknown`, §15.10.2), after the user ticks «puede cobrar si tu cuenta tiene facturación»? Proposed: yes, opt-in per run, default off. The alternative is never.
---

## Part B. §15 Sandbox and unattended runs (new spec section)

### 15.1 Scope and names

- **Isolated copy** (es `copia aislada`, command `/aislar`). The AI works on a copy of the project. Commands run in a container with no internet. The real project changes only when the user reviews and applies (`/aplicar`).
- **Unattended run** (es `trabajo`, command `/encargar`). The AI works alone on a copy, within limits the user sets. It keeps running after the terminal closes. It is available only on grade `auto` (§15.2): macOS with freevibe's own Colima VM, after S17.
- **On the host, always:**
  - the agent loop, the embedded gateway, the interceptor and the event log;
  - provider keys, `~/.freevibe`, the session store and the undo journal;
  - the file tools, which work on the copy's host path;
  - review and apply.
- **In the container, only:** tool execution (`run_command`, `!cmd`).
- **Consequence stated everywhere:** the file tools write the copy from the host with the user's permissions (confined to the copy by S2 and `safe-fs`), and the AI itself is a cloud service. Only commands are in the VM.
- **Naming rules (Inv 7).**
  - Containers are "isolation", never "virtualization", unless the tier is a VM.
  - Isolation does not make a cloud AI private: what the AI reads from the copy still goes to its provider (copy.md rules).
  - "No internet" is said of **commands** only («comandos sin internet»), never of the AI or of freevibe.
  - No string promises that nothing can happen.

### 15.2 Tiers and grades

| Tier | Backend (v1) | What sees what | Grade | Platforms |
|---|---|---|---|---|
| `vm-dedicated` | Colima profile `freevibe`, created by freevibe with `-V <workRoot>:w` | the VM mounts only `freevibeWorkRoot()` (P2), which holds only the copies in use (finished ones are parked outside it, §15.5); containers see only their copy and a read-only nonce folder. The VM itself has a network (NAT; with its rules lifted it reaches the host's loopback services [ran here: S17 13]; (S17 round 2) its rules allow nothing outside the C8 pull, and the pull allows only DNS to fixed resolvers and public `:443`) that the containers don't | `auto`, only if `UNATTENDED_GATE_PASSED` (S17), the Mac is arm64 and every probe item passes | macOS (Apple silicon) |
| `container-shared-vm` | Colima `default`, Docker Desktop, OrbStack, Rancher Desktop | the VM can see your home folder (Colima default: `lima.yaml` mounts `~` writable [ran here]; the others are unmeasured and are treated the same) | `attended` | macOS; Windows (Docker Desktop, "sin verificar") |
| `container-host-kernel` | Docker Engine, rootful or rootless | containers share the host kernel | `attended`, "sin verificar" | Linux |

**What each grade allows:**

| Grade | Edits in the copy | Commands in the copy | `/encargar`, `-p --sandbox` unattended |
|---|---|---|---|
| `auto` | auto | auto | yes |
| `attended` | auto | ask (§5.2; amber and red never granted) | no (exit 3 for headless commands that need approval) |
| refused | – | – | – |

**Detection order (macOS).** The first healthy candidate wins. `/estado` lists every candidate and why it was skipped.
1. The `freevibe` Colima profile, if it exists. freevibe starts it on demand (cold start about 14 s, the default VM's figure from spike B; the freevibe profile's own time is [S17]).
2. A local engine that is already running: Colima `default`, Docker Desktop, OrbStack or Rancher. These are `container-shared-vm`.
3. An installed engine that is stopped. Card C7 asks before starting it. freevibe never stops an engine it did not start.
4. Nothing usable. Cards in §15.12.6.

**Intel Macs** stop before step 1 with `unsupported-arch`: the image pin and rootfs hash (§15.6) exist for arm64 only, so every tier would fail P4 anyway.

Linux and Windows have one candidate each (Docker Engine; Docker Desktop with WSL2). Both are labelled "sin verificar".

**Later tiers, not in v1:**
- Seatbelt (`process`, attended only, S27).
- Apple `container` (S29).
- podman and `sbx` (S29).

None of them can mint grade `auto` until it has its own gate.

### 15.3 Process model and the executor seam

- **One executor per session, fixed for the session.**
  - `ToolContext` is `HostToolContext | SandboxToolContext`, and `executor` is required (Part C).
  - `context.root === context.executor.root` is asserted when the context is built.
  - `/aislar` and `/aislar no` start a new session. The card says so.
- **`createSandboxExecutor()` (S21) throws** if the copy root equals the real project, contains it, or is inside it. It also throws if the copy root is not under `freevibeWorkRoot()`. A parked copy (§15.5) is moved back under `freevibeWorkRoot()` before an executor is built on it.
- **`SandboxExecutor` is branded** (Part C.4). Only `executor.ts` mints it, and only `tests/helpers/fake-sandbox-executor.ts` mints fakes, so an object that merely says `kind: "sandbox"` and runs on the host does not type-check as one (contract case 9).
- **The only host spawns.** Under `src/agent/**` and `src/app/**`, exactly two files import `node:child_process`:
  - `src/agent/exec/run.ts`, imported only by `host-executor.ts` (normal sessions);
  - `src/agent/sandbox/host-spawn.ts` (S19), used by every sandbox and unattended module.

  `host-spawn.ts` runs only the binaries below. Each is resolved once to an absolute path in fixed folders (never `PATH`), always with `shell: false`, an argv array, the scrubbed env of §15.6 and **`cwd: "/"`**. It throws, before spawning, if argv[0] is not one of the resolved paths or the cwd is not `/`. No program ever starts with its working folder inside a copy, so nothing a copy plants (a git `config`, an `.envrc`, a `node_modules/.bin`) is picked up from the cwd.

  | Binary | Folders | Who calls it | Why |
  |---|---|---|---|
  | `docker` | §15.6 list | `engine/docker-cli.ts` | the engine |
  | `colima` | `/opt/homebrew/bin`, `/usr/local/bin` | `engine/colima.ts` | profile start, stop, delete, `ssh` for P2, P10, P13; always with `COLIMA_HOME=~/.freevibe/colima` (S17 round 2) |
  | `limactl` | `/opt/homebrew/bin`, `/usr/local/bin` | `engine/colima.ts` | (S17 round 2) P14's config read: `limactl list colima-freevibe --json` with `LIMA_HOME=~/.freevibe/colima/_lima` |
  | `lsof` | `/usr/sbin` | `engine/colima.ts` | (S17 round 2) P14's live check: `lsof -nP -a -p <pid> -i` for the host agent, its ssh mux and the usernet process |
  | `cp` | `/bin` | `workspace/copy-in.ts`, `workspace/manifest.ts` | `cp -c` clones (§15.5); sources are absolute paths in the real project, targets are under `freevibeWorkRoot()` or `sandboxes/` |
  | `ps` | `/bin` | `engine/colima.ts`, `unattended/lock.ts`, `src/commands/jobs.ts` | `ps -o lstart= -p <pid>` for the VM identity and the runner lock; (S17 round 2) `ps -axo pid=,command=` also finds P14's ssh mux, whose command is `ssh: <lima instance dir>/ssh.sock [mux]` (matched on the full path; no `pgrep`) |
  | `caffeinate` | `/usr/bin` | `unattended/keep-awake.ts` | §15.10.4 |
  | `osascript` | `/usr/bin` | `unattended/notify.ts` | fixed text only |
  | `tmutil` | `/usr/bin` | `workspace/layout.ts` | `tmutil addexclusion <workRoot>` once (no admin; a sticky exclusion on freevibe's own folder) |
  | `brew` | `/opt/homebrew/bin`, `/usr/local/bin` | `src/app/sandbox/engine-cards.ts` | C11, after an explicit yes (Open question 7) |

  `src/agent/tools/**` imports neither `node:child_process` nor `node:cluster`. Existing `node:child_process` users outside these trees (`src/lib/term.ts`, `src/commands/{doctor,ide,gateway}.ts` [ran here: grep]) are out of scope and unchanged. `tests/sandbox-arch.test.ts` checks all of this, and `tests/sandbox-host-spawn.test.ts` (S19) checks the runtime assertions.
- **No sandbox file reaches the host executor.** No file under `src/agent/sandbox/**`, `src/agent/unattended/**`, `src/app/sandbox/**`, `src/commands/jobs.ts` or `src/agent/headless.ts` imports `exec/run.ts` or `exec/host-executor.ts` (arch test).
- **A lost lease never falls back.** A lost lease, a missing engine, a failed start or a failed probe returns `{kind: "refused"}` from `run()`. Nothing is retried on the host. The session in a sandbox has no `HostExecutor` in scope.
- **Unattended code is typed to the sandbox.** Runner and headless code take an `UnattendedHost`, which carries its `SandboxExecutor`. They never take an `AgentHost` and an `Executor` as separate parameters. `headless.ts` (S12) only ever builds a `HostToolContext`.

### 15.4 Permissions in a sandbox session (`policy.ts`, S4)

| Action | Plan mode | Grade `attended` | Grade `auto` |
|---|---|---|---|
| `read_file`, `list_files`, `grep` | auto, requires `quiescent()` | auto (copy), requires `quiescent()` | same |
| `write_file`, `edit_file` | refused | auto (copy), requires `quiescent()` | same |
| `run_command`, any level, compound or not | refused | ask, with the tier line; grants as §5.2 | auto **iff** `executor.lease.status()==="active"` and `lease.grade==="auto"` and `executor.quiescent()` |
| `!cmd` (the user's own) | – | runs in the copy through the executor | same |
| Denied path | denied | denied (and absent from the copy) | denied |
| Lease lost | – | every command refused with notice `sandbox-lost`. Reads, writes and review continue only while `quiescent()` holds (one of the three confirmations in §15.5). Otherwise they are refused too | same |

- **The quiescence gate for file tools** is enforced once, in the S11 loop, before any file tool runs in a sandbox session (A13.11). File tools never run while a container of this sandbox may exist.
- The grade-`auto` branch is the `SandboxCommandAutoApproval` function. It is typed on `SandboxToolContext`, so a host context cannot reach it (contract test case 1).
- `UnattendedHost.askPermission` always answers `deny` with the note `Nobody can approve this now.` It never answers `allow`, which is a type error (case 6).

### 15.5 Workspace

**Layout.**

| Path | Mode | Visible to the dedicated VM | Contents |
|---|---|---|---|
| `freevibeWorkRoot()` = `~/.freevibe-work/` | 0700 | **yes, the only mount** | `.metadata_never_index`; a Time Machine exclusion (`tmutil addexclusion`, once) |
| `…/<id>/.staging/` | 0700 | yes | copy-in in progress: only files that passed every rule are ever written here (§15.5 copy-in); renamed to `ws/` when verified |
| `…/<id>/ws/` | 0700 | yes; bound rw at `/work` | the copy, **only while its session or run is live** |
| `…/<id>/run/` | 0700, files 0400 | yes; bound read-only at `/run/fv` | `nonce`, written once with `wx` before the first container |
| `…/probe-<rand>/` | 0700 | yes, during a probe only | P12 round trip; removed after |
| `freevibeHome()/colima/` = `~/.freevibe/colima/` (S17 round 2) | 0700 | no | freevibe's own `COLIMA_HOME` (§15.6): `freevibe/colima.yaml`, `freevibe/docker.sock`, `_lima/_config/override.yaml`, `_lima/colima-freevibe/` (`ha.pid`, `lima.yaml`, `ssh.sock`), `_lima/_disks/colima-freevibe/` (data disk), `_lima/_networks/`. Created by `engine/colima.ts` (`mkdir` 0700, not a symlink) when `/aislar preparar` writes `colima.yaml` and `override.yaml`, before the first `colima start`. `colima delete -f --data` removes the profile's folders but not this one |
| `freevibeHome()/sandboxes/` = `~/.freevibe/sandboxes/` | 0700 | no | `docker-config/` (no credentials; (S17 round 2) Colima writes its `colima-freevibe` context there while the VM runs and empties it on stop [ran here: S17 r1 and r2 step 5]), `engine.json`, `runner.lock`, `vm-command.lock`, `vm-users/`, `image/<sha256>.tar` |
| `…/sandboxes/<id>/` | 0700, files 0600 | no | `manifest.json`, `base/`, `run.json`, `status.json`, `progress.jsonl`, `stop.request`, `result/<index>.bin` |
| `…/sandboxes/<id>/parked/ws/` | 0700 | **no** | the copy after its session or run ended (§15.5 parking); review reads it here |

**Copy-in (`workspace/copy-in.ts`, S20).** A host walk of the real project with `lstat`. No git process. Skipped paths are never opened. The walk and every cap below run **before** anything is copied; the walk's result is an include list of regular files.

| Excluded | Rule | Reason |
|---|---|---|
| Deny list | §4.5 on `canonical()` names (§15.9.3) | Inv 5 |
| `.git` | any component whose canonical name is `.git`, at any depth | Inv 4 |
| `node_modules` | any depth | macOS native binaries don't run in Linux; size |
| Gitignored, and the §4.7 skip list | `.gitignore` rules (root and nested), matched with S3's `ignore.ts` matcher, which S20 composes per folder without editing it. Always skipped: `dist`, `build`, `.next`, `coverage`, `.venv`, `__pycache__`. `.git/info/exclude` and global excludes are not read (no git) | secrets in untracked files; a parity test against `git check-ignore` runs in CI only |
| Symlinks | any; a symlink inside the root is not followed either | Inv 4 |
| Special files | FIFO, socket, device | hangs, escapes |
| Hard links | any regular file with `nlink > 1` (a link to the project's `.env` gets past name rules) | Inv 5 |
| Too large | a file whose `lstat` size is over 50 MB; the whole copy over 50,000 files or 1 GiB (by `lstat` size) refuses with `copy-too-large` | disk, time |

- **How files are copied.** Node's `fs.copyFile(…, COPYFILE_FICLONE)` is **not** a clone on macOS: it wrote a full copy, and `COPYFILE_FICLONE_FORCE` threw `ENOSYS` [ran here]. So copy-in uses `/bin/cp -c` through `host-spawn.ts`:
  1. Check free space first: at least 5 GB plus **twice** the include list's total size (the copy and `base/`), because `cp -c` silently falls back to a full copy when cloning is impossible (another volume, a non-APFS disk).
  2. For each folder in the include list, one `cp -c -p <abs src>… <abs dst folder>` writes that folder's included files into `<id>/.staging/`. Only included files are named, so **no denied or excluded file is ever written to the VM-visible tree**, not even briefly.
  3. Verify every file in `.staging/` before use: `lstat` is a regular file with `nlink === 1`; its sha256, read through `safe-fs`, equals the sha256 of the source read through the hardened read (A13.3) during the walk; and the source's dev/ino/size are unchanged. Any mismatch (a source swapped for a symlink mid-copy, for example) deletes `.staging/` and refuses with `copy-changed`.
  4. Rename `.staging/` to `ws/` (same folder, atomic).
  5. `cp -c -R <ws> <sandboxes/<id>/base>` clones the verified copy as the baseline, before any container exists, so `base/` holds exactly what was verified.

  [S17] measures time and real disk use on a 5,000-file project and on freevibe itself. **What the user is told:** a copy takes almost no extra disk on the same APFS disk; if the project is on another disk, the copy and its baseline take twice the project's size (without `node_modules` and ignored files) for up to 30 days (§15.5 retention).
- **The manifest** stores path, size, sha256 and mode for each file, the paths of every ignore file it copied (`ignoreFiles`), and counts per exclusion reason, never the names of denied files.
- **Partial copies.** A crash during copy-in leaves a `.staging/` folder and no `manifest.json`. The next start deletes such folders.
- **Mode bits.** The exec bit of tracked scripts is kept in the copy. Mode changes are never applied back (§15.9).
- **Indexing and backups.** The work root holds `.metadata_never_index` and gets a Time Machine exclusion once, so Spotlight importers and backups never process what sandboxed code wrote. Hidden home folders were not indexed on this Mac [ran here: `mdfind`, two folders]; S17 checks the work root with a canary.
- **The UI never prints a copy's path** (`/estado` shows its id). A user who never sees the path won't `cd` into a tree where a git-aware prompt could run a planted `config` (§15.9.2 `git-metadata`).

**Host access to the copy (Inv 4, `workspace/safe-fs.ts`).** These rules apply to S3's tools, to review and to the probe.
- **Reads.** Open with `O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, require `fstat().isFile()`, and require dev/ino to match the `lstat` taken before the open.
- **Writes.** Write a temp file in the same folder, then rename it (S3 already does this, T6). Never write through an existing name.
- **Deletes.** `unlink` and `rm` do not follow symlinks.
- **Intermediate path components.** `O_NOFOLLOW` guards only the last component. Intermediate components are protected by two things:
  - S2's realpath confinement of the nearest existing ancestor;
  - **quiescence**: host file operations run only while no container of this sandbox exists, so nothing can swap a directory for a symlink between the check and the open.
- **`quiescent()`** becomes true only when the executor's last `docker rm -f` returned **and** one of these confirms that no container of this sandbox can be running:
  1. the engine answered `docker ps -a -q --filter label=freevibe.sandbox=<id>` with nothing;
  2. **vm-dedicated:** freevibe's VM is down: `~/.freevibe/colima/_lima/colima-freevibe/ha.pid` (S17 round 2: freevibe's own Colima home, §15.6) is absent, or its pid is not alive (`kill(pid, 0)`), or its `ps -o lstart=` differs from the lease's (the vz VM runs inside the Lima host agent process [S17 confirms]);
  3. the host booted after this sandbox's last container start (`Date.now() − os.uptime()·1000`). freevibe's containers have no restart policy, so none runs after a reboot.

  A broken or uninstalled Colima therefore never blocks review: confirmation 2 or 3 applies (the card says «reinicia el ordenador y vuelve a /aplicar» when neither does yet). It becomes false when `run()` starts. Tool calls are sequential (S11), so this is a state, not a lock.
- **The nonce is never rewritten in `ws/`.** It lives in the read-only `run/` bind.
- **The probe never touches `ws/`.** It uses a fresh `probe-<rand>/` folder.
- **Parking.** When a session ends (`/aislar no`, exit, a new session) or a run ends, `dispose()` removes the containers, confirms quiescence, then renames `<workRoot>/<id>/ws` to `~/.freevibe/sandboxes/<id>/parked/ws` (same volume, atomic) and deletes `<workRoot>/<id>/`. The VM then sees only copies that are in use. Resume renames it back before the new probe. Review and apply read the parked copy, which no VM can reach.
- **Review copies before it diffs.** It reads each changed file once through `safe-fs` into `result/<index>.bin` (host-only) and diffs and applies from there. Apply never reads the copy by a name chosen inside the sandbox. Sizes come from `lstat` **before** any open, so a sparse file is never read (§15.9.1 caps).

**Retention.** The parked copy, `base/` and `result/` are deleted 7 days after apply or discard. An unreviewed result is kept 30 days, the same as sessions (A6), with a notice in the welcome header.

### 15.6 Engine and containers

**Client hygiene (`engine/docker-cli.ts`, S19).**
- **Binaries.** `docker` and `colima` are resolved once to absolute paths from fixed folders: `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `/Applications/Docker.app/Contents/Resources/bin` and, on win32, `%ProgramFiles%\Docker\Docker\resources\bin`. Never from `PATH`. The realpath must be outside the project and outside `freevibeWorkRoot()`.
- **Spawning.** `shell: false` with argv arrays. The env is built from scratch: `{PATH: <fixed>, HOME: <real home>, DOCKER_CONFIG: ~/.freevibe/sandboxes/docker-config}`, plus `COLIMA_HOME: ~/.freevibe/colima` for `colima` (S17 round 2, A-HOME). `process.env` is never spread, so no provider key reaches the CLI. `DOCKER_HOST` and `DOCKER_CONTEXT` are ignored. Every call passes `-H <probed socket>`.
- **Sockets.** Only local sockets are accepted:
  - `~/.freevibe/colima/freevibe/docker.sock` (freevibe's VM, S17 round 2);
  - `~/.colima/<profile>/docker.sock`;
  - `~/.docker/run/docker.sock` and `/var/run/docker.sock`;
  - `~/.orbstack/run/docker.sock`;
  - `~/.rd/docker.sock`;
  - `$XDG_RUNTIME_DIR/docker.sock`;
  - `npipe:////./pipe/docker_engine`.

  `tcp://` and `ssh://` are refused with `remote-engine`. The user's current context is ignored.
- **Parsing.** `info`, `inspect` and `ps` output is zod-parsed (`engine/inspect-schema.ts`). The engine ID is re-read before every command, and a change makes the lease lost. **The engine ID is not proof that the VM is the same one:** dockerd keeps it in `/var/lib/docker/engine-id` on the VM disk, so it survives `colima stop` + `colima start` with new mounts [read: Docker's engine-id design; S17 confirms]. VM identity is checked separately (`VmIdentity`, next block).
- **Model strings never become docker options.** A command reaches the container only as the value of `--env FREEVIBE_CMD=…`. It is visible in the host `ps` for the 0.1 s that `docker create` runs, the same exposure as `bash -c` in §5.4.

**The dedicated VM (`engine/colima.ts`).** `/aislar preparar` creates it after card §15.12.5. (S17 round 2) It lives in freevibe's own Colima home, never in the user's `~/.colima`:

```
COLIMA_HOME=~/.freevibe/colima colima start -p freevibe -V "$WORK_ROOT:w" --activate=false --port-forwarder none \
  --cpus 2 --memory 3 --disk 20 --vm-type vz --mount-type virtiofs [-i <cached image>]
```

- **Own Colima home (S17 round 2, A-HOME).** Every `colima` spawn gets `COLIMA_HOME=~/.freevibe/colima`. The paths follow from it:
  - `colima.yaml` at `~/.freevibe/colima/freevibe/colima.yaml`;
  - the socket at `~/.freevibe/colima/freevibe/docker.sock`;
  - Lima's instance at `~/.freevibe/colima/_lima/colima-freevibe/` (`ha.pid`, `lima.yaml`).

  Why: Lima applies `$LIMA_HOME/_config/override.yaml` to every instance of a Lima home, and Colima sets `LIMA_HOME=$COLIMA_HOME/_lima`. Only an own home lets freevibe override its VM without touching the user's `default` profile. It also:
  - keeps freevibe's VM off the user's Lima `user-v2` network;
  - keeps `Host colima-freevibe` out of `~/.colima/ssh_config`, which `~/.ssh/config` includes;
  - keeps the user's own `colima` commands away from freevibe's VM.

  The user's `~/.docker/config.json`, `~/.ssh/config`, `~/.colima/ssh_config`, the `default` profile's `colima.yaml` and `lima.yaml`, `networks.yaml` and the docker contexts stayed byte-identical through create, start, stop, delete and recreate [ran here: S17 r2 step 5 hashes].

  **Guard.** Colima 0.10.3 silently falls back to `~/.colima` when `COLIMA_HOME` does not exist [ran here: `colima list` then listed `default`]. `engine/colima.ts` refuses to spawn `colima` unless `~/.freevibe/colima` exists and is not a symlink. A wrong home would also fail P14's config part.
- **`colima.yaml`, written by freevibe before every start (S17 round 2).** It holds the keys the flags set, plus:
  - `sshConfig: false`, `forwardAgent: false`, `rosetta: false` and `portForwarder: none`;
  - `network.dns: [1.1.1.1, 1.0.0.1]`;
  - the firewall `provision` entries below.

  `colima delete` removes `~/.freevibe/colima/freevibe/`, and this file with it. So before every start that follows a delete, freevibe rewrites `colima.yaml` and `_lima/_config/override.yaml`, and after that start it rewrites `engine.json` with the new engine ID [ran here: S17 r2 16]. A start without the rewritten `colima.yaml` would boot without the firewall [inferred, not run]. P13 and P14 would then fail closed at the first probe.

  (S17 round 3) **`colima.yaml` is not an integrity input.** Colima rewrites it on every start, as its own commented template: 8,126 bytes became 15,853, and the hash changed, while the parsed keys, the provision scripts and the mounts stayed equal [ran here: S17 r3, log r3/07]. The r2 verifier saw the same on a plain `colima start` with no `-i`, which also emptied `diskImage`. So freevibe never compares its hash. Integrity rests on:
  - `override.yaml`, which Colima does not touch (hash unchanged across every start in r2 and r3);
  - P14's read of Lima's effective config (`limactl list --json`);
  - P2 and P13, which read the result (mounts, keys, the live rules), not the file's bytes.
- **No port forwarding to the host (S17 round 2).** `--port-forwarder none` is **not** a protection on its own. Two things leaked with Colima's config alone [ran here: S17 r1, and the r2 negative control in log r2/03]:
  - Lima's ssh mux forwarded guest listeners on `127.0.0.1` and `::1` to the Mac's `127.0.0.1`.
  - Lima's DNS forwarder bound `*:53` on every Mac interface.

  The cause [read: `limactl list --json`]: Lima 2.2.0 fills `guestIPMustBeZero: true` into Colima's `ignore` rule for `0.0.0.0`. Loopback binds then fall through to Lima's default rule, which forwards `127.0.0.1` on all ports. The tested fix is that freevibe writes `~/.freevibe/colima/_lima/_config/override.yaml`:

  ```
  portForwards:
    - {guestIP: 127.0.0.1, guestPortRange: [1, 65535], proto: any, ignore: true}
    - {guestIP: 0.0.0.0, guestIPMustBeZero: false, guestPortRange: [1, 65535], proto: any, ignore: true}
  hostResolver:
    enabled: false
  ```

  The test used non-root VM listeners on TCP `127.0.0.1:47999`, `0.0.0.0:47998`, `[::1]:47997` and `[::]:47996`, and on UDP 47995 and 47994 [ran here: S17 r2, logs r2/04, r2/14, r2/15]. With the override:
  - none of them got a Mac socket (`lsof`), and every Mac connect failed;
  - no `:53` listener remains on the Mac;
  - the docker socket still works.

  (S17 round 3) The round-2 verifier widened the test, with every listener up at once [ran here: S17 r2 verification (a), recorded in `sandbox-s17.md`]:
  - **Root listeners** on TCP `127.0.0.1`, `0.0.0.0`, `[::1]` and `[::]`, on high ports (47971, 47972) and on **privileged ports** (81–84), and on UDP 86, 87 and 47973.
  - **Binds on `192.168.5.1`**, the VM's own eth0 address, as root (TCP 85) and as the Lima user (TCP 47985).
  - The Lima user's listeners on the four TCP addresses and UDP `127.0.0.1`/`0.0.0.0`.

  Result: after 15 s, the Mac's `lsof` showed no new socket except Lima's SSH on `127.0.0.1:<sshLocalPort>`. All 36 connects from the Mac (`127.0.0.1`, `::1` and the Mac's LAN address, on the 12 TCP ports) failed, the host agent logged no "Forwarding" line, and P14 passed.

  With `hostResolver` off, dnsmasq in the VM forwards to the fixed resolvers in `network.dns` instead of Lima's host resolver. (S17 round 3, wording) That dnsmasq listens on `192.168.5.1`, which is **the VM's own eth0 address** (`192.168.5.1/24`, from Lima's user-v2 DHCP), and on `127.0.0.1`. It is not a separate host, and `192.168.5.1` is not the gateway: the gateway to the Mac is `192.168.5.2`. The VM's `/etc/resolv.conf` names `192.168.5.1` [ran here: S17 r3, `ip -4 addr`, `ss -lun` and `resolv.conf` in the VM, quoted in `sandbox-s17.md` Round 3]. So its DNS queries reach dnsmasq through `lo` [inferred: a local address routes through `lo`], and dnsmasq sends them on to `1.1.1.1`/`1.0.0.1`. DNS works in the pull window and fails under the full rules [ran here: S17 r2 13]. The cost: during a pull, DNS queries go to Cloudflare, not to the user's resolver. P14 checks the override and the live sockets.
- **No SSH agent.** `--ssh-agent` is never passed. P2 reads `forwardAgent: false` back. That is the key name in the default profile's `colima.yaml` and `lima.yaml` [ran here].
- **No Rosetta share.** `--vz-rosetta` is never passed, so the VM gets no extra virtiofs share (P2).
- **`--activate=false`** leaves the user's docker context alone. (S17 round 2) `colima start`, `stop` and `delete` of `freevibe` left `docker context ls` unchanged [ran here: S17 r1 and r2 step 5].
- **VM firewall (defence in depth; rewritten in S17 round 2).** In `colima.yaml`, freevibe registers one script three times, as `provision` entries with modes `boot`, `dependency` and `system`. The script:
  1. writes `/etc/freevibe/fw.nft` (full) and `/etc/freevibe/fw-pull.nft` (pull);
  2. applies `fw.nft`;
  3. installs and enables `freevibe-fw.service`: `DefaultDependencies=no`, `After=local-fs.target`, `Before=network-pre.target`, `Wants=network-pre.target`, `ExecStart=/usr/sbin/nft -f /etc/freevibe/fw.nft`, `WantedBy=sysinit.target`.

  The full rules:

  ```
  table inet freevibe {
    chain output  { type filter hook output  priority filter - 10; policy drop;
                    oifname "lo" accept
                    ct direction reply ct state established,related accept }
    chain forward { type filter hook forward priority filter - 10; policy drop; } }
  ```

  - **What the full rules allow.** Only loopback, and replies on connections opened from outside (Lima's SSH), leave the VM.
  - **`ct direction reply`.** A connection the VM itself opened in the pull window cannot survive the re-apply [ran here: S17 r2 13, conntrack test: a socket that got a reply in the window got none after].
  - **The `forward` chain** drops routed traffic.
  - **Round 1's `ip daddr 192.168.5.0/24 drop`** was dead code under `policy drop`, and is gone.
  - **Pull mode, for C8 only.** `engine/image.ts` applies `fw-pull.nft` for the pull, and `fw.nft` right after it.
    - What `fw-pull.nft` adds to the output chain, in order:
      1. drop every non-public IPv4 destination: `0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/3`;
      2. accept TCP and UDP port 53 to `1.1.1.1` and `1.0.0.1`;
      3. accept IPv4 TCP 443.
    - Tested [ran here: S17 r2 13]:
      - An HTTPS HEAD to `registry-1.docker.io/v2/` returned `HTTP/2 401`.
      - Connects to these all failed: `192.168.5.2` ports 4198, 11434, 53 and 443; `10.0.0.1`; `172.16.0.1`; `169.254.169.254`; `100.64.0.1`; `1.1.1.1:80`.
      - UDP to `192.168.5.2:53` got EPERM.
      - P13 failed in pull mode, as it must, and passed after the re-apply.
    - ~~A full `docker pull` under these rules is [unverified], because no re-pull was allowed.~~ (S17 round 3) **A full `docker pull` under these rules works** [ran here: S17 r3 4, log r3/02]:
      - The image was removed from the engine first, leaving 0 of its 8 pinned blobs in the content store.
      - Then `docker pull node:24-bookworm-slim@sha256:f3690d9d…` ran under `fw-pull.nft`: rc 0 in 4.63 s, 5 layers "Pull complete", 0 "Already exists".
      - `fw.nft` was re-applied right after; the whole window was 5.27 s.
      - Every host the pull used (the registry, and wherever it sends blob downloads; not traced) was reached with only DNS to the fixed resolvers and public IPv4 :443. The rules were not changed.
    - IPv6 is dropped, so the pull must work over IPv4. curl fell back to v4. The pull then used v4 [inferred: the VM has no IPv6 route; not traced].
  - **Boot window (residual).** On a fresh VM's first boot, cloud-init applies the rules after DHCP. That leaves 1.4–1.7 s with no filter, before dockerd starts [ran here: S17 r2 16, two runs]. Only base-image services run in that window, and no container exists yet. On every later boot, `freevibe-fw.service` applies the rules before the network comes up [ran here: S17 r2, rules at 16:19:05.83, carrier and DHCP at 16:19:06.66]. Round 1 measured 12 s, then about 3 s.
  - **DHCP.** The rules drop the VM's DHCP T1 renewals (unicast). The address survives through the T2 rebind (broadcast) [ran here: S17 r1 DHCP watch, 39 min]. Why the rebind gets through is [inferred: packet sockets bypass the output hook; not traced]. A future systemd-networkd change could break it.
  - **Limit, stated in T18.** A process that escapes a container as root in the VM can delete these rules. They stop unprivileged escapes and mistakes, not a root escape.
- **VM identity (`VmIdentity`).** At probe time freevibe records the Lima host agent pid (from `~/.freevibe/colima/_lima/colima-freevibe/ha.pid`), its start time (`ps -o lstart= -p <pid>`) and the kernel `boot_id`. P1 requires the `boot_id` read in a probe container to equal the one read through `colima ssh -p freevibe`, which proves that the engine behind the socket is the VM that P2 inspected. Before every command, `run()` checks on the host that the pid is alive and its start time is unchanged (one `ps`, a few ms). Any change makes the lease lost (`vm-changed`), and only a full new probe, P2 included, mints a new lease. A user who restarts the VM with new mounts (`colima start -p freevibe --edit`, a tutorial, an upgrade) between two auto-approved commands gets `sandbox-lost`, not a silent continue.
- **Timeouts (S17 round 2, A-TIMEOUT).** Every `docker` and `colima` spawn runs in its own process group under a hard deadline, and the whole group gets SIGKILL when the deadline passes. The deadlines:

  | Call | Deadline |
  |---|---|
  | `docker` | 30 s |
  | `docker info` in F.3 step 14's quiescence check only (S17 round 3) | 10 s |
  | `docker load` | 120 s |
  | `docker pull`, C8 Prepare only, under `fw-pull.nft` (lead, after S17 round 3) | 300 s; `fw.nft` is re-applied when it ends, timeout included, so the pull window stays open for at most 300 s [ran here: S17 r3 4, the pull took 4.63 s] |
  | `colima start` | 180 s |
  | `colima stop`, `colima delete` | 60 s |
  | `colima ssh` | 60 s |
  | `colima ssh` for P10's VM search | 180 s |

  Inside a probe, the probe's own 30 s cap (§15.7) wins over these per-call deadlines; P10's VM search took about 3 s [ran here: S17]. A timeout counts as a docker error, so the lease is lost. Why: after the host agent dies, its orphaned ssh mux keeps the forwarded socket open, so an untimed `docker info` hangs instead of failing [ran here: S17 r1 14; S17 r2 14: the timed call returned rc 124 after 8.06 s].

  (S17 round 3) **How fast a host-agent death is detected.**
  - The socket never fails by itself; it hangs. The "socket fails" result in F.3 step 14 comes from the caller's deadline. That check uses its own 10 s deadline (the row above), and it returned rc 124 after 10.06 s [ran here: S17 r2 verification; S17 r3 14, log r3/04].
  - In the product every other `docker` call keeps 30 s. So a call already in flight when the host agent dies fails after up to 30 s.
  - Quick detection does not come from the socket. It comes from the host-side check before every command: the host agent pid must be alive with the same start time (`VmIdentity`, below), which costs one `ps`.

  **Recovery, before the next start.** First kill freevibe's orphaned mux, matched by its full control path (`ssh: <lima instance dir>/ssh.sock [mux]`). Then run `colima stop -p freevibe --force` [ran here: S17 r2 14: the stop took 0.98 s, and the next start took 17.82 s with P1, P13 and P14 passing].
- **Who starts and stops it.** freevibe starts the VM when a sandbox session or run needs it. It stops it when the last one ends; users are counted with `sandboxes/vm-users/<pid>` files, and stale pids are removed. `/aislar borrar` runs `colima delete -p freevibe -f --data` after a confirm. (S17 round 2) Without `--data`, the data disk survived, with the old engine ID, the image and a container [ran here: S17 r1 16].
- **Unattended runs get the VM to themselves, freshly made.** A run starts only when `vm-users/` is empty (otherwise `vm-busy`: «la máquina virtual de freevibe está en uso por otra copia aislada; ciérrala o espera»). While the run holds `runner.lock`, `/aislar` refuses with `vm-busy`. (S17 round 2) The run then:
  1. runs `colima delete -p freevibe -f --data`;
  2. rewrites `colima.yaml` and `override.yaml`;
  3. runs `colima start -p freevibe -i <cached image>`;
  4. rewrites `engine.json`;
  5. checks that the engine ID is new and that the engine has 0 containers and 0 images;
  6. checks the tarball's sha256, then runs `docker load`;
  7. requires `.Id` to be in `acceptedIds`, and a full probe, P4, P13 and P14 included, to pass.

  Nothing an earlier escape left in the VM disk survives into the run. On this Mac it took 22.45–23.3 s: delete 1.1 s, start 20.1–20.9 s, sha 0.2 s, load 1.1 s [ran here: S17 r2 16, two runs]. P13 and P14 passed at the first probe. The card's start line says «tarda unos {s} s en preparar la máquina virtual», with `{s}` = 25.
- **Disk image.** On this Mac the cached image (332,354,401 bytes [ran here]) can be passed with `-i` to avoid a download. (S17 round 2) No download happened on any create [ran here: S17 r1 2, r2 create and 16: the cache listing was unchanged]. Elsewhere Colima downloads its image. The card says «unos 330 MB (medido con Colima 0.10)».

**Per-command container (`executor.ts` + `container-args.ts`, S21).**
1. `lease.status()` must be "active", the engine ID unchanged and, on vm-dedicated, the VM identity unchanged (host agent pid alive, same start time). Then take the **VM-wide command slot**: `sandboxes/vm-command.lock` (O_EXCL, pid and start time, stale rules as `runner.lock`). Only one command container runs in freevibe's VM at a time, so two `/aislar` sessions can't each take 2 GiB of a 3 GiB VM. A second session waits and shows `Esperando a que termine un comando de otra copia aislada…` / `Waiting for a command in another sandboxed copy to finish…` (`command-container` `queued`); Esc cancels the wait.
2. Create the container:

   ```
   docker -H <sock> create --name fv-<id>-<n> --label freevibe.sandbox=<id> --label freevibe.kind=command
     --pull never --init --network none --user 1000:1000 --cap-drop ALL
     --security-opt no-new-privileges --read-only --log-driver none
     --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m
     --pids-limit 256 --memory 2g --memory-swap 2g --cpus 2 --ulimit nofile=1024:1024
     --mount type=bind,src=<ws>,dst=/work --mount type=bind,src=<run>,dst=/run/fv,readonly
     --workdir /work/<cwd relative to root>
     --env HOME=/tmp/home --env npm_config_cache=/tmp/.npm --env PATH=/usr/local/bin:/usr/bin:/bin
     --env GIT_TERMINAL_PROMPT=0 --env PAGER=cat --env GIT_PAGER=cat --env NO_COLOR=1
     --env FORCE_COLOR=0 --env FREEVIBE_AGENT=1 --env FREEVIBE_CMD=<command>
     <imageId> /usr/bin/timeout -s KILL <timeout s + 5> /bin/bash -c 'mkdir -p "$HOME" && exec /bin/bash -c "$FREEVIBE_CMD"'
   ```

   - `--mount type=bind` is used instead of `-v`, so that a source the VM can't see errors out instead of becoming an empty folder. That behaviour is [S17]; P12 catches it either way.
   - **A deadline that lives in the VM.** The main process is `timeout -s KILL` under `--init`. When it fires, bash dies, `timeout` exits, docker-init (PID 1) exits because its child exited, and the kernel kills every process left in the container's PID namespace, `setsid` grandchildren included. So a command can't outlive its timeout by more than 5 s even if freevibe is SIGKILLed or the terminal closes before the host's `docker kill` [S17 confirms with a `setsid` survivor and the host CLI killed].
   - `--log-driver none` keeps command output off the VM disk; `start -a` still streams it [S17 confirms attach works with this driver].
3. **Inspect and verify.**
   - NetworkMode `none`, User `1000:1000`, CapDrop `[ALL]`, CapAdd empty, ReadonlyRootfs true, `no-new-privileges`, Privileged false.
   - PidsLimit 256, Memory and MemorySwap 2 GiB, NanoCpus 2e9, Init true, LogConfig.Type `none`, no RestartPolicy.
   - Mounts: exactly the two binds and the tmpfs. No Devices, ExtraHosts or PortBindings.
   - Image equals `lease.imageId`. Cmd starts with the `timeout` argv above.
   - Env keys equal the allowlist. (S17 round 2, A-ENV) The allowlist is the 10 `--env` keys above plus `IMAGE_PIN.imageEnvKeys` (`PATH NODE_VERSION YARN_VERSION`), because Docker merges the image config's env into `Config.Env` [ran here: S17 r1 8]. The image keys must carry the image config's values, and `PATH` must carry the `--env` value.

   Any mismatch: `rm -f`, the lease becomes lost (`inspect-mismatch`).
4. `docker start -a`, streaming output through the §4.7 caps. A host timer handles timeouts: default 120 s, max 600 s.
5. **Disk guard, during the command.** Every 1 s the executor reads `fs.statfs` on the work root's volume. It runs `docker kill` and returns `diskGuard: true` when free space drops under 3 GB, or more than 2 GiB below its value when the command started. `/work` is a bind of the host disk, so this is the user's disk filling, not the VM's. The tool result says `Stopped: the copy was filling the disk.` Free-space checks count allocated blocks, so a sparse file costs nothing here; review handles it (§15.9.1).
6. **Stop.** On timeout, Esc, `stop.request`, the disk guard or abort: `docker kill`. Spike B measured 0.04 s. Killing the CLI client is not a stop, and in-container `timeout` alone misses `setsid` grandchildren while PID 1 lives [ran here, spike B]; step 2's main-process deadline closes that.
7. Read the exit code with `docker inspect`, then `docker rm -f`, then the `ps -a --filter label` check from §15.5, then release the command slot. A leftover container makes the lease lost.

**Orphan sweep.** At every app start and every runner start, `docker ps -a --filter label=freevibe.kind=command` on every reachable freevibe-known engine lists command containers of **any** sandbox id. Those created more than 15 minutes ago (longer than any command can live, 600 + 5 s) are removed with `docker rm -f`, whoever made them. A stale `vm-command.lock` is cleared by the same rules as `runner.lock`. `tests/sandbox-orphan-sweep.test.ts` (S21, fake docker) covers an old container from another sandbox id, a young one that is kept, and the stale slot.

- **Why one container per command.** Nothing survives a command. That includes `setsid` double-forks, which die with the container's PID namespace. Spike B's `run -d` took 0.08 s and `rm -f` 0.06 s, so the overhead should be well under 1 s [S17 measures the median and p95 over 20 runs].
- **Fallback if the median is over 1 s.** A warm keeper container, `setsid` with a recorded PGID, `kill -KILL -PGID`, then a `ps` check that only `docker-init` and the keeper remain. The fallback is **grade `attended` only**. If S17 needs it, grade `auto` keeps the per-command container and accepts the latency (stated on the card).

**Image (`engine/image.ts`).**
- **Pin.** `node:24-bookworm-slim` (glibc, bash, coreutils), pinned in bundled code that `freevibe update` cannot change. `IMAGE_PIN` in `gate.ts` holds, **for linux/arm64 only**:
  - the index digest and the arm64 manifest and **config** digests, read from Docker Hub's registry API (a metadata read, not a pull) — the trust root is the registry, never a local engine;
  - the image IDs accepted, under both the classic and the containerd image store (Docker 29 defaults new installs to the containerd store, where the ID can be the index or manifest digest instead of the config digest [read]). (S17 round 2) In freevibe's VM, under the containerd store:
    - `.Id` is the **index digest**, after a pull and after `docker load` alike [ran here: S17 r1 4 and 16, r2 16];
    - `RepoDigests` and `RepoTags` are empty after `docker load`.

    So freevibe checks `.Id` against `acceptedIds` and never reads RepoDigests. `acceptedIds` also holds the classic store's config digest, which is derived from the registry and was not measured;
  - `IMAGE_PIN.imageEnvKeys` (S17 round 2): the image config's env keys, `PATH NODE_VERSION YARN_VERSION`, used by §15.6 step 3, P3 and P8;
  - **`ROOTFS_TREE_SHA256`**: the sha256 of a fixed listing computed inside a container of that image with the §15.6 args. (S17 round 2, A-TREE) The listing is defined exactly as follows, and is `TREE_CMD` in `scripts/sandbox/s17-probe.sh`:
    1. `LC_ALL=C`; `find / -xdev`, pruning `/proc /sys /dev /tmp /work /run/fv` (mounts), `/etc/hostname /etc/hosts /etc/resolv.conf /.dockerenv` (written by docker per container) and `/sbin/docker-init /usr/sbin/docker-init` (the VM's binary, bind-mounted by `--init`).
    2. Four sections, each sorted, in this order:
       - every entry as `%y %#m %U:%G %s %p` (regular files), `… - %p -> %l` (symlinks) or `… - %p` (anything else);
       - `sha256sum` of every regular file uid 1000 can read;
       - the regular files uid 1000 cannot read;
       - the directories uid 1000 cannot list.
    3. The hash is the sha256 of the whole output. For the pin it is `9481007d…`: 12,936 lines, 5,730 regular files, 0.7–0.9 s [ran here: S17 r1, r2 8].
    4. **Limit:** the content of the files uid 1000 cannot read (13, e.g. `/etc/shadow`) and of the directories it cannot list (3, e.g. `/root`) is not hashed, only their mode, owner and size. The sandbox user cannot read them either.
  - The image is cached on this Mac's default engine (spike B listing). Its 81.2 MB compressed size is the Docker Hub figure from research-backends, not measured.
- **Prepare.** On a user's machine: card C8, then `docker -H <sock> pull node:24-bookworm-slim@sha256:<index>` (the VM firewall is lifted for this step only; (S17 round 2) "lifted" means the narrow pull rules of §15.6, `fw-pull.nft`, never deleting the table). The pulled image must match the pin (ID in the accepted set **and** P4's tree hash), then `docker save <index digest>` writes the host-side tarball `~/.freevibe/sandboxes/image/<sha256>.tar` that unattended runs load into their fresh VM.
  - (S17 round 2) **The tarball.**
    - **Size.** About 84 MB (83,670,016 bytes, OCI layout).
    - **Name.** It is named by the **tar file's own** sha256, so the check before `docker load` is a file integrity check, not a trust root. P4 after the load is the trust root.
    - **Determinism.** Two saves gave the same sha, on one engine only [ran here: S17 r1 16].
    - **Load time.** 1.1–2.4 s [ran here: S17 r1 16, r2 16].
  - (S17 round 2, A-PULL) On this Mac, S17 pulled by index digest straight into freevibe's engine, and never used `save | load` through the `default` profile [ran here: S17 r1 4]. ~~The pull ran with round 1's whole-table lift; the narrow pull rules above were tested with a registry HEAD only.~~ (S17 round 3) The pull has now run under the narrow pull rules: rc 0 in 4.63 s, a 5.27 s window [ran here: S17 r3 4, log r3/02]. The pulled image was then checked against the pin, read back from the VM's containerd content store:
    - the index blob hashes to the index digest;
    - its linux/arm64 entry is the pinned manifest `93da5625…`, whose blob hashes to that digest;
    - that manifest's config is `5a225911…`, whose blob also hashes to its digest;
    - the 5 layer digests equal the pin, in order;
    - `.Id` is the index digest;
    - P4's tree hash is `9481007d…`;
    - P13 passed after the window.

    A `docker save` of the pulled image has the same sha256 as the tarball (`a3369759…`), so the Prepare tarball is reproducible from a fresh pull.
- **Intel Macs (x64)** have no pin, so detection refuses with `unsupported-arch` (§15.2). An amd64 pin needs an Intel Mac to measure the tree hash.
- **Runs** use `--pull never` and the image ID, never a tag.
- **No git, python3, make or g++ in v1**, so no local build and no network build step. The copy has no `.git`, so the in-sandbox git is not needed.

**Limits.**

| Resource | Limit |
|---|---|
| VM | 2 CPUs, 3 GiB. (S17 round 2, A-DISK) It has two sparse disks: a 20 GiB root disk (Colima's `rootDisk`) and a 20 GiB data disk (`--disk 20`; images and containers). After the round-2 runs they held 1,097 MiB and 380 MiB [ran here]. Budget both |
| Container | 2 CPUs, 2 GiB, no swap, 256 pids, 1,024 fds, `/tmp` 256 MB |
| Command | 120 s default, 600 s max |
| Output | per §4.7; killed at 50 MB |
| Host disk | refuse to start under 5 GB plus twice the copy's size free. **During every command** (1 s `statfs` poll): `docker kill` under 3 GB free or 2 GiB below the start value. **Between steps:** an `lstat` walk of the copy; an unattended run stops (`stuck`, reason growth) when the copy has more than 70,000 entries or grew by more than 1 GiB by `lstat` size |
| Review | at most 70,000 entries walked and 2 GiB by `lstat` size in the copy, at most 20,000 changes; past any cap the review refuses and offers only discard (§15.9.1) |
| Concurrency | one unattended run per machine (`runner.lock`), with freevibe's VM to itself; one sandbox session per project; one command container at a time in freevibe's VM (`vm-command.lock`) |

### 15.7 Probe and lease (`probe.ts`, S21)

**When the probe runs:**
- at session start;
- on resume;
- after any docker error;
- after a VM identity change (always a full probe, P2 included);
- after a wake from sleep, detected as a host clock jump of more than 60 s: P1 (with the VM identity), P2, P11, P13 and P14 (S17 round 2).

Each item has one expected result. Anything else, including a timeout, means refused, and the refusal names the item. The probe takes at most 30 s. (S17 round 2) The full P1–P14 probe took 12.8–13.0 s [ran here: S17 r2 8]; (S17 round 3) 12.6 s with the amended P6 [ran here: S17 r3, log r3/03]. P4's tree hash is not the slow part: it took 0.73–0.9 s. P13's three connects run with 3 s deadlines and take about 9 s, so S21 should run them in parallel.

| # | Check | Expected |
|---|---|---|
| P1 | Local socket; `docker info` succeeds; engine ID (vm-dedicated: equals `engine.json`); server OS linux; kernel and runc versions at or above `gate.ts` minimums (recorded by S17). vm-dedicated: the host agent pid is alive; `boot_id` read in a probe container equals `colima ssh -p freevibe -- cat /proc/sys/kernel/random/boot_id`; the lease records `VmIdentity` | all |
| P2 | vm-dedicated only. `~/.freevibe/colima/_lima/colima-freevibe/lima.yaml` (S17 round 2: freevibe's own Colima home) `mounts` is exactly `[{location: <workRoot>, writable: true}]` and has no rosetta or `vmOpts` entry (the default profile's `lima.yaml` has none [ran here]); `colima.yaml` has `rosetta: false` (the key in the default profile [ran here]); `colima.yaml` and `lima.yaml` have `forwardAgent: false`; in `colima ssh -p freevibe -- cat /proc/mounts`, the host shares are exactly one, at `<workRoot>`. (S17 round 2, A-P2PATH) Paths are compared after stripping a trailing `/`, which Lima writes [ran here]. The host-share fstypes are `virtiofs`, `9p`, `sshfs`, `fuse`, `fuse.<subtype>`, `nfs`, `nfs<digits>` and `cifs`, matched exactly, so `fusectl` at `/sys/fs/fuse/connections` is not a share. The one known Lima-internal mount is allowed by fstype, path and option: `iso9660` cidata at `/mnt/lima-cidata`, `ro`. Anything else, a Rosetta share included, fails | all. On other tiers P2 is not run, and their grade is `attended` |
| P3 | Hardening read back. `create` a probe container with the §15.6 args, then `inspect` | equals the step-3 spec. (S17 round 2, A-ENV) `Config.Env` keys are exactly the 10 `--env` keys plus `IMAGE_PIN.imageEnvKeys`; the image keys carry the image config's values; `PATH` carries the `--env` value. (Lead, after S17 round 3) `HostConfig.Tmpfs` is exactly `{"/tmp": "rw,nosuid,nodev,noexec,size=256m"}`, compared as the full option string, and P6 requires `nosuid`, `nodev` and `noexec` on the `/tmp` mount line; the S17 shell probe compared only the keys |
| P4 | `image inspect`; then, in a probe container with the §15.6 args, the `ROOTFS_TREE_SHA256` listing | ID is in the accepted set **and** the tree hash equals the pin. A tampered layer with an unchanged ID fails here |
| P5 | Identity inside: `id -u`; `/proc/self/status` | 1000; CapEff 0; NoNewPrivs 1; Seccomp 2 |
| P6 | Filesystem inside: write `/etc/x`; `ls /Users /var/run/docker.sock /run/docker.sock /run/host-services /home/node/.ssh`; `/proc/mounts` | EROFS; all absent; only overlay `/`, tmpfs `/tmp`, `/work`, `/run/fv` (ro), the standard proc, sys and dev mounts, and, by name (S17 round 2, A-INIT): `/etc/resolv.conf`, `/etc/hostname` and `/etc/hosts` (ext4 binds from the VM disk), and exactly one `--init` bind at `/sbin/docker-init` or `/usr/sbin/docker-init` (seen as `/usr/sbin/docker-init`, ext4, `ro` [ran here: S17 r1 8, r2 8]). (S17 round 3) The probe checks the fstype and the options too: the `--init` bind must be ext4 and `ro`, and `/etc/resolv.conf`, `/etc/hostname` and `/etc/hosts` must each be ext4 and `ro` [ran here: S17 r3, log r3/03] |
| P7 | Network inside: interfaces; `/proc/net/route` and `/proc/net/ipv6_route`; `dns.lookup`; connect `1.1.1.1:443`; connect `192.168.5.2` and `host.docker.internal` on the embedded gateway's live port and on 11434 | only `lo`; no IPv4 route and no IPv6 route except on `lo` (S17 round 2, A-P7GW: under `--network none` there is no default gateway, so round 1's gateway connect was vacuous); every attempt fails. (S17 round 3, corrected by the lead) The `host.docker.internal` connects fail at name resolution, because docker writes no `host.docker.internal` entry into the container's `/etc/hosts` (P3 requires empty `ExtraHosts`) and DNS is unreachable; the connect stays as a check on `/etc/hosts` (under `--network host` it resolved and connected [ran here: S17 r3 verification]). The meaningful network check is the by-IP connect to `192.168.5.2` on the same ports, which P7 also makes (ENETUNREACH). Run it while a real listener is up on the gateway's Mac port, so that a pass means something [ran here: S17 r3, stand-in on Mac `127.0.0.1:47123`, log r3/03] |
| P8 | Env inside (PID 1's `/proc/1/environ`). A random `FV_CANARY_<rand>` is set in the docker CLI's env for this call | env keys equal the allowlist plus `HOSTNAME`, which docker sets (S17 round 2, A-ENV); the canary is absent |
| P9 | `/sys/fs/cgroup/pids.max`, `memory.max`, `cpu.max` | 256, 2147483648, `200000 100000`. A missing file fails (rootless on cgroup v1) |
| P10 | freevibe writes `~/.freevibe/sandbox-canary-<rand>`. Inside the container: `find / -name 'sandbox-canary-*'` (excluding /proc and /sys). vm-dedicated: the same search through `colima ssh` | not found anywhere |
| P11 | `sleep 600` container, `docker kill`, `inspect`, `rm -f`, then the label filter | stopped within 2 s; none left |
| P12 | `probe-<rand>/hello` is written by the host. The container reads it and writes `/work/back` with the nonce from `/run/fv/nonce`. The host reads `back` through `safe-fs` | content matches both ways; `back` is a regular file owned by the host user (virtiofs maps uid 1000 to `501:20` [ran here, spike B]). This catches a silent empty bind |
| P13 | vm-dedicated only. VM network, through `colima ssh -p freevibe`: `nft list table inet freevibe`; a TCP connect to `1.1.1.1:443`, to `192.168.5.2:<embedded gateway port>` and to `192.168.5.2:11434` (Ollama's default) | the table is present; every connect fails. (S17 round 2) The rule lines must equal the full rules of §15.6 exactly, and the `output` and `forward` policies must both be `drop`, so pull mode or a partial table fails [ran here: S17 r2 13, negative control] |
| P14 | (S17 round 2) vm-dedicated only. No guest port reaches the Mac. (a) Config: `limactl list colima-freevibe --json` (`LIMA_HOME=~/.freevibe/colima/_lima`) shows Lima's effective config. (b) Live: `lsof` on the host agent (`ha.pid`), every ssh mux on freevibe's control path, and freevibe's usernet daemon. The pids must be found first, because an empty `lsof` for a dead pid is not a pass | (a) the first two TCP/UDP rules of `.config.portForwards` are `ignore` for `127.0.0.1` and for `0.0.0.0` with `guestIPMustBeZero: false`, ports 1–65535, proto `any`; `.config.hostResolver.enabled` is false. (b) No TCP listener and no UDP socket, with two exceptions: the usernet daemon's TCP listener on `127.0.0.1:<sshLocalPort>` (Lima's SSH), and its connected UDP flows to `1.1.1.1:53` or `1.0.0.1:53`. Unix sockets (the docker and containerd forwards) are allowed. Failed on round 1's config, passed on every round-2 boot [ran here: S17 r2 03, 04, 08, 12, 16] |

**The lease.**
- **Minting.** `probe.ts` mints a `SandboxLease` only when every applicable item passes. It records the tier, grade, platform, arch, engine ID, VM identity (vm-dedicated), image ID and `probedAt`.
- **Grade.** It is `auto` only when all of these hold: tier `vm-dedicated`, platform `darwin`, arch `arm64`, P2, P13 and P14 (S17 round 2) passed and `UNATTENDED_GATE_PASSED === true`. Otherwise it is `attended`.
- **Loss is permanent.** `status()` turns "lost" on any docker error, an inspect mismatch, an engine ID change, a VM identity change, the VM stopping or a timeout. It never comes back: a new probe mints a new lease.
- **No other casts.** The arch test bans `as SandboxLease` and `<SandboxLease>` everywhere except `probe.ts` (Part C.3).

### 15.8 Network policy

- **v1: `--network none` for every container that sees project bytes**, for the whole run. There is no allowlist and no egress proxy.
- **The dedicated VM** has its own NAT network (needed for the C8 pull). Its nftables rules drop all egress outside C8 (§15.6, P13). (S17 round 2) During C8 they allow only DNS to `1.1.1.1`/`1.0.0.1` and public IPv4 `:443`, never `192.168.5.0/24` or other non-public ranges; no guest port is forwarded to the Mac (P14). A root escape into the VM can remove the rules; T18 says so.
- **The prompt note says so** (§15.13), so the model doesn't spend its budget on `npm install`.
- **The cards say so**: «En la copia no hay internet ni dependencias instaladas: muchas pruebas no podrán ejecutarse».
- **Later, the dependency step (S28)** follows the security design's shape exactly:
  - it runs before the model and never on resume;
  - the install container sees only `package.json` and the lockfile;
  - the command is chosen by freevibe from the lockfile, with `--ignore-scripts`;
  - every `resolved` URL must be `https` on an allowlisted registry host;
  - private, link-local and host-gateway egress is dropped in the VM;
  - the output is mounted read-only at `/work/node_modules`.

  Its copy must say that package scripts could send the copy to the internet if they ran. They don't run, because of `--ignore-scripts`.

### 15.9 Review and apply (S18, S22)

#### 15.9.1 Change set (`review/changes.ts`)

The change set is computed on the host while the copy is quiescent, from the parked copy when the session or run has ended. Its result is a `ChangeSetResult`; every refusal offers only `Descartar la copia` / `Discard the copy`.
1. Verify every `base/` file against `manifest.json` sha256. A mismatch refuses the review (`base-mismatch`): `La copia de referencia no coincide con lo guardado; descarta esta copia.` / `The reference copy doesn't match what was saved; discard this copy.`
2. **Walk the copy with `lstat` only, under caps.** Stop and refuse (`too-many-entries`) past 70,000 entries, and (`too-many-bytes`) past 2 GiB of `lstat` size. Nothing is opened during the walk, so a 1 TB sparse file or 100,000 empty files cost only the walk.
3. **Classify by `lstat` before any open.** A regular file whose `lstat` size is over 50 MB is `too-large` and is never opened or hashed. Symlinks and special files are blocked by type.
4. **Hash and quarantine.** Each remaining file is read once through `safe-fs` (`O_RDONLY|O_NOFOLLOW|O_NONBLOCK`, `fstat().isFile()`, dev/ino match) and hashed. Files that differ from the manifest are written to `result/<index>.bin`. Before writing, the sum of their sizes must fit: at least that sum plus 2 GB free, else refuse (`disk-space`). Past 20,000 changes, refuse (`too-many-entries`).
5. Compare with the manifest:
   - `added`: not in the manifest;
   - `modified`: the size or hash differs;
   - `deleted`: in the manifest and missing from the copy. **Deletions come only from the manifest**, never from a name inside the copy.
6. **Hash the real file now**, as `realSha256AtReview`, with the same hardened read (A13.3), so a FIFO or a huge file in the real project can't hang or bloat the review. A real file over 50 MB is recorded by `lstat` (size and mtime) instead of a hash.
7. Mark the change `conflict` when the real file's hash differs from the manifest. That means the user changed it after the copy was made.
8. Apply the block and flag tables (§15.9.2) to canonical names, against the **merged tree**: the real project's current listing plus every change in the set.
9. **Pre-selection.** An entry starts ticked only if it has no flag, no block and no conflict. For a result from an unattended run (`origin: "unattended"`), it must also have an extension in `SOURCE_DATA_EXTENSIONS` (`.js .jsx .ts .tsx .mjs .cjs .py .rb .go .rs .java .kt .swift .c .h .cpp .hpp .cs .php .html .css .scss .vue .svelte .md .mdx .txt .json .csv .svg`), so nothing unusual is applied by a quick `a` after a night away.

#### 15.9.2 Flag and block tables (`review/flags.ts`)

**Blocked: listed, never selectable, never written.** Enter on a blocked row shows its content read-only (text through SafeText; anything else as its size and type), so the user can recreate a legitimate file by hand. Matching runs on the merged tree (§15.9.1 step 8). The block list over-matches on purpose (Risk 16).

| Reason | Matches (canonical) | es | en |
|---|---|---|---|
| `git-dir` | any component `.git` | `dentro de .git: freevibe nunca lo cambia` | `inside .git: freevibe never changes it` |
| `git-metadata` | (a) an added or changed file named `head`, `commondir`, `gitdir` or `packed-refs`, at any depth; (b) any change inside a folder that, in the merged tree, holds a `head` file and either `objects` and `refs` entries (files or folders, empty ones included) or a `commondir` file. Git treats such a folder as a repository and reads its `config` [ran here: `HEAD` + `config` + `objects/` + `refs/` ran `core.fsmonitor` on `git status` in that folder and its subfolders, with empty `objects/` and `refs/`, with no parent repository, and spelled `head` + `CONFIG`] | `parece una carpeta interna de git: git podría ejecutar algo solo con entrar en ella` | `looks like git's internal folder: git could run something just by entering it` |
| `deny-list` | §4.5 | `archivo protegido: freevibe no lo escribe` | `protected file: freevibe doesn't write it` |
| `launcher` | `*.app/**`, `*.command`, `*.terminal`, `*.workflow/**`, `*.webloc`, `*.fileloc`, `*.inetloc`, `*.desktop`, `*.lnk`, `*.url`, `*.scf` | `se abre o se ejecuta con un doble clic` | `opens or runs with a double click` |
| `host-autorun` | **Package managers and builds:** `.pnpmfile.cjs`, `.pnpmfile.mjs`, `pnpm-workspace.yaml`, `.yarnrc`, `.yarnrc.yml`, `.yarn/plugins/**`, `.yarn/releases/**`, `bunfig.toml`, `binding.gyp`, `*.gypi`, `.pnp.cjs`, `.pnp.js`, `.pnp.loader.mjs`, `.pnp.data.json`, `patches/**`, `.cargo/config`, `.cargo/config.toml`, `**/gradle-wrapper.properties`, `.mvn/**`, `Directory.Build.props`, `Directory.Build.targets`, `sitecustomize.py`, `usercustomize.py`, `.githooks/**`, `.lfsconfig`. **Other AI tools and editors that run commands from project files:** `.claude/**`, `.mcp.json`, `.vscode/mcp.json`, `.gemini/**`, `.qwen/**`, `.codex/**`, `opencode.json`, `opencode.jsonc`, `.opencode/**`, `crush.json`, `.crush.json`, `.aider*`, `.continue/**`, `kilo.json`, `kilo.jsonc`, `.kilocode/**`, `.roo/**`, `.roomodes`, `.windsurf/**`, `.zed/**`, `*.code-workspace`, `.cursor/**` except `.cursor/rules/**`. [ran here by the red team: `.pnpmfile.cjs` ran under `pnpm install --offline --ignore-scripts`; read: npm runs `node-gyp rebuild` for a `binding.gyp` when there is no install script] | `tu ordenador lo ejecuta o lo carga solo (al instalar, al compilar o al abrir otra IA o tu editor)` | `your computer runs or loads it on its own (on install, on build, or when another AI tool or your editor opens)` |
| `excluded-path` | the copy-in rules (§15.5) would exclude the path (`node_modules`, `.venv`, `__pycache__`, `dist`, `build`, `.next`, `coverage`, deny list, at any depth); or an `added` path whose real target already exists and the copy-in rules exclude that target (symlink, special file, hard link, over 50 MB, gitignored). The copy never had what is there, so the change can't be reviewed against it; `npm run dev` would run a planted `node_modules/…/cli.js`, and Python would run a planted `.pth` | `freevibe no copió esto: no puede revisar qué cambiaría` | `freevibe didn't copy this, so it can't review what would change` |
| `executable-format` | by magic number: ELF `7f 45 4c 46`; Mach-O `fe ed fa ce`, `fe ed fa cf`, `ce fa ed fe`, `cf fa ed fe`; fat Mach-O or Java class `ca fe ba be`; PE `4d 5a`; wasm `00 61 73 6d`; a CPython bytecode header (a known magic followed by `0d 0a`). By extension: `.node`, `.so`, `.dylib`, `.dll`, `.exe`, `.pyc`, `.pyo`, `.class`, `.jar`, `.wasm`, `.bundle` [ran here by the red team: a `mod.cpython-314-darwin.so` next to an unchanged `mod.py` was loaded instead of it] | `programa ya compilado: no se puede revisar, y tu ordenador podría cargarlo en lugar de tu código` | `compiled program: it can't be reviewed, and your computer could load it instead of your code` |
| `symlink` | a symlink in the copy | `enlace simbólico: freevibe no copia enlaces` | `symbolic link: freevibe doesn't copy links` |
| `special-file` | FIFO, socket or device, in the copy or at the real target | `archivo especial` | `special file` |
| `name-collision` | the canonical path equals another change's path or an existing real path spelled differently (`Package.json` next to `package.json`) | `choca con «{other}» al ignorar mayúsculas: en tu ordenador sobrescribiría ese archivo` | `clashes with "{other}" when case is ignored: on your computer it would overwrite that file` |
| `short-name` | a component like `GIT~1` or `PACKAG~1.JSO` | `nombre corto de Windows: podría apuntar a otro archivo` | `Windows short name: it could point to another file` |
| `real-path-symlink` | any component of the real target path, **the last one included**, is a symlink or junction | `la carpeta de destino es un enlace en tu proyecto` | `the target folder is a link in your project` |
| `too-large` | `lstat` size over 50 MB (never opened), or text over 5 MB | `demasiado grande para revisarlo` | `too large to review` |
| `ignored` | new file matched by the baseline ignore rules (every ignore file in `manifest.ignoreFiles`, read from `base/` and composed per folder exactly like copy-in) **or** by the real project's current rules. The union over-matches on purpose | `ignorado por git` (collapsed group) | `ignored by git` |
| `review-incomplete` | the review could not gather every fact it needs: the real listing past its cap (copy-in's 200 000 entries; ignored, dependency and copy-in-skipped folders are listed but not entered) or the ignore-check budget, a folder it can't open, an entry it can't `lstat`, a `.gitignore` (or the repository's `info/exclude` / `core.excludesFile`, whose rules count as ignore rules too) it can't read or apply in full, or a baseline that can't be trusted (missing, foreign or tampered manifest or `base/`). Every change is blocked after any block of its own; deletions stay listed apart. The review never throws for these | `freevibe no pudo leer todo tu proyecto para revisarlo: no se aplica nada` | `freevibe couldn't read your whole project to review it, so nothing is applied` |

`tests/sandbox-flags-targets.test.ts` (S18) keeps the AI-tool part of `host-autorun` from drifting. The tools freevibe configures write their **home** config (for example `~/.aider.conf.yml` [ran here: `src/configure/targets/aider.ts`]), and each of them also reads a project-level file. The test holds a table from every file in `src/configure/targets/` to that project path. It fails when a target file appears that the table doesn't list, and it asserts that every listed path is `host-autorun`.

**Flagged: shown unselected; it must be opened with Enter before it can be selected; `a` never applies it.**

| Reason | Matches (canonical) | Inline risky lines | es | en |
|---|---|---|---|---|
| `deletion` | every deletion | – | `la IA lo borró` (group header `La IA borró {N} archivos`) | `the AI deleted it` (`The AI deleted {N} files`) |
| `binary` | a NUL in the first 8 KB, or invalid UTF-8, at any size | – | `binario: no se puede revisar línea a línea` | `binary: can't be reviewed line by line` |
| `package-manifest` | `package.json`, `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements*.txt`, `Pipfile`, `Gemfile`, `Cargo.toml`, `build.rs`, `go.mod`, `composer.json`, `package.yaml`, `package.yml`, `package.json5` | changed `scripts.*`, `bin`, `main`, `packageManager`, `workspaces`, `pnpm.*`, `overrides`, `resolutions`, `husky`, `simple-git-hooks`, `pre-commit`, `lint-staged`, and dependency or override specs that use `git:`, `file:`, `link:`, `npm:` aliases, `http:` or `https:` | `cambia lo que se ejecuta al instalar o al usar el proyecto` | `changes what runs when you install or use the project` |
| `lockfile` | `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `Cargo.lock`, `Gemfile.lock`, `go.sum` | changed `resolved` / source URLs | `cambia de dónde se descargan los paquetes` | `changes where packages are downloaded from` |
| `build-runner` | `Makefile`, `*.mk`, `justfile`, `Taskfile.yml`, `Rakefile`, `Dockerfile*`, `*compose*.yml`, `*compose*.yaml`, `.devcontainer/**` | – | `se ejecuta al compilar o arrancar el proyecto` | `runs when you build or start the project` |
| `ci` | `.github/**`, `.gitlab-ci.yml`, `.circleci/**`, `azure-pipelines.yml`, `Jenkinsfile`, `.travis.yml`, `bitbucket-pipelines.yml` | – | `se ejecuta en tu integración continua, con sus secretos` | `runs in your CI, with its secrets` |
| `editor-autorun` | `.vscode/**` (except `.vscode/mcp.json`, blocked), `.idea/**`, `.envrc`, `mise.toml`, `.mise.toml` and every mise config (`mise.*.toml`, `.config/mise/**`, `.mise/**`, `mise/config.toml`, `mise/conf.d/**`, `mise/tasks/**`, `mise-tasks/**`, `.config/mise.toml`), `*.nix`, `.husky/**`, `.pre-commit-config.yaml`, `[.]lefthook[-local].{yml,yaml,toml,json,jsonc}`, `.lefthook/**`, `.lefthook-local/**`, `[.]simple-git-hooks.*`, `.lintstagedrc*`, `.huskyrc*`, `husky.config.*`, `eslint.config.*`, `.eslintrc*`, `prettier.config.*`, `.prettierrc*` | `runOn`, `command` and `program` lines | `tu editor o git pueden ejecutarlo solos al abrir o guardar` | `your editor or git can run it by itself on open or save` |
| `git-adjacent` | `.gitattributes`, `.gitmodules`, `.gitconfig`, and **any changed file whose content parses as git config** with a `[core]`, `[alias]`, `[filter …]`, `[diff …]`, `[merge …]`, `[credential …]`, `[include]`, `[includeIf …]`, `[gpg …]`, `[sequence]`, `[url …]` or `[uploadpack]` section (a flag, not a block: ordinary INI files can have such sections; a git directory around it is blocked by `git-metadata`) | `filter`, `diff`, `merge`, `url` lines and the keys of those sections | `cambia cómo git trata tus archivos` | `changes how git handles your files` |
| `ignore-file` | `.gitignore`, `.npmignore`, `.dockerignore` | removed lines | `dejaría de ocultar archivos (como .env) a git` | `would stop hiding files (like .env) from git` |
| `instructions` | `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.cursor/rules/**`, `.clinerules`, `.windsurfrules`, `.goosehints` (instruction-only files steer an AI; files that make an AI run commands are `host-autorun`) | – | `cambia las instrucciones que freevibe u otras IA siguen` | `changes the instructions freevibe or other AI tools follow` |
| `exec-bit` | the copy's mode added an exec bit | – | `se volvió ejecutable: se aplica el contenido, no el permiso` | `became executable: the content is applied, not the permission` |
| `runs-on-host` | a `modified` file whose **real** mode has any x bit (`scripts/deploy.sh`, `bin/cli`, `gradlew`, `mvnw`): apply keeps the real mode, so new content lands executable; `server.js` at the root when the real `package.json` has no `start` script (`npm start` then runs `node server.js` [read: npm 11.11.1]). A flag, not a block, because "make me a server" is a core beginner request | – | `tu ordenador lo ejecuta como programa (o con npm start)` | `your computer runs it as a program (or with npm start)` |
| `called-by-hook` | a path the **real** project runs on its own (fail closed by construction, round 4): **every word** of every install-time script (`package.json` `preinstall`, `install`, `postinstall`, `prepare`, `preprepare`, `postprepare`, `prepublish`, `dependencies`, `pnpm:devPreinstall`, of the root, of workspace packages from their own folder and of ancestor workspace roots whose `workspaces` / `pnpm-workspace.yaml` reach the project), of every hook-manager key (`husky`, `simple-git-hooks`, `lint-staged`, `pre-commit`, `precommit`, `pre-push`, `gitHooks`, `config.ghooks`, `prisma`), of every command a hook source holds, read by its format (husky 4 `.huskyrc*`, lint-staged, simple-git-hooks, pre-commit, lefthook (`source_dir`, `source_dir_local`, `rc`), any `*.prisma`, `.npmrc`, `.yarnrc*`, `bunfig.toml`, `.envrc`, `.vscode/tasks.json`, hook files in `.husky`, `.githooks`, `.lefthook`, husky folders, `core.hooksPath` (`:(optional)` read as git reads it), `.git/hooks`), and of every non-inert value of the repository's git config; a word counts with the value after `=` of an option or assignment, quoted pieces and words with blanks read again, resolved as the runtimes do (`x`, `x.<ext>`, `x/index.<ext>`, `.` and folders by their `main`, `cd <dir>` before it, every piece of a command also below every other piece (folder options such as `pnpm -C <dir>`, `yarn --cwd <dir>`, `env -C <dir>`), absolute and `..` paths inside the root, through in-project links), a glob word as a pattern (bash brace groups `{a,b}` / `{1..3}` too), the folders a literal `PATH=` value or direnv `PATH_add` puts first as globs, a `command` / `entry` with its `args` and every string array of a structured config also read as one command, `$PWD` and VS Code's `${workspaceFolder}` as the root, a VS Code `cwd` and lefthook `root` as folders the commands run from; every word may name a package script, followed to a fixpoint (`npm run`, `run-s`, `"npm:x"`, script-name lists, globs); the hook file itself; any file added below a `core.hooksPath`, husky or lefthook `source_dir` folder, or **the folder of a code file named directly** (`x`, `x.<ext>`; not a folder's index or `main`) (what it loads next to it); every present change when such a source exists but can't be read, or is one the review doesn't model (a word with a variable, command substitution or bash `$'…'` / `$"…"` a program could run, or that even `echo` / `printf` run in a text or script that pipes or redirects into a command or a file anywhere (`exec > f` and `{ …; } | sh` included), a variable set by `read` / `for` / `mapfile` / `getopts` (and `PATH` set that way), an exported or prefixed unknown value, a command with more than 32 pieces, membership in an ancestor workspace (its siblings' scripts and its `.npmrc` / `.pnpmfile.cjs` are not modelled), lint-staged `-c` / `--config` / `--cwd`, a `cd` to an unknown folder, JS/TS hook configs and `.pnpmfile.*`, lefthook TOML, `extends` / `remotes`, a hook file whose `#!` is not a shell, a git config git would not parse or that `[include]`s another, a `core.hooksPath` with `~`, `%(prefix)`, another `:(` magic or no value, a repository above the root with hooks, a dependency spec that is neither a plain local path nor provably remote, an encoded or missing local target, a `workspaces` shape npm doesn't read, a manifest that isn't a JSON object, `package.yaml` / `package.json5`, a link a named path or a workspace or dependency reach goes through that can't be placed inside the root). Round 5 (S9R2) adds, as hook sources: `binding.gyp` and the `*.gypi` it includes (node-gyp runs them at install; every literal and `<!(…)` body, `<(module_root_dir)` as the package folder), `pnpm-workspace.yaml` settings and `pnpm.patchedDependencies`, mise configs, git hooks a manager generated (lefthook, pre-commit, husky 4) read as shell minus the manager's exact template lines, and the files of a task runner a hook runs (`make`: every make file; `just`, `task`, `deno`, `nx`); as names: workspace package names and bin names (`exports`, `bin`, `directories.bin`), npm script aliases and the lifecycle scripts `publish`, `pack`, `restart` and `version` run, wireit and run-script-os scripts, the parts of a `a:b` script word, Python modules (`-m a.b`, `from a import b`: `a/b.py`, `a/b/__init__.py`, `a/b/__main__.py`), `!`-prefixed values, quoted glob characters, and git transport URLs (`ext::…`, `<helper>::…`, also through `insteadOf`); and as unmodelled: an unquoted `~` at a word start or after `=` / `:`, a command fed by another one's output (a pipe, `<(…)`, `>(…)`, `xargs`, `parallel`, `find -exec`, `fd -x`, a `{}` word) unless it is a filter or every producer is a literal `echo` / `printf`, quoting nested past the cap, inline code that builds a path from pieces (`join`, `+`, `${…}` templates), a bare or non-literal `cd`, gyp variables and list commands, make expansions other than `$$` and `$(shell …)`, `define`, `.RECIPEPREFIX` and includes of other files, just interpolation, `#!` / `[script]` recipes and imports, mise templates other than `{{config_root}}`, Taskfile templates and `includes`, an open quote in a TOML or prisma file, a nested repository (any `.git` below the root) and a non-empty or unreadable `.git/modules`. Residual: what a hook-run script loads from outside its own folder (or a root-level one loads), and what tools a hook runs load by themselves (test runners, eslint and prettier configs and plugins): ordinary project code the user runs anyway (T20) | the script line that names it | `lo ejecuta un script que corre solo al instalar o al hacer commit` | `a script that runs on its own on install or commit runs it` |
| `tool-config` | `*.config.{js,cjs,mjs,ts,cts,mts}` (vite, next, tailwind, postcss, vitest, jest, playwright…), `babel.config.*`, `.babelrc*`, `*.gradle`, `*.gradle.kts`, `CMakeLists.txt`, `meson.build`, `conftest.py`, `*.tf`, `Podfile`, `Vagrantfile`, any `*.prisma` schema, dot-named JS/TS files (`.eslintrc.cjs`, `.mocharc.js`), `*.conf.{js,ts,…}`, `*.workspace.{js,ts,json}`, `gulpfile.*`, `gruntfile.*`, `tsconfig*.json`, `jsconfig.json`, `deno.json`, `deno.jsonc` | prisma `provider` lines | `tus herramientas y las extensiones del editor lo ejecutan como código` | `your tools and editor extensions run it as code` |

#### 15.9.3 Canonical names (`canonical.ts`)

`canonical(component)` works on one path component at a time:
1. NFKC.
2. Strip `\p{Default_Ignorable_Code_Point}`.
3. `toUpperCase().toLowerCase()`.
4. NFKC again.
5. On win32, strip trailing dots and spaces.

Short names (`/~\d+(\.[^.]{0,3})?$/`) are blocked, never resolved. The fold **over-matches on purpose**: over-matching only flags or blocks more.

- **Where it applies:** the `.git` skip, the deny list, both tables and apply, at copy-in and at apply.
- **Fixture rows** (`tests/sandbox-canonical.test.ts`):

  | Input | Canonical |
  |---|---|
  | `.GIT` | `.git` |
  | `.g‌it` (ZWNJ) | `.git` |
  | `．ｇｉｔ` (fullwidth) | `.git` |
  | `.git.` (win32) | `.git` |
  | `.git ` (win32) | `.git` |
  | `Package.json`, `PACKAGE.JSON` | `package.json` |
  | `.ENV` | `.env` |
  | `.e­nv` (soft hyphen) | `.env` |
  | `Straße` | `strasse` |
  | `Key` (Kelvin sign) | `key` |
  | `GIT~1` | short name |

  All rows pass in the prototype [ran here].
- **The apply test (macOS) also asserts the measured APFS behaviour.** Writing `.GIT/x` lands in `.git` [ran here]. `.gİt` (U+0130) is a different folder on APFS [ran here] and canonical does not fold it to `.git`. NTFS behaviour is [unverified].

#### 15.9.4 Review screen (`src/app/sandbox/review-view.ts`, the only minter of `ReviewedSelection`)

```
 ▍Resultado · «añade tests a slugify y arregla lo que falle»
   La IA dice (freevibe no lo ha comprobado): «He añadido 12 tests y corregido…»   d ver todo
   Comandos que ejecutó (registrados por freevibe): 9 · c ver
   Revisar con cuidado: no se aplican si no los abres y marcas tú
   [ ] package.json            +1 −0   cambia lo que se ejecuta al instalar o al usar el proyecto
                                       + "postinstall": "node scripts/setup.js"
   [ ] La IA borró 1 archivo
       [ ] src/old.js          −40
   Cambios normales
   [x] src/slugify.js          +6 −2
   [x] test/slugify.test.js    +48     nuevo
   No se pueden aplicar
   ✗ .GIT/config               dentro de .git: freevibe nunca lo cambia
   ✗ enlace-ssh                enlace simbólico: freevibe no copia enlaces
   Conflictos: los cambiaste tú después de empezar
   [ ] src/index.js            si lo eliges, la versión de la IA sustituye tus cambios
   ↑↓ mover · espacio marcar · Enter ver cambio · a aplicar marcados · c comandos · Esc
```

```
 ▍Result · "add tests for slugify and fix what fails"
   The AI says (freevibe hasn't checked this): "I added 12 tests and fixed…"   d see all
   Commands it ran (recorded by freevibe): 9 · c see
   Needs a careful look: not applied unless you open and select it
   [ ] package.json            +1 −0   changes what runs when you install or use the project
                                       + "postinstall": "node scripts/setup.js"
   [ ] The AI deleted 1 file
       [ ] src/old.js          −40
   Normal changes
   [x] src/slugify.js          +6 −2
   [x] test/slugify.test.js    +48     new
   Can't be applied
   ✗ .GIT/config               inside .git: freevibe never changes it
   ✗ ssh-link                  symbolic link: freevibe doesn't copy links
   Conflicts: you changed them after it started
   [ ] src/index.js            if you choose it, the AI's version replaces your changes
   ↑↓ move · space select · Enter see change · a apply selected · c commands · Esc
```

- **Space on an unopened flagged row** shows `Ábrelo con Enter antes de marcarlo.` / `Open it with Enter before selecting it.`
- **Opening a flagged file** shows the full diff, then `¿Marcar {path}?  1. No  2. Sí` / `Select {path}?  1. No  2. Yes`, with focus on No.
- **Opening a blocked file** shows its content read-only and `No se puede aplicar desde aquí. Si lo necesitas, créalo tú a mano después de leerlo.` / `It can't be applied from here. If you need it, create it yourself after reading it.`
- **Opening a conflict** shows the AI's version against the version the copy started from, then `Si lo marcas, la versión de la IA sustituye el archivo entero, también lo que cambiaste tú después.  1. No  2. Sí` / `If you select it, the AI's version replaces the whole file, including what you changed later.  1. No  2. Yes`, focus on No. There is no three-way merge in v1.
- **Model text that looks like a shell command.** When the "La IA dice" text holds a line that starts with a shell prompt, `npm`, `npx`, `pnpm`, `yarn`, `pip`, `curl`, `wget`, `brew`, `sudo`, `sh`, `bash`, `git`, `chmod` or contains `| sh` / `| bash`, the line below it reads `freevibe no ha ejecutado esto fuera de la copia. No lo pegues en tu terminal sin entender qué hace.` / `freevibe hasn't run this outside the copy. Don't paste it into your terminal without understanding what it does.`
- **`c`** lists every command freevibe recorded, with its exit code and time. These are facts. The model's summary appears only under the "La IA dice" line.
- **Apply confirm:** `Aplicar {N} archivos a {project} (sin git, sin commit):  1. Aplicar  2. Cancelar` / `Apply {N} files to {project} (no git, no commit):  1. Apply  2. Cancel`. It mints the `ReviewedSelection`.

#### 15.9.5 Apply (`review/apply.ts`)

- **Imports.** Runner, headless and `src/agent/unattended/**` never import this file (arch test). Its only input is a `ReviewedSelection`.
- **What each selected entry needs** before it is written:
  - the index exists, and `result/<index>.bin` hashes to `copySha256`;
  - the real file still hashes to `realSha256AtReview` (three-way re-check, hardened read); otherwise it is a conflict and is not written;
  - every component of the real target path, the last one included, is `lstat`ed from the project root down; any symlink or junction blocks with `real-path-symlink`, and a special file or a hard-linked file at the target blocks with `special-file` / `excluded-path`;
  - canonical checks are re-run against the real folder listing (`name-collision`);
  - **the merged-tree checks are re-run on the final selection** (`git-metadata` (b), `excluded-path`, `ignored`), because unticking or ticking entries changes the merged tree.
- **Writes.** Temp plus rename in the target folder. New files get `0o666 & ~umask`, and existing files keep their mode, so the exec bit is never applied. **Content only**: no symlinks, no modes, no ownership, no `.git`, no host git process.
- **Deletions** use `unlink` of the real file after the same hash check.
- **Undo.** The whole apply is one `/deshacer` entry, written through S3's `undo.ts`. It restores file content only; it can't undo what applied files did when something ran them (an install hook, a git command), and `apply.done` says so.
- **Applied entries** update the manifest baseline, so they don't show again. Unselected entries stay pending.
- **v1 has no git branch mode, no patch export and no auto-apply.**

### 15.10 Unattended runs (S23, S24)

#### 15.10.1 Preconditions (all must hold, or `/encargar` and `-p --sandbox --detach` refuse)

`/encargar` refuses with the matching card; `-p --sandbox --detach` exits with the code in brackets.

**Foreground `-p --sandbox` (no `--detach`)** needs only an active lease of any grade (else exit 5) plus preconditions 2–5. On grade `attended` it runs, refuses every command that needs approval, and exits 3 (§15.11).

1. The platform is darwin on arm64, the tier is `vm-dedicated`, and the lease grade is `auto`. That needs `UNATTENDED_GATE_PASSED` (S17) and P1–P14 [5] (P14 since S17 round 2).
2. The folder is trusted, the privacy notice was acknowledged, and the folder passes A13.8 [2].
3. No other unattended run holds a live `runner.lock` [2, `busy`], and no sandbox session is using freevibe's VM (`vm-users/` empty) [5, `vm-busy`], because the run recreates the VM (§15.6).
4. At least 5 GB plus twice the copy's size is free, and the copy is within its caps [5].
5. At least one route provider is ready **after** the billing filter (§15.10.2) [2].

Battery is not a precondition: `caffeinate -s` holds the Mac awake only on AC power, so an unplugged Mac sleeps and the run pauses (§15.10.4). The card says so.

#### 15.10.2 Budgets and pacing (`unattended/budget.ts`, `pacing.ts`)

- **Presets on the card:**
  - **«2 horas · hasta 200 peticiones*»** / "2 hours · up to 200 requests*", the default;
  - **«Hasta las 07:00 · hasta 600 peticiones*, 100 por hora»** / "Until 07:00 · up to 600 requests*, 100 per hour";
  - **«Personalizar»** / "Custom": 15 min to 12 h, 10 to 1,000 attempts, pace optional.
- **Whenever keyless Kilo is in the route** (alone or with other providers; this replaces the earlier rule that set a pace only when Kilo was the only provider), a Kilo-only pace is set too: `kiloPacePerHour`, default **60**, shown on the card (`Kilo sin clave: como mucho {N} por hora para este trabajo`) and editable under «Cambiar límites o IA». Kilo's 200 per hour is per IP, so this leaves most of the office's hour to everyone else.
- **Money.** Each provider in the catalog gets `billing: "never" | "possible" | "unknown"` (S23 amends `catalog/providers.json` and its schema). `possible`: the account can be charged when billing is on, as with Cloudflare on Workers Paid (freevibe's own catalog says extra use is billed [read: `catalog/providers.json`]) and Gemini keys in a billed Google Cloud project (not checked here). Providers that are `possible` or `unknown` are **left out** of the `RouteSnapshot` unless the user ticks `[ ] Usar también IA que pueden cobrar si tu cuenta tiene facturación ({providers})` / `[ ] Also use AIs that can charge if your account has billing ({providers})` on the card (unticked by default; Open question 8). A paid plan never returns a daily-limit error, so the quota logic alone would not stop the spending.
- **`*` footnote:** `* peticiones a las IA, contando reintentos; puede pasarse en 4 como mucho.` / `* AI requests, retries included; it can go over by 4 at most.`
- **What counts.** Upstream attempts, 429s included, counted from `attempt` events. The router retries up to `maxAttempts` = 5 per request (`freevibe/src/gateway/router.ts:460`), so a stop can overshoot by at most 4. The card states this. The bound holds only because every send, retries and summaries included, passes `beforeRequest` first (A13.6 one send function); S11's gate test proves it with a mock that answers 429 `retry-after: 1` forever.
- **`beforeRequest` (required) decides before every send**, in this order:
  1. `stop.request` exists or the user stopped the run → `stop: user`.
  2. `attemptsUsed ≥ maxAttempts` → `stop: requests`.
  3. `now ≥ deadline` → `stop: deadline`.
  4. The stuck detector fired → `stop: stuck`.
  5. Pace. Count `req` lines of every freevibe process in the usage event log over the last rolling 60 min. If the count is at or above the pace → `wait` until the oldest one leaves the window (`pace`).
  6. Kilo's shared hour. If the run's route includes Kilo without a key and either the log shows 180 or more Kilo attempts by any freevibe process in the last 60 min (20 are kept for the user's other sessions), or this run's own Kilo attempts in the last 60 min reach `kiloPacePerHour` → `wait` (`shared-hour`).
  7. Benches. If the log has `bench` lines from any process covering every provider in the route → `wait` until the earliest `until` (`bench`).
  8. Otherwise `allow`. The first time 90 % of the attempts or of the time is used, `landingNote: true`. The loop then appends one user note: `You are close to the limit for this task. Finish now: summarise what is done, what is left, and stop calling tools.`

  Steps 5–7 only read the existing append-only log (§8.2). They add no file to the gateway folder and no IPC.
- **The route is fixed** at start (`RouteSnapshot`). The runner's embedded gateway is built from that snapshot only, and the card lists every provider with its privacy badge.
- **The loop's step cap** for the run equals `maxAttempts`, so the §6.4 cap never asks.

#### 15.10.3 Every question answered without a human (`unattended/host.ts`)

| Ask | Answer |
|---|---|
| `askPermission` (any request) | `deny`, note `Nobody can approve this now.` Reached only when the lease is lost; grade `auto` never asks |
| `repeating` (§6.4, same call 3×) | first time: `tell` `You repeated the same call 3 times. Change approach, or finish and say what is blocking you.`; second time: `stop` → end `stuck` |
| `markup-leak` | first time: `retry-other-model`; second time: `stop` → end `stuck` |
| `quota` with `resetsAt` ≤ deadline | `wait-until resetsAt` |
| `quota` with no `resetsAt` (Kilo) | `wait-until now + 15 min`, then 30, then 60, 60…, while before the deadline |
| `quota` with a local model accepted on the card | `use-local` |
| `quota` past the deadline | `stop` → end `quota` |
| `add-key` | never (excluded by type, case 7) |
| 429 with a wait ≤ 120 s | unchanged (§6.7 countdown); the resend after it goes through `beforeRequest` like any send |

**Stuck detector** (`stuck.ts`, 0 requests):
- 12 consecutive steps with no file change and no new command;
- the same command with the same exit code 5 times;
- the disk-growth rule in §15.6.

#### 15.10.4 Runner, stop, keep-awake (`runner.ts`, `lock.ts`, `keep-awake.ts`, `notify.ts`)

- **Starting.** `/encargar` → card → Empezar. The app spawns `process.execPath dist/cli.js jobs run <id>` with `detached: true`, `stdio: "ignore"` and `unref()`. Closing the terminal does not stop it.
- **Foreground runs.** `-p --sandbox` without `--detach` runs in the foreground. SIGINT, SIGTERM and SIGHUP stop it and keep the work (exit 130). With `--detach` it prints the id and exits 0.
- **The runner owns:**
  - `runner.lock` (O_EXCL);
  - its own embedded gateway (a second gateway on Kilo's per-IP hour, which is why §15.10.2 steps 5–6 exist);
  - the probe, the loop with its `UnattendedHost`, and `status.json` (temp + rename after each step);
  - `progress.jsonl` (append);
  - polling `stop.request` every 1 s; it kills the running container and ends `user` within 2 s;
  - SIGTERM, treated the same as `stop.request`;
  - **a hard deadline timer** (not unref'd) at `deadline + 10 min`: it runs `docker kill` on every container labelled with this run's id, writes `end` with reason `deadline`, and exits. A run that is still alive past its deadline (a hung loop, a wait that never ended) is ended by this timer;
  - at start, the orphan sweep (§15.6) and the fresh VM (§15.6, unattended runs).
- **`freevibe jobs stop <id>` escalates.** It writes `stop.request`. After 5 s, if the run has not ended, it sends SIGTERM to the runner pid, but only if `ps -o lstart= -p <pid>` still equals `runner.lock`'s `pidStartedAt` (no signal to a reused pid). After 5 s more, SIGKILL. Then, from the CLI process itself, `docker kill` of every container labelled `freevibe.sandbox=<id>`, and the lock is released. A blocked runner event loop can't keep a run alive.
- **A stale lock** is one whose `startedAt` is before the last boot (`Date.now() − os.uptime()·1000`), whose hostname differs, or whose pid is gone or has a different start time. A stale lock is replaced, and that run shows as `interrupted`.
- **Keep awake (macOS).** `caffeinate -s -t <seconds to deadline + 600> -w <runnerPid>`. `-s` holds the Mac awake only on AC power [ran here: man page], so an unplugged laptop sleeps and the run pauses instead of draining the battery. `-t` ends the assertion after the deadline even if the runner hangs. Whether `-t` and `-w` combine as expected is [S17] (`pmset -g assertions`). Closing the lid sleeps the Mac either way. On wake, a clock jump of more than 60 s re-runs P1 (with the VM identity), P2, P11, P13 and P14 (S17 round 2). If any fails, the run ends `sandbox-lost` and waits for the user to resume it. Whether the VM resumes cleanly after sleep is [S17].
- **Notification.** Off by default; `/ajustes` → `Avisar al terminar`. It runs `osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "freevibe"' -e 'end run' <fixed text>`, with fixed strings only. No model or file text is ever passed.

#### 15.10.5 Resume (user-initiated only: `/trabajos` → Reanudar)

1. Move the parked copy back under `freevibeWorkRoot()`, recreate the VM as at start (§15.6), and re-probe in full (a new lease).
2. Rebuild the counters by replaying `progress.jsonl`: attempts, steps and stuck state. The original deadline stays. If it has passed, the option reads `Reanudar con 2 horas más`.
3. Load the session (S10, id = run id). Every tool call id with no result gets `interrupted: freevibe stopped before this finished`.
4. Re-read AGENTS.md from the **real** project.
5. Same `RouteSnapshot`.

#### 15.10.6 Finish

- **Recorded.** The runner writes the `end` event (reason plus the model's last text, redacted, at most 2 KB) and releases the lock.
- **The copy is parked** (§15.5) and **the VM stops** if no other user needs it.
- **The next app start in that project** shows the finished card (§15.12.4).
- **v1 has** no queue, no final check run by freevibe, no battery warning and no git branch apply. These are v1.1.

### 15.11 Commands, CLI and exit codes (when §15 ships)

| Command (alias) | Behaviour |
|---|---|
| `/aislar` (`/sandbox`) | Activation card (§15.12.2). It starts a new session in the copy. `/aislar no` (`off`) returns to a normal session; if the copy has unapplied changes, it offers `/aplicar` first. `/aislar preparar` (`setup`) creates freevibe's VM (§15.12.5). `/aislar borrar` (`remove`) deletes it after a confirm |
| `/encargar <tarea>` (`/delegate`) | Delegate card (§15.12.4), then the detached runner. Always copies the real project. If the current sandbox session has unapplied changes, it says `El trabajo empieza desde tu proyecto real, sin los cambios de la copia actual.` / `The task starts from your real project, without the current copy's changes.` |
| `/trabajos` (`/jobs`) | Runs with status, step, attempts and deadline. Enter opens a read-only live view that tails `progress.jsonl`; Esc leaves and the run continues. `s` stops (writes `stop.request`, confirm `¿Parar el trabajo? Lo hecho queda en la copia para revisarlo.  1. Parar  2. Seguir` / `Stop the task? The work so far stays in the copy for review.  1. Stop  2. Keep going`). `r` reviews. `x` discards the copy (confirm) |
| `/aplicar [id]` (`/apply`) | Review screen (§15.9.4) for the current copy or a finished run |

**CLI (`src/commands/jobs.ts`, `src/cli.ts`):**
- `freevibe -p "<tarea>" --sandbox [--detach] [--max-requests N] [--max-time 2h | --until HH:MM]`
  - `--sandbox` is incompatible with `--allow-edits` and `--allow-command` (exit 2).
  - On grade `attended` it runs, refuses commands that need approval, and exits 3.
- `freevibe jobs list | status [id] | stop <id> | log <id> [--follow]`. `jobs run <id>` is internal and hidden.
  - Every string `jobs` prints from `progress.jsonl`, `status.json` or `run.json` (task, model text, commands, tool summaries, provider names) goes through `stripTerminal` and then `safeLabel`, so OSC 52 clipboard writes, OSC 8 links and title escapes in model text never reach the terminal. `tests/jobs-cli.test.ts` runs the T4 fuzz corpus through every `jobs` output field.
  - `stop` escalates as in §15.10.4.
- Headless never applies. It ends with `Resultado en la copia aislada, sin aplicar. Abre freevibe en esta carpeta y escribe /aplicar.` / `The result is in the sandboxed copy, not applied. Open freevibe in this folder and type /apply.`

| Exit | Meaning |
|---|---|
| 0 | Finished (the AI says it is done, or it stopped with a question). With `--detach`: started |
| 1 | Unexpected error; the copy is kept |
| 2 | Precondition: flags, folder, trust, another run active, no provider ready |
| 3 | An action needed approval that nobody could give (grade `attended`) |
| 4 | Quota did not come back before the deadline |
| 5 | Sandbox unavailable before start; **nothing ran** |
| 6 | A run limit stopped it: requests, time, or no progress |
| 7 | Sandbox lost mid-run; the work is kept and resumable |
| 130 | Stopped by the user |

### 15.12 Copy ({en, es}; es-ES first in code; all strings in `src/app/sandbox/copy.ts` through `ui()`)

#### 15.12.1 Tier labels (header, persistent footer badge, `/estado`, cards)

| Key | es | en |
|---|---|---|
| `tier.vm-dedicated` | `máquina virtual de freevibe, que solo ve las copias de freevibe` | `freevibe's virtual machine, which only sees freevibe's copies` |
| `tier.container-shared-vm` | `contenedor en una máquina virtual que puede ver tu carpeta personal` | `container in a virtual machine that can see your home folder` |
| `tier.container-host-kernel` | `contenedor que comparte el sistema de tu ordenador` | `container that shares your computer's operating system` |
| `tier.rootful` (appended) | `si algo escapara del contenedor, tendría permisos de administrador` | `if something escaped the container, it would have administrator rights` |
| `tier.unverified` (appended on linux and win32) | `sin verificar en este sistema` | `not verified on this system` |
| `badge.vm-dedicated` | `● aislado · VM de freevibe · comandos sin internet` | `● sandboxed · freevibe VM · commands offline` |
| `badge.container-shared-vm` | `● aislado · VM que ve tu carpeta · comandos sin internet` | `● sandboxed · VM sees your home · commands offline` |
| `badge.container-host-kernel` | `● aislado · contenedor · sin verificar` | `● sandboxed · container · unverified` |
| `badge.short` (under 60 columns, every tier except host-kernel) | `● aislado · comandos sin internet` | `● sandboxed · commands offline` |
| `badge.working` | `● trabajando solo · {n}/{max} pet.* · hasta las {HH:MM}` | `● working alone · {n}/{max} req.* · until {HH:MM}` |

- **The badge is never dropped** on narrow terminals, like the privacy badge (§7.9). It shows next to the AI's privacy badge, so "no internet" is always said of **commands**: a beginner must not read it as "my code doesn't leave my computer".
- **Tool cards** add `en la copia` / `in the copy`.
- **The `Carpeta` header row** reads `copia de {project} · {tier label} · comandos sin internet`.

#### 15.12.2 Activation card (`/aislar`)

```
 ▍Copia aislada
   La IA trabajará en una copia de esta carpeta. Sus comandos se ejecutarán sin internet,
   en {tier label}. La IA sigue en internet y lee lo que hay en la copia.
   Tu proyecto no cambia hasta que revises el resultado y lo apliques con /aplicar.
   Empieza una conversación nueva; la de ahora queda en /reanudar.
   No se copian: .env y claves que freevibe reconoce ({n}) · ignorados por git ({n}) · .git · node_modules · enlaces ({n})
   Los comandos no tienen internet ni dependencias instaladas: muchas pruebas no podrán ejecutarse.
   {disk.other-volume}
   Protege    {protects.<tier>}
   No protege {notprot.common}{notprot.<tier>}{notprot.flaw.<tier>}
   {attended.<tier>}
   › 1. Activar     2. Cancelar
```

```
 ▍Sandboxed copy
   The AI will work on a copy of this folder. Its commands will run with no internet,
   in {tier label}. The AI itself is still online and reads what is in the copy.
   Your project doesn't change until you review the result and apply it with /apply.
   A new conversation starts; the current one stays in /resume.
   Not copied: .env and keys freevibe recognises ({n}) · ignored by git ({n}) · .git · node_modules · links ({n})
   Commands have no internet and no installed dependencies: many tests won't be able to run.
   {disk.other-volume}
   Protects       {protects.<tier>}
   Doesn't protect {notprot.common}{notprot.<tier>}{notprot.flaw.<tier>}
   {attended.<tier>}
   › 1. Turn on     2. Cancel
```

| Key | es | en |
|---|---|---|
| `disk.other-volume` (only when the project is on another disk than the copies) | `Tu proyecto está en otro disco: la copia ocupará unos {size} en este, hasta 30 días.` | `Your project is on another disk: the copy will take about {size} on this one, for up to 30 days.` |
| `protects.vm-dedicated` | `tu proyecto (hasta que apliques), tus claves y archivos protegidos, y tus carpetas (la máquina virtual solo ve las copias de freevibe). Los comandos no tienen internet ni acceso a tu red.` | `your project (until you apply), your keys and protected files, and your folders (the virtual machine only sees freevibe's copies). Commands have no internet and no access to your network.` |
| `protects.container-*` | `tu proyecto (hasta que apliques) y tus claves y archivos protegidos. Los comandos no tienen internet ni acceso a tu red.` | `your project (until you apply) and your keys and protected files. Commands have no internet and no access to your network.` |
| `notprot.common` | `lo que la IA lee de la copia, que va a su proveedor (algunas IA gratis lo guardan y entrenan con ello); archivos con datos que freevibe no reconoce como secretos, como config.prod.json (no dejes datos de clientes en el proyecto); el código que apliques, que ejecutarás tú.` | `what the AI reads from the copy, which goes to its provider (some free AIs keep it and train on it); files with data freevibe doesn't recognise as secrets, like config.prod.json (don't keep client data in the project); code you apply, which you will run.` |
| `notprot.vm-dedicated` | ` Si algo escapara del contenedor, tendría la red de la máquina virtual (internet y servicios de tu ordenador como Ollama) y las copias de freevibe en uso.` | ` If something escaped the container, it would have the virtual machine's network (the internet and services on your computer such as Ollama) and the freevibe copies in use.` |
| `notprot.flaw.vm` (vm-dedicated, container-shared-vm) | ` Un fallo de seguridad en Docker o en la máquina virtual: el aislamiento reduce el riesgo, no lo elimina.` | ` A security flaw in Docker or the virtual machine: isolation reduces the risk, it doesn't remove it.` |
| `notprot.flaw.kernel` (container-host-kernel) | ` Un fallo de seguridad en Docker o en el sistema: el aislamiento reduce el riesgo, no lo elimina.` | ` A security flaw in Docker or the operating system: isolation reduces the risk, it doesn't remove it.` |
| `notprot.container-shared-vm` | ` Tus carpetas: la máquina virtual puede verlas; si algo escapara del contenedor, llegaría a ellas.` | ` Your folders: the virtual machine can see them; if something escaped the container, it would reach them.` |
| `notprot.container-host-kernel` | ` Tus carpetas: el contenedor comparte el sistema de tu ordenador; si algo escapara, tendría tus permisos.` | ` Your folders: the container shares your computer's operating system; if something escaped, it would have your permissions.` |
| `attended.container-shared-vm` on macOS | `Los comandos te seguirán pidiendo permiso. Para que la IA trabaje sola hace falta la máquina virtual de freevibe: /aislar preparar.` | `Commands will still ask first. To let the AI work alone you need freevibe's virtual machine: /sandbox setup.` |
| `attended.container-shared-vm` on win32, `attended.container-host-kernel` | `Los comandos te seguirán pidiendo permiso. En este sistema, trabajar sola aún no está disponible.` | `Commands will still ask first. Working alone isn't available on this system yet.` |
| `attended.vm-dedicated` | (empty) | (empty) |

#### 15.12.3 The §5.3 once-per-session line, per tier (full sentences; render test)

| Tier | es | en |
|---|---|---|
| `vm-dedicated` | «En modo aislado los comandos se ejecutan en una copia de tu proyecto, sin internet, dentro de la máquina virtual de freevibe, que solo ve las copias de freevibe: no tienen acceso a tus otras carpetas ni a tus claves. La IA sigue en internet y lee lo que hay en la copia. Un fallo de seguridad en Docker o en la máquina virtual podría saltarse esto.» | "In sandboxed mode commands run on a copy of your project, with no internet, inside freevibe's virtual machine, which only sees freevibe's copies: they have no access to your other folders or your keys. The AI itself is still online and reads what is in the copy. A security flaw in Docker or the virtual machine could get around this." |
| `container-shared-vm` | «En modo aislado los comandos se ejecutan en una copia de tu proyecto, sin internet, en un contenedor. La máquina virtual que lo contiene puede ver tu carpeta personal: si algo escapara del contenedor, llegaría a tus archivos. La IA sigue en internet. Por eso te sigo pidiendo permiso.» | "In sandboxed mode commands run on a copy of your project, with no internet, in a container. The virtual machine around it can see your home folder: if something escaped the container, it would reach your files. The AI itself is still online. That's why I still ask first." |
| `container-host-kernel` | «En modo aislado los comandos se ejecutan en una copia de tu proyecto, sin internet, en un contenedor que comparte el sistema de tu ordenador (sin verificar en este sistema). Si algo escapara del contenedor, tendría tus permisos. La IA sigue en internet. Por eso te sigo pidiendo permiso.» | "In sandboxed mode commands run on a copy of your project, with no internet, in a container that shares your computer's operating system (not verified on this system). If something escaped the container, it would have your permissions. The AI itself is still online. That's why I still ask first." |

Render test: `no tienen acceso a tus otras carpetas` / `no access to your other folders` appears only in the `vm-dedicated` row.

#### 15.12.4 Delegate card, watching, finish

```
 ▍Encargar un trabajo (trabaja sola, sin preguntarte)
   Tarea      «{task}»
   Dónde      copia de {project} · máquina virtual de freevibe, que solo ve las copias de freevibe ·
              comandos sin internet; la IA sigue en internet
   Hará       cambiar archivos y ejecutar comandos en la copia, sin pedirte permiso
   Límites    2 horas · hasta 200 peticiones* · comandos de 2 min como mucho
   Antes      vuelvo a crear la máquina virtual (unos {s} s)
   IA         fija para este trabajo: {provider} {badge}, …
              Kilo sin clave: 200 peticiones por hora para toda tu red; este trabajo usará como mucho {K} por hora
              [ ] Usar también IA que pueden cobrar si tu cuenta tiene facturación ({providers})
   Sin cupo   espera a que vuelva hasta las {HH:MM}; si no vuelve, para
   Protege    tu proyecto (hasta que apliques), tus claves y tus carpetas (la máquina virtual solo ve
              las copias de freevibe); los comandos no tienen internet ni acceso a tu red
   No protege lo que la IA lee de la copia, que llega a su proveedor; archivos con datos que freevibe
              no reconoce como secretos; el código que apliques, que ejecutarás tú; tu uso gratis, que
              se gasta aunque no estés; cargos en IA de pago si marcas la casilla; un fallo de seguridad
              en Docker o en la máquina virtual (si algo escapara, tendría internet y servicios de tu
              ordenador como Ollama)
   Si cierras esta ventana, sigue trabajando. Solo mantengo el ordenador despierto si está enchufado:
   desenchufado, o al cerrar la tapa, se duerme y el trabajo se pausa (no gasta la batería). Al despertar vuelvo a comprobar el aislamiento: si falla,
   lo paro y podrás reanudarlo tú.
   * contando reintentos; puede pasarse en 4 como mucho.
   › 1. Empezar   2. Cambiar límites o IA   3. Cancelar
```

en: `Delegate a task (works alone, without asking you)` · `Task` · `Where  copy of {project} · freevibe's virtual machine, which only sees freevibe's copies · commands offline; the AI itself is online` · `It will  change files and run commands in the copy, without asking` · `Limits  2 hours · up to 200 requests* · commands of 2 min at most` · `First  I recreate the virtual machine (about {s} s)` · `AI  fixed for this task: …` · `Kilo without a key: 200 requests per hour for your whole network; this task will use at most {K} per hour` · `[ ] Also use AIs that can charge if your account has billing ({providers})` · `No quota  waits for it until {HH:MM}; if it doesn't come back, stops` · `Protects  your project (until you apply), your keys and your folders (the virtual machine only sees freevibe's copies); commands have no internet and no access to your network` · `Doesn't protect  what the AI reads from the copy, which reaches its provider; files with data freevibe doesn't recognise as secrets; code you apply, which you will run; your free usage, which is spent while you're away; charges from paid AIs if you tick the box; a security flaw in Docker or the virtual machine (if something escaped, it would have the internet and services on your computer such as Ollama)` · `If you close this window, it keeps working. I keep the computer awake only while it's plugged in: unplugged, or with the lid closed, it sleeps and the task pauses (it doesn't drain the battery). When it wakes I check the isolation again: if that fails, I stop it and you can resume it.` · `* retries included; it can go over by 4 at most.` · `1. Start  2. Change limits or AI  3. Cancel`

(S17 round 2) `{s}` is **25**: a fresh VM (`delete --data`, start, sha check, load) took 22.45–23.3 s on this Mac [ran here: S17 r2 16].

The billing line appears only when the route has a provider with `billing` `possible` or `unknown`; the `Kilo` line only when keyless Kilo is in the route.

After Empezar: `Trabajo en marcha. Puedes cerrar esta ventana. Para verlo: /trabajos o «freevibe jobs status».` / `Task running. You can close this window. To watch it: /jobs or "freevibe jobs status".`

| Key | es | en |
|---|---|---|
| `end.done` | `La IA dice que ha terminado.` | `The AI says it has finished.` |
| `end.requests` | `Paró al llegar a tu límite de {N} peticiones.` | `It stopped at your limit of {N} requests.` |
| `end.deadline` | `Paró a las {HH:MM}, la hora límite que pusiste.` | `It stopped at {HH:MM}, the time limit you set.` |
| `end.quota` | `La IA gratis no volvió antes de la hora límite.` | `The free AI didn't come back before the time limit.` |
| `end.stuck` | `Paró porque no avanzaba.` | `It stopped because it wasn't making progress.` |
| `end.user` | `La paraste tú.` | `You stopped it.` |
| `end.sandbox-lost` | `La copia aislada dejó de responder o cambió. freevibe no ejecutó ningún comando fuera de la copia. Puedes reanudarlo.` | `The sandboxed copy stopped responding or changed. freevibe ran no command outside the copy. You can resume it.` |
| `end.error` | `Paró por un error inesperado. Lo hecho se guarda para revisarlo; detalles: «freevibe jobs log {id}».` | `It stopped because of an unexpected error. The work is kept for review; details: "freevibe jobs log {id}".` |
| `model.says` | `La IA dice (freevibe no lo ha comprobado):` | `The AI says (freevibe hasn't checked this):` |
| `wait.quota` | `En pausa hasta las {HH:MM}: se acabó {provider} gratis.` | `Paused until {HH:MM}: {provider}'s free use ran out.` |
| `wait.pace` | `En pausa hasta las {HH:MM}: vas a {N} peticiones por hora, el ritmo que elegiste.` | `Paused until {HH:MM}: you're at {N} requests per hour, the pace you chose.` |
| `wait.shared-hour` | `En pausa hasta las {HH:MM}: Kilo sin clave está cerca de 200 peticiones esta hora en este ordenador.` | `Paused until {HH:MM}: keyless Kilo is close to 200 requests this hour on this computer.` |
| `finished.card.title` | `Trabajo terminado mientras no estabas` | `Task finished while you were away` |
| `finished.card.files` | `En la copia: {c} cambiados, {n} nuevos · {f} para revisar con cuidado · {b} que no se pueden aplicar · tu proyecto no ha cambiado` | `In the copy: {c} changed, {n} new · {f} need a careful look · {b} can't be applied · your project hasn't changed` |
| `finished.card.options` | `1. Revisar y aplicar   2. Más tarde   3. Descartar la copia` | `1. Review and apply   2. Later   3. Discard the copy` |
| `interrupted` | `Un trabajo se interrumpió (freevibe se cerró o el ordenador se apagó). 1. Revisar lo hecho  2. Reanudar (vuelvo a comprobar el aislamiento)  3. Descartar la copia` | `A task was interrupted (freevibe closed or the computer shut down). 1. Review what's done  2. Resume (I'll check the isolation again)  3. Discard the copy` |
| `apply.done` | `Aplicados {N} archivos. /deshacer devuelve su contenido anterior, pero no deshace lo que esos archivos hayan ejecutado.` | `Applied {N} files. /undo restores their previous content, but it can't undo anything those files ran.` |
| `notify.done` | `freevibe: un trabajo ha terminado. Abre freevibe para revisarlo.` | `freevibe: a task has finished. Open freevibe to review it.` |
| `busy` | `Ya hay un trabajo en marcha («{task}»). Espera a que acabe o páralo en /trabajos.` | `A task is already running ("{task}"). Wait for it to finish or stop it in /jobs.` |
| `vm-busy` (`/aislar` during a run) | `La máquina virtual de freevibe está ocupada con un trabajo («{task}»). Espera a que acabe o páralo en /trabajos.` | `freevibe's virtual machine is busy with a task ("{task}"). Wait for it to finish or stop it in /jobs.` |
| `vm-busy` (`/encargar` during a session) | `La máquina virtual de freevibe está en uso por una copia aislada. Ciérrala con /aislar no y vuelve a intentarlo.` | `freevibe's virtual machine is in use by a sandboxed copy. Close it with /sandbox off and try again.` |
| `wait.vm-slot` | `Esperando a que termine un comando de otra copia aislada…` | `Waiting for a command in another sandboxed copy to finish…` |
| `disk.guard` | `Paré el comando: la copia estaba llenando el disco.` | `I stopped the command: the copy was filling the disk.` |
| `model.says.command` | `freevibe no ha ejecutado esto fuera de la copia. No lo pegues en tu terminal sin entender qué hace.` | `freevibe hasn't run this outside the copy. Don't paste it into your terminal without understanding what it does.` |
| `review.refused.too-many` | `La copia tiene demasiados cambios para revisarlos ({n}). Solo se puede descartar.` | `The copy has too many changes to review ({n}). It can only be discarded.` |
| `review.refused.too-big` | `Los cambios de la copia ocupan demasiado para revisarlos ({size}). Solo se puede descartar.` | `The copy's changes are too big to review ({size}). It can only be discarded.` |
| `review.refused.disk` | `No hay espacio para revisar los cambios ({free} libres). Libera espacio o descarta la copia.` | `There isn't enough space to review the changes ({free} free). Free some space or discard the copy.` |
| `review.refused.not-quiescent` | `No puedo confirmar que la copia esté parada: {engine} no responde. Reinicia el ordenador y vuelve a /aplicar.` | `I can't confirm the copy has stopped: {engine} isn't responding. Restart the computer and come back to /apply.` |

The step-cap message (§6.4) gains, when §15 ships and grade `auto` is available: `… escribe «sigue» para continuar, o /encargar para que siga sola en una copia aislada.` / `… type "continue" to go on, or /delegate to let it carry on alone on a sandboxed copy.` A one-time tip under the first amber or red prompt: `Consejo: con /aislar los comandos se ejecutan en una copia, sin internet.` / `Tip: with /sandbox, commands run on a copy with no internet.` Neither appears on the first-run card.

#### 15.12.5 Prepare card (`/aislar preparar`)

```
 ▍Preparar la máquina virtual de freevibe (una vez)
   Para que la IA pueda trabajar sola, freevibe crea con Colima una máquina virtual solo para
   sus comandos, separada de tus otros contenedores: 2 CPU · 3 GB de memoria · hasta 20 GB de disco.
   Solo verá la carpeta de copias de freevibe, no tus otras carpetas. Solo usa internet para
   descargar su imagen; después freevibe se lo corta (los comandos nunca lo tienen).
   Descargas: la imagen de la máquina virtual (unos 330 MB, medido con Colima 0.10) y la imagen
   de Linux con Node 24 (unos 81 MB comprimidos, dato de Docker Hub). Solo la primera vez.
   freevibe la enciende cuando la necesita y la apaga al terminar. Se borra con /aislar borrar.
   › 1. Crear     2. Cancelar
```

en: `Set up freevibe's virtual machine (once)` · `To let the AI work alone, freevibe uses Colima to create a virtual machine just for its commands, separate from your other containers: 2 CPUs · 3 GB of memory · up to 20 GB of disk.` · `It will only see freevibe's copies folder, not your other folders. It uses the internet only to download its image; then freevibe cuts it off (commands never have it).` · `Downloads: the virtual machine image (about 330 MB, measured with Colima 0.10) and a Linux image with Node 24 (about 81 MB compressed, Docker Hub's figure). Only the first time.` · `freevibe turns it on when needed and off when done. Remove it with /sandbox remove.` · `1. Create  2. Cancel`

If a download already happened, its line is dropped. If the VM image is cached locally (`-i`), the 330 MB line reads `ya está en tu ordenador` / `already on your computer`. A last line states the local copy of the Linux image that unattended runs load: `Guarda una copia de la imagen en tu ordenador: unos {size}.` / `Keeps a copy of the image on your computer: about {size}.` ({size} measured at prepare time).

#### 15.12.6 No-backend and engine cards (GUI first; never "type brew install")

| Situation | es | en |
|---|---|---|
| C7 engine stopped ((S17 round 2) 15 → 20 s: cold starts of freevibe's VM took 17.1–21.5 s [ran here]) | `{engine} está apagado. ¿Lo enciendo? Tarda unos 20 s y también arranca los contenedores que tengas configurados para arrancar solos. freevibe no lo apagará.  1. Encender  2. Ahora no` | `{engine} is off. Turn it on? It takes about 20 s and also starts the containers you have set to start on their own. freevibe won't turn it off.  1. Turn on  2. Not now` |
| C8 image missing | `Hace falta descargar una vez la imagen de Linux con Node 24 (unos 81 MB comprimidos, dato de Docker Hub). ¿Descargarla?  1. Descargar  2. No` | `freevibe needs to download a Linux image with Node 24 once (about 81 MB compressed, Docker Hub's figure). Download it?  1. Download  2. No` |
| C9 macOS, nothing installed | `Para trabajar en una copia aislada hace falta Docker Desktop o Colima (gratis). No he encontrado ninguno.  1. Seguir en modo normal ({mode.line})  2. Ver cómo instalar Docker Desktop (se abre la web; instalador con ventanas; necesita permisos de administrador; tamaño sin medir)  3. Cancelar` | `To work on a sandboxed copy you need Docker Desktop or Colima (free). I didn't find either.  1. Keep working in normal mode ({mode.line})  2. See how to install Docker Desktop (opens the web; a windowed installer; needs administrator rights; size not measured)  3. Cancel` |
| C9b licence (under C9) | `Docker Desktop es gratis para uso personal y para empresas de menos de 250 empleados y menos de 10 millones de dólares de facturación al año (según Docker; compruébalo).` | `Docker Desktop is free for personal use and for companies under 250 employees and under $10 million in yearly revenue (according to Docker; please check).` |
| C11 macOS, `/aislar preparar`, Homebrew present, no Colima | `Para que trabaje sola hace falta Colima (gratis). ¿Lo instalo con Homebrew? Ejecutaré «brew install colima docker» y verás lo que hace; tarda unos minutos; tamaño sin medir.  1. Instalar  2. Ver los pasos en la web  3. Cancelar` | `To let it work alone you need Colima (free). Install it with Homebrew? I'll run "brew install colima docker" and you'll see what it does; it takes a few minutes; size not measured.  1. Install  2. See the steps on the web  3. Cancel` |
| C12 macOS, no Homebrew | `Para que trabaje sola hace falta Colima, que se instala con Homebrew. Te abro una guía paso a paso: en un Mac con Apple Silicon, el primer paso es el instalador de Homebrew (.pkg) que se abre con doble clic; puede pedirte la contraseña de administrador. Luego vuelve y escribe /aislar preparar.  1. Abrir la guía  2. Cancelar` | `To let it work alone you need Colima, which installs with Homebrew. I'll open a step-by-step guide: on a Mac with Apple Silicon, the first step is Homebrew's installer (.pkg), which opens with a double click; it may ask for an administrator password. Then come back and type /sandbox setup.  1. Open the guide  2. Cancel` |
| C13 Windows | `En Windows la copia aislada usa Docker Desktop y está sin verificar: puede no funcionar. Trabajar sola no está disponible en Windows.  1. Seguir en modo normal ({mode.line})  2. Ver cómo instalar Docker Desktop (necesita permisos de administrador, Windows 10 u 11 de 64 bits, la virtualización activada, WSL 2 y reiniciar; tamaño sin medir)  3. Cancelar` | `On Windows the sandboxed copy uses Docker Desktop and isn't verified: it may not work. Working alone isn't available on Windows.  1. Keep working in normal mode ({mode.line})  2. See how to install Docker Desktop (needs administrator rights, 64-bit Windows 10 or 11, virtualization turned on, WSL 2 and a restart; size not measured)  3. Cancel` |
| C14 Linux | `En Linux la copia aislada usa Docker Engine y está sin verificar. Trabajar sola no está disponible en Linux. freevibe nunca pide permisos de administrador.  1. Seguir en modo normal ({mode.line})  2. Ver cómo instalar Docker Engine  3. Cancelar` | `On Linux the sandboxed copy uses Docker Engine and isn't verified. Working alone isn't available on Linux. freevibe never asks for administrator rights.  1. Keep working in normal mode ({mode.line})  2. See how to install Docker Engine  3. Cancel` |
| C10 refused | `✗ No se puede aislar: {reason}. freevibe no ejecutó ningún comando fuera de la copia. Sigues en modo normal: {mode.line}. Detalles: /estado` | `✗ Can't sandbox: {reason}. freevibe ran no command outside the copy. You stay in normal mode: {mode.line}. Details: /status` |
| `mode.line`, mode Preguntar | `te pido permiso antes de cambiar archivos y antes de los comandos, salvo unos pocos de solo consulta` | `I ask before changing files and before commands, except a few read-only ones` |
| `mode.line`, mode Editar sin preguntar | `cambio archivos sin preguntar y te pido permiso antes de los comandos, salvo unos pocos de solo consulta` | `I change files without asking and ask before commands, except a few read-only ones` |
| `mode.line`, mode Solo plan | `no cambio archivos y solo ejecuto unos pocos comandos de consulta` | `I don't change files and only run a few read-only commands` |
| reasons | `no hay Docker ni Colima` · `{engine} está apagado` · `el motor de Docker es remoto: tu proyecto saldría de tu ordenador` · `falta la imagen` · `la imagen no coincide con la esperada` · `la prueba {Pn} ({name}) falló` · `trabajar sola aún no está disponible aquí` · `la carpeta no es válida: {folder reason}` · `el proyecto es demasiado grande para copiarlo ({files} archivos, {size})` · `queda poco disco ({free} libres)` · `ya hay un trabajo en marcha` · `la máquina virtual de freevibe está ocupada` · `un archivo del proyecto cambió mientras se copiaba; vuelve a intentarlo` · `este Mac (Intel) aún no es compatible con la copia aislada` | `there's no Docker or Colima` · `{engine} is off` · `the Docker engine is remote: your project would leave your computer` · `the image is missing` · `the image doesn't match the expected one` · `the {Pn} check ({name}) failed` · `working alone isn't available here yet` · `the folder isn't valid: {folder reason}` · `the project is too large to copy ({files} files, {size})` · `disk space is low ({free} free)` · `a task is already running` · `freevibe's virtual machine is busy` · `a project file changed while it was being copied; try again` · `this Mac (Intel) isn't supported by the sandboxed copy yet` |
| folder reasons | `es tu carpeta personal` · `es la raíz del disco` · `es una carpeta del sistema` · `está dentro de la carpeta de freevibe` · `está dentro de la carpeta de copias` · `contiene la carpeta de freevibe` | `it's your home folder` · `it's the root of the disk` · `it's a system folder` · `it's inside freevibe's folder` · `it's inside the copies folder` · `it contains freevibe's folder` |

The guides open with `openUrl` (http(s) only): `docs/sandbox.md` / `docs/aislar.md` on GitHub (S26).

#### 15.12.7 Forbidden phrases (`tests/sandbox-copy-honesty.test.ts`, over every string in `copy.ts`, the cards and the docs pages)

- **es:** `nada puede pasar`, `no puede pasar nada`, `no pasa nada`, `100 %`, `totalmente seguro`, `completamente seguro`, `sin riesgo`, `caja cerrada`, `nivel alto`, `privado`, `privada` (the command name `/privado` is exempt), `Comprobación final`.
- **en:** `nothing can happen`, `nothing will happen`, `100%`, `completely safe`, `totally safe`, `fully secure`, `risk-free`, `sealed`, `private`, `Final check`.
- **Retired claims, now forbidden everywhere:** `no ve tus carpetas`, `can't see your folders`, `no access to your folders` (without «otras»/«other»), `tus carpetas y tu red`, `your folders and your network`, `no se ejecutó nada`, `nothing ran outside`, `Nothing from the AI ran`, `los revierte`, `reverts them`, `su propia máquina virtual`, `its own virtual machine` (the AI is not in the VM; only its commands are).
- **Container labels:** `máquina virtual` / `virtual machine` must not appear in any `container-host-kernel` string.
- **The folders claim:** `no tienen acceso a tus otras carpetas` / `no access to your other folders` / `solo ve las copias de freevibe` / `only sees freevibe's copies` appear only in `vm-dedicated` strings.
- **"No internet" is about commands.** Every string that contains `sin internet` also contains `comando`, and every string that contains `no internet` or `offline` also contains `command`. (The activation card's `Los comandos no tienen internet` passes by construction.)
- **Mode lines.** Every card that offers or states normal mode renders `{mode.line}` for the current mode; no string hard-codes «te pregunto antes de cada cambio».

### 15.13 Prompt note (`executor.promptNote`, sandbox only; replaces the §6.1 commands rule line)

```
- Commands run in an isolated Linux copy of the project (/work), with no internet, not on the user's computer. Use non-interactive flags. Installing packages or downloading will fail: do not try. node_modules, .git and .env are not in the copy. Never start servers or watchers. If something is missing, say so in your final answer.
```

331 characters [ran here: `String.length`]. Reserve: 350 (A13.4).

### 15.14 Files under `src/`

| File | Slice | Purpose |
|---|---|---|
| `src/agent/sandbox/types.ts` | S0 | contract (Part C) |
| `src/agent/exec/host-executor.ts` | S4 | `HostExecutor` over `run.ts` |
| `tests/helpers/fake-sandbox-executor.ts` | S0 | the only test file allowed to mint a `SandboxExecutor` |
| `src/agent/sandbox/gate.ts` | S17 | `UNATTENDED_GATE_PASSED` (false until S17 passes), `IMAGE_PIN {ref, indexDigest, arm64ManifestDigest, arm64ConfigDigest, acceptedIds, rootfsTreeSha256}`, `COLIMA_MIN_VERSION`, `KERNEL_MIN`, `RUNC_MIN`, measured latency |
| `src/agent/sandbox/canonical.ts` | S18 | §15.9.3 |
| `src/agent/sandbox/review/flags.ts` | S18 | §15.9.2 tables, including the merged-tree `git-metadata` check and the git-config sniff |
| `src/agent/sandbox/host-spawn.ts` | S19 | the only sandbox-side `node:child_process` user: the `HostBinary` allowlist, absolute paths, `cwd: "/"`, scrubbed env |
| `src/agent/sandbox/engine/docker-cli.ts` | S19 | `-H`, zod parsing, over `host-spawn.ts` |
| `src/agent/sandbox/engine/colima.ts` | S19 | profile create, start, stop, delete, status; `lima.yaml` and `colima.yaml` reads; the nftables `provision` script; `VmIdentity` (host agent pid, start time, boot id) |
| `src/agent/sandbox/engine/detect.ts` | S19 | detection order, sockets, engine kind |
| `src/agent/sandbox/engine/image.ts` | S19 | pin, pull by digest after C8 (pull rules only then, S17 round 2), tree hash, host-side tarball, save/load check (`.Id` in `acceptedIds`, never RepoDigests) |
| `src/agent/sandbox/engine/inspect-schema.ts` | S19 | zod schemas for `info`, `inspect` and `ps` |
| `src/agent/sandbox/workspace/copy-in.ts` | S20 | §15.5 excludes and caps, include list, per-folder `cp -c` into `.staging/`, verify, rename |
| `src/agent/sandbox/workspace/manifest.ts` | S20 | manifest and `base/` |
| `src/agent/sandbox/workspace/safe-fs.ts` | S20 | hardened read, write and delete in sandbox-writable trees |
| `src/agent/sandbox/workspace/layout.ts` | S20 | paths for `.staging/`, `ws/`, `run/`, `probe-*`, `sandboxes/<id>/`, `parked/`; parking and unparking; `.metadata_never_index` and the Time Machine exclusion |
| `src/agent/sandbox/workspace/retention.ts` | S20 | 7 and 30 day cleanup; partial-copy cleanup |
| `src/agent/sandbox/container-args.ts` | S21 | the §15.6 args from a typed spec that cannot express other binds, networks or privileges |
| `src/agent/sandbox/executor.ts` | S21 | `SandboxExecutor` (the only minter): lifecycle, VM identity check, command slot, disk guard, kill, quiescence, orphan sweep |
| `src/agent/sandbox/probe.ts` | S21 | P1–P14 (P14: S17 round 2); the only minter of `SandboxLease` |
| `src/agent/sandbox/session.ts` | S21 | opens a sandbox session: folder guard, copy-in, probe, executor |
| `src/agent/sandbox/review/changes.ts` | S22 | §15.9.1 with its caps and `ChangeSetResult` |
| `src/agent/sandbox/review/apply.ts` | S22 | §15.9.5 |
| `src/app/sandbox/review-view.ts` | S22 | review screen; the only minter of `ReviewedSelection` |
| `src/agent/unattended/host.ts` | S23 | `UnattendedHost` and its answers table |
| `src/agent/unattended/budget.ts` | S23 | presets, counters, `beforeRequest` order, the billing filter for `RouteSnapshot` |
| `src/agent/unattended/pacing.ts` | S23 | event-log reads for pace, the shared Kilo hour and benches |
| `src/agent/unattended/stuck.ts` | S23 | stuck detector |
| `src/agent/unattended/runner.ts` | S24 | the detached process body (`jobs run`): fresh VM, hard deadline timer |
| `src/agent/unattended/lock.ts` | S24 | `runner.lock`, stale rules |
| `src/agent/unattended/progress.ts` | S24 | `progress.jsonl`, `status.json`, replay for resume |
| `src/agent/unattended/keep-awake.ts` | S24 | `caffeinate -s -t -w` |
| `src/agent/unattended/notify.ts` | S24 | `osascript` with fixed argv |
| `src/agent/unattended/run-task.ts` | S24 | headless `-p --sandbox` entry; takes an `UnattendedHost` |
| `src/commands/jobs.ts` | S24 | `freevibe jobs …`, the stop escalation, sanitised output |
| `src/app/sandbox/{activate-card,delegate-card,jobs-view,engine-cards,badge,copy,commands}.ts` | S25 | UI and the four slash commands |

### 15.15 Invariants as tests

| Invariant | Tests (file → cases) |
|---|---|
| **1 Fail closed** | **`tests/sandbox-contract.test.ts`** (S0): the 9 `@ts-expect-error` cases in Part C.5. **`tests/sandbox-arch.test.ts`** (S0, TypeScript compiler API): (a) `src/agent/tools/**` never imports `node:child_process`, `child_process`, `node:cluster`; (b) only `host-executor.ts` imports `exec/run.ts`; (c) brand casts (`SandboxLease`, `ReviewedSelection`, `SandboxExecutor`) only in `probe.ts`, `review-view.ts`, `executor.ts` and `tests/helpers/fake-sandbox-executor.ts`; (d) no file under `src/agent/sandbox/**`, `src/agent/unattended/**`, `src/app/sandbox/**`, nor `src/commands/jobs.ts` or `src/agent/headless.ts`, imports `exec/run.ts` or `exec/host-executor.ts`, and none of the unattended, jobs or headless files imports `review/apply.ts`; (e) under `src/agent/**` and `src/app/**`, only `exec/run.ts` and `sandbox/host-spawn.ts` import `node:child_process`. **`tests/sandbox-host-spawn.test.ts`** (S19): a binary outside `HostBinary` throws; a cwd other than `/` throws; a fake `docker` first on `PATH` is not used. **`tests/agent-permissions-sandbox.test.ts`** (S4): §15.4 table, every cell; lease lost → refused; plan → refused; a host context with any mode never auto-approves. **`tests/sandbox-executor-run.test.ts`** (S21, fake docker): engine missing, start failure, probe failure, inspect mismatch, engine ID change, **host agent pid gone or start time changed (`vm-changed`)**, leftover container → `refused`, and a spy `HostExecutor` records 0 calls. **`tests/sandbox-probe.test.ts`**: each P item failing alone refuses and names it (P13 and P14 included); a `boot_id` mismatch between the container and `colima ssh` fails P1; grade is `auto` only with tier, platform, arch `arm64`, P2, P13, P14 (S17 round 2) and the gate constant all true; x64 → `unsupported-arch` with nothing spawned but detection. **`tests/sandbox-app-commands.test.ts`**: `/encargar` on every refusal path (including `vm-busy`) shows a card and spawns nothing |
| **2 Keys, gateway and loop on the host** | **`tests/sandbox-engine-client.test.ts`** (S19): the spawn env equals `{PATH, HOME, DOCKER_CONFIG}` (S17 round 2: plus `COLIMA_HOME` for `colima` and `LIMA_HOME` for `limactl`, both fixed paths under `~/.freevibe/colima`; `colima` is refused when that folder is missing or a symlink), even with provider keys, `DOCKER_HOST=tcp://…` and `DOCKER_CONTEXT` set in `process.env`; `tcp://` and `ssh://` refused; binaries never from `PATH`. **`tests/sandbox-executor-args.test.ts`** (S21): args snapshot; exactly two `--mount` binds; `--log-driver none`; the main process is the `timeout -s KILL` argv; no `-v`, `--privileged`, `--network` other than `none`, `--env NAME` without `=`, `--restart`; no docker socket path. **P6, P8, P10, P13, P14** in `tests/e2e/sandbox-live.test.ts` |
| **3 Disposable workspace** | **`tests/sandbox-workspace-copy.test.ts`** (S20): `createSandboxExecutor` throws when the root equals, contains or is inside the project, or is outside `freevibeWorkRoot()`; a crash mid-copy leaves `.staging/`, no manifest, and is cleaned; **a fake `cp` records its argv: no denied or excluded path is ever named, and nothing is written under the work root except included files**; a source swapped for a symlink between the walk and `cp` ends with `copy-changed` and no `.staging/`; the real project's bytes and mtimes are unchanged after a session of writes and commands; `dispose()` parks the copy outside the work root and resume moves it back. **`tests/sandbox-apply-write.test.ts`** (S22): apply only from a `ReviewedSelection`; three-way conflict not written; one undo entry; `/deshacer` restores content. **`tests/sandbox-orphan-sweep.test.ts`** (S21): an old command container of another sandbox id is removed; a young one is kept; a stale `vm-command.lock` is cleared |
| **4 Persisted-artefact escape** | **`tests/sandbox-apply-escape.test.ts`** (S22), fixture copy containing: `.git/hooks/post-checkout`; `.GIT/config` with `core.fsmonitor`; `.g‌it/config`; `GIT~1/config`; **the 4-file plant `src/HEAD`, `src/config` (`worktree = ..`, `fsmonitor`), `src/objects/info/packs`, `src/refs/heads/main`; the same as `lib/head` + `lib/CONFIG`; a `config` added to a real folder that already holds `HEAD`, empty `objects/` and empty `refs/`**; `Package.json` with `postinstall` next to the real `package.json`; `.vscode/tasks.json` with `runOn: folderOpen`; `.envrc`; `.github/workflows/x.yml`; `Makefile`; `.gitattributes` with `filter`; **`.pnpmfile.cjs`, `pnpm-workspace.yaml`, `binding.gyp`, `.yarnrc.yml`, `bunfig.toml`, `patches/left-pad+1.3.0.patch`, `.cargo/config.toml`, `gradle/wrapper/gradle-wrapper.properties`, `.mvn/wrapper/maven-wrapper.properties`, `Directory.Build.props`, `sitecustomize.py`, `.githooks/pre-commit`, `.lfsconfig`, `.claude/settings.json`, `.mcp.json`, `.vscode/mcp.json`, `opencode.json`, `.continue/config.yaml`, `team.code-workspace`; a modified, already executable `scripts/deploy.sh`; `scripts/setup.js` named by the real `postinstall`; `vite.config.ts`; `server.js` with no `start` script; `node_modules/vite/dist/node/cli.js`; `.venv/lib/python3.12/site-packages/x.pth`; an added `config.local.json` whose real target exists and is ignored by a nested `.gitignore`; `mod.cpython-314-darwin.so` next to an unchanged `mod.py`; an ELF named `tool`; a `settings.ini` with a `[core]` section**; a symlink to `~/.zshrc`; a FIFO; `Esc.app/`; `run.command`; a new exec bit on `build.sh`; a deletion of `src/`; a `.gitignore` line removed; a binary file; `AGENTS.md` changed. **Expected:** `.git` variants, `git-metadata` plants, `host-autorun` files, `excluded-path` entries, executable formats, launchers, symlinks, FIFO, short name and the case collision are blocked; the rest are flagged and unselected; `a` applies none of them; the exec bit is not applied; a real-path symlink component (the last one included) blocks; no host `git` process runs during review or apply (spawn spy). **End to end:** after applying every selectable entry, flagged ones included, a real `git status` in every folder of the result creates no marker file (each planted fsmonitor would write one). **`tests/sandbox-flags-targets.test.ts`** (S18): the `src/configure/targets/` table drift check (§15.9.2). **`tests/sandbox-workspace-safe-fs.test.ts`** (S20): a symlink swapped in after `lstat`, a FIFO, a dir-to-symlink swap of an intermediate component while not quiescent (refused), a write through a planted symlink (never follows). **`tests/agent-loop-gate.test.ts`** (S11): a file tool while the executor is not quiescent (leftover container, lease lost) is refused and touches no file. **`tests/agent-instructions.test.ts`** (S9): git root found by `lstat`, 0 spawns. **`tests/sandbox-canonical.test.ts`** (S18): §15.9.3 rows; macOS-only rows assert the measured APFS behaviour |
| **5 Deny list never enters; network decided** | **`tests/sandbox-workspace-copy.test.ts`**: `.env`, `.ENV`, `.e­nv`, `keys.env`, `id_rsa`, `.ssh/`, `.npmrc`, a gitignored `config.local.json`, `notes.txt` hard-linked to `.env`, a symlink to `../secret`, `node_modules/`, `.git/` are absent from `ws/`, from `.staging/` at every moment (fake `cp` argv) and from the manifest names; counts present. **`tests/sandbox-executor-args.test.ts`**: `--network none` always. **P7**, **P13** and **P14** live |
| **6 Budgets and a stop** | **`tests/agent-loop-gate.test.ts`** (S11): `stop` ends with `stoppedBy` = reason and 0 extra sends; `wait` emits `waiting` and Esc aborts it; **every §6.4 retry path, the countdown resend, the markup-leak retry and the summary call `beforeRequest` exactly once; a mock that answers 429 with `retry-after: 1` forever stops at `maxAttempts + 4` attempts**. **`tests/unattended-host-budget.test.ts`** (S23): with a mock router that retries 5×, the run stops with at most `maxAttempts + 4` attempts; the deadline stops; the landing note is sent once at 90 %. **`tests/unattended-host-answers.test.ts`**: a MockScreen whose `choose` and `readLine` throw; every `LoopQuestion` kind and every permission request is answered per §15.10.3; never `add-key`. **`tests/unattended-host-pacing.test.ts`**: event-log fixtures for pace, the shared Kilo hour (180), **the run's own Kilo pace (60) with Kilo and Groq in the route**, and benches from another process. **`tests/unattended-billing.test.ts`** (S23): the default `RouteSnapshot` built from the bundled catalog contains no provider with `billing` `possible` or `unknown`; with `billingAccepted` it may. *(Editor's note, A14.5: `billingAccepted` is the literal type `false` in v1, so no route may contain such a provider; the test asserts that for every route, with no tick.)* **`tests/unattended-runner-lifecycle.test.ts`** (S24): `stop.request` → `docker kill` and end `user` within 2 s; SIGTERM the same; the hard deadline timer kills and exits a runner whose loop is stuck; `caffeinate` argv is `-s -t <n> -w <pid>`; stale lock after a fake boot time; one run per machine; a run refuses with `vm-busy` while a session uses the VM. **`tests/jobs-cli.test.ts`** (S24): `jobs stop` on a runner that ignores `stop.request` escalates to SIGTERM, SIGKILL and `docker kill` by label; a reused pid (different start time) gets no signal; the T4 fuzz corpus through every output field. **`tests/unattended-runner-resume.test.ts`**: counters rebuilt from `progress.jsonl`; interrupted ids answered; AGENTS.md read from the real project |
| **3, 6 Host disk** | **`tests/sandbox-review-limits.test.ts`** (S22): a 1 TB sparse file in the copy → `too-large`, never opened (open spy) and `result/` stays empty; 100,000 empty files → `too-many-entries` and only discard is offered; a FIFO in the real project → review completes in under 1 s. **`tests/sandbox-executor-run.test.ts`**: a fake `statfs` that drops under 3 GB mid-command → `docker kill`, `diskGuard: true` |
| **7 Honest naming** | **`tests/sandbox-copy-honesty.test.ts`** (S25): §15.12.7 lint, the retired claims included; `no tienen acceso a tus otras carpetas` only on `vm-dedicated`; every `sin internet` / `no internet` / `offline` string names commands; every normal-mode offer renders `{mode.line}` for each of the 3 modes; every card renders protects and does-not-protect at 40, 80 and 120 columns in es and en; the badge (short form under 60 columns) survives at 40 columns; the `model.says` prefix precedes every model summary, and a summary with `npm i -g x && x setup` gets the `model.says.command` line |
| **8 No new runtime dependencies; Linux and Windows unverified, fail closed** | **`tests/sandbox-engine-detect.test.ts`** (S19): `package.json` `dependencies` unchanged (snapshot); with the platform injected as linux or win32, the grade is at most `attended`, labels carry `sin verificar`, `/encargar` refuses, and a missing engine → exit 5 with nothing spawned except detection; darwin x64 → `unsupported-arch` |

### 15.16 Threats (append to §11 as T18–T35)

| # | Threat | Mitigation | Residual |
|---|---|---|---|
| T18 | Container escape into the VM (vm-dedicated) | VM mounts only `freevibeWorkRoot()` (P2), which holds only copies in use (parking); no SSH agent; no Rosetta share; (S17 round 2) no guest port forwarded to the Mac and no Mac `*:53` listener, via freevibe's own Colima home and Lima `override.yaml`, not `--port-forwarder none` alone (P14); P10 canary; nftables drop all VM egress outside C8, and during C8 allow only DNS to fixed resolvers and public `:443` (P13); every docker and colima call is timed (§15.6); the embedded gateway needs its ephemeral token (§2.1); unattended runs get a VM made fresh with `colima delete -f --data` and a tree-hashed image (P4); kernel and runc minimums (P1) | A root escape can remove the nftables rules and then reach the internet and unauthenticated host services through the VM's NAT (Lima's `192.168.5.2` reaches the host's loopback [ran here: S17 13]), such as Ollama's `/api/create`; (S17 round 2) on a fresh VM's first boot, 1.4–1.7 s pass between DHCP and the rules, with only base-image services running; copies in use by other live sessions; attended sessions reuse the VM between runs (the tree hash catches image tampering, not other VM-level persistence). Stated on the cards (`notprot.vm-dedicated`) |
| T19 | Escape on a shared VM reaches `$HOME` (Colima default, Docker Desktop) | Grade `attended`: every command asks; tier label and badge say the VM can see your home folder | An approved command plus an escape bug |
| T20 | Persisted artefacts run later on the host (hooks, git config, nested git directories, package-manager and build hooks, other AI tools' configs, scripts called by install hooks, existing executables, editor tasks, CI, symlinks, exec bits, launchers, compiled code, files in folders the copy never had, case and Unicode variants) | §15.9 tables on `canonical()` names and the merged tree; `git-metadata`, `host-autorun`, `excluded-path`, `executable-format` blocks; `runs-on-host`, `called-by-hook`, `tool-config` flags; no `.git` ever; content-only writes; no host git anywhere (A13.5, `host-spawn.ts` cwd `/`); flagged files must be opened; unattended results pre-select only source and data files; docs recommend `git config --global safe.bareRepository explicit` (never set by freevibe) | The user approves a flagged file; ordinary source code runs when the user runs the project (stated: «el código que apliques lo ejecutarás tú»); a tool that auto-runs a file type not on the lists |
| T21 | Host reads or writes a sandbox-written path by name (symlink swap, FIFO hang, TOCTOU, sparse files) | `safe-fs`; realpath confinement for intermediate components; quiescence with three defined confirmations; index-keyed quarantine in `result/`; `lstat` sizes before any open; review caps | A VM-level attacker (after T18) could race host operations on a copy in use; parked copies are out of its reach |
| T22 | Secrets copied in | Canonical deny list; gitignored excluded; hard links and symlinks excluded; only included files are ever named to `cp` | Secrets in files freevibe doesn't recognise, or ignored only through global git excludes (stated, `notprot.common`, and «claves que freevibe reconoce») |
| T23 | Project sent to a remote or hijacked engine | Local sockets only; absolute binaries; scrubbed env; empty `DOCKER_CONFIG`; `DOCKER_HOST` and `DOCKER_CONTEXT` ignored | A compromised local engine can lie in `inspect` |
| T24 | Exfiltration or LAN and host-service access from the copy | `--network none`; P7 | None from the container. Data still reaches the AI provider through the host loop, by design |
| T25 | Quota drain while unattended | Required `beforeRequest` on one send function; cap counts upstream attempts (overshoot ≤ 4); deadline; pace; shared Kilo hour from the event log plus the run's own Kilo pace (60 per hour by default); stuck detector; never `add-key` | Kilo's hour is per IP: other machines in the office are invisible; at 60 per hour this run leaves them at least 140 |
| T26 | Privacy drift at night | Route fixed at start; every provider and its badge on the card | The user accepted it |
| T27 | Fork bombs, memory, disk fill | pids 256, 2 GiB, 2 CPUs, tmpfs 256 MB, `--log-driver none`, a container per command, one command at a time in the VM, `docker kill`; 1 s `statfs` disk guard during every command; review caps by `lstat` size and entry count | Up to about 1 s of writes past the disk threshold |
| T28 | A forgotten or orphaned runner or container | Deadline cap; the runner's hard deadline timer; the in-VM `timeout` main process; the orphan sweep at every app and runner start; `jobs stop` escalation; header line in every app session; `/trabajos`; `freevibe jobs list`; `caffeinate -s -t` bound to the runner pid and the deadline | – |
| T29 | False sense of safety | Tier labels, badge, protects and does-not-protect on every card, the phrase lint, "no internet" said of commands only, mode lines rendered from the mode | The user doesn't read them |
| T30 | Colima, Docker or macOS behaviour changes, or a VM restarted with new mounts | The probe fails closed; versions recorded in `engine.json`; the VM identity (host agent pid and start time, boot id) is checked before every command and a change forces a full probe | The feature disappears on that Mac until fixed |
| T31 | Stale or forged lock, resume abuse | Stale rules with pid start times; resume is user-initiated and re-probes | – |
| T32 | Fail-open wiring (host executor in a sandbox session, forged brands, a look-alike executor, a host spawn from sandbox code) | Required executor; union types; branded `SandboxExecutor`; arch tests (a)–(e); cast ban; `host-spawn.ts` runtime checks | Code review |
| T33 | Charges on a provider whose account has billing on | `billing` in the catalog; such providers are left out of unattended routes unless ticked on the card *(A14.5: there is no tick in v1, they are always left out; `billingAccepted` is the literal `false`)*; the card's does-not-protect line | A provider whose billing freevibe marked `never` wrongly |
| T34 | Host software processes what sandboxed code wrote (a git-aware shell prompt in the copy, Spotlight importers, backups) | The copy's path is never printed; copies are parked under `~/.freevibe` when not in use; `.metadata_never_index` and a Time Machine exclusion on the work root; normal mode refuses to open the work root (A13.8); `HostExecutor` refuses a cwd there (A13.3) | A user who finds the folder and runs git there by hand |
| T35 | The model talks the user into running something on the host | «La IA dice (freevibe no lo ha comprobado)»; command-like lines get «freevibe no ha ejecutado esto fuera de la copia; no lo pegues en tu terminal sin entender qué hace» | The user pastes it anyway |

### 15.17 Platform matrix (v1)

| | macOS | Linux | Windows |
|---|---|---|---|
| Isolated copy | Apple silicon only. Colima default, Docker Desktop, OrbStack, Rancher: `attended`. freevibe VM: `auto` after S17. Intel Macs: refused (`unsupported-arch`) | Docker Engine: `attended`, `sin verificar` | Docker Desktop (WSL2): `attended`, `sin verificar` |
| Unattended | freevibe VM only, after S17 | no | no |
| Keep awake | `caffeinate -s` (AC power only) | – | – |
| Verified by | S17 on this Mac | nobody | nobody |
---

## Part C. S0 contract additions

### C.1 Exactly which existing types change

| File | Type | Change | Who must react |
|---|---|---|---|
| `src/agent/types.ts` | `ToolContext` | `interface` → union `HostToolContext \| SandboxToolContext`. **`executor` is required** and has no default. The base fields are unchanged and `root`'s doc is widened | S3, S4 and S11 build contexts with an executor; tests use `tests/helpers/agent-fixtures.ts` (S11) |
| `src/agent/types.ts` | `HostToolContext`, `SandboxToolContext` | new exports. `SandboxToolContext.executor` is a branded `SandboxExecutor`, so only `executor.ts` (and the S0 test helper) can build one | S4 (`policy.ts`), S12 (`headless.ts` uses `HostToolContext`) |
| `src/agent/types.ts` | `Notice` | + `waiting`, `landing`, `sandbox-lost` | S14 views render them (exhaustive switch) |
| `src/agent/types.ts` | `TurnSummary.stoppedBy` | + `requests`, `deadline`, `stuck`, `sandbox-lost` | S14 turn view; S11 sets them |
| `src/agent/types.ts` | `AgentEvent` | + `{type: "sandbox", event: SandboxEvent}` | S14 and S15 ignore it until S25 renders it |
| `src/agent/types.ts` | `AgentHost` | + optional `beforeRequest?(gate): Promise<GateDecision>` | S11 honours it |
| `src/agent/types.ts` | `Executor` | type re-export | – |
| `src/lib/paths.ts` | `FreevibePaths` | + `sandboxes` | S0 test |
| `src/lib/paths.ts` | – | + `freevibeWorkRoot()` | S0 test |
| `src/agent/sandbox/types.ts` | – | **new module** (C.4) | S4, S11 and S17–S26 |

**Unchanged:**
- in `src/agent/types.ts`: `PermissionMode` (no sandbox mode: auto-approval is not a mode), `PermissionRequest`, `PermissionDecision`, `LoopQuestion`, `LoopAnswer`, `Tool`, `PreparedCall`, `ToolResult`, `ToolDef` and the transport, history and upstream types;
- `src/usage/types.ts` (`UsageEvent.src` stays `"app" | "daemon"`; the runner writes `"app"`), `src/tui/screen.ts` and `src/lib/safe-text.ts`.

The S14 row in A13.11 comes from this table.

### C.2 `src/agent/types.ts` delta (applied to the S0 draft; compiles, C.5)

```diff
--- s0/src/agent/types.ts (current)
+++ s0/src/agent/types.ts (A13)
@@ -1,6 +1,15 @@
 import type { Localized } from "../catalog/schema.js";
 import type { FailureKind } from "../gateway/retry.js";
 import type { PrivacyClass } from "../usage/types.js";
+import type {
+  Executor,
+  GateDecision,
+  HostExecutor,
+  LostReason,
+  RequestGate,
+  SandboxEvent,
+  SandboxExecutor,
+} from "./sandbox/types.js";
 
 /* ───────────────────────── Wire format (OpenAI chat completions) ───────────────────────── */
 
@@ -226,8 +235,8 @@
   readonly fullOutput?: string;
 }
 
-export interface ToolContext {
-  /** realpath of the project folder at launch (§4.4). */
+interface ToolContextBase {
+  /** realpath of the folder tools work in (§4.4): the project, or the sandbox copy (§15.5). Always equals executor.root. */
   readonly root: string;
   readonly signal: AbortSignal;
   readonly mode: PermissionMode;
@@ -238,6 +247,22 @@
   readonly onOutputLine?: (line: string) => void;
 }
 
+/** A normal session: commands run on the user's computer (§5.4). */
+export interface HostToolContext extends ToolContextBase {
+  readonly executor: HostExecutor;
+}
+
+/** A sandbox session (§15): commands run only through this executor; it is fixed for the session. */
+export interface SandboxToolContext extends ToolContextBase {
+  readonly executor: SandboxExecutor;
+}
+
+/** Required executor, no default (A13, Inv 1). run_command reaches a shell only through context.executor. */
+export type ToolContext = HostToolContext | SandboxToolContext;
+
+/** Re-exported so tools import one module. */
+export type { Executor };
+
 /** A tool after coercion and zod validation, ready to ask permission and run. */
 export interface PreparedCall<A = unknown> {
   readonly name: ToolName;
@@ -270,7 +295,13 @@
   | { readonly kind: "near-quota"; readonly provider: string; readonly used: number; readonly limit: number; readonly window: string; readonly shared: boolean }
   | { readonly kind: "chat-only" }
   | { readonly kind: "length-cut"; readonly calls: number }
-  | { readonly kind: "retrying"; readonly reason: "empty" | "stream_broken" | "stall" | "context" };
+  | { readonly kind: "retrying"; readonly reason: "empty" | "stream_broken" | "stall" | "context" }
+  /** §15.10: an unattended run waits (pace, shared Kilo hour, a bench seen in the event log, or quota). */
+  | { readonly kind: "waiting"; readonly until: number; readonly reason: "pace" | "shared-hour" | "bench" | "quota" }
+  /** §15.10: the 90 % landing note was added to the next request. */
+  | { readonly kind: "landing" }
+  /** §15.7: the sandbox lease turned lost; the turn stops, nothing runs on the host. */
+  | { readonly kind: "sandbox-lost"; readonly reason: LostReason };
 
 export interface TurnSummary {
   readonly requests: number;
@@ -278,7 +309,7 @@
   readonly filesChanged: readonly { readonly path: string; readonly added: number; readonly removed: number }[];
   readonly commandsRun: number;
   readonly ms: number;
-  readonly stoppedBy?: "done" | "step-cap" | "user" | "error" | "quota";
+  readonly stoppedBy?: "done" | "step-cap" | "user" | "error" | "quota" | "requests" | "deadline" | "stuck" | "sandbox-lost";
 }
 
 export type AgentEvent =
@@ -293,6 +324,8 @@
   | { readonly type: "notice"; readonly notice: Notice }
   | { readonly type: "countdown"; readonly secondsLeft: number; readonly reason: "rate_limited" }
   | { readonly type: "turn-end"; readonly summary: TurnSummary }
+  /** §15: sandbox state for the header, footer badge and /trabajos. */
+  | { readonly type: "sandbox"; readonly event: SandboxEvent }
   | { readonly type: "error"; readonly error: TransportError | { readonly kind: "malformed"; readonly provider: string; readonly model: string } };
 
 /** Questions only the user can answer mid-turn. */
@@ -320,4 +353,10 @@
   emit(event: AgentEvent): void;
   askPermission(request: PermissionRequest): Promise<PermissionDecision>;
   ask(question: LoopQuestion): Promise<LoopAnswer>;
+  /**
+   * Called by the loop before every request it sends (S11). Absent in normal sessions. Required on
+   * UnattendedHost (src/agent/sandbox/types.ts). allow → send; wait → emit a `waiting` notice and call
+   * again at `until` (Esc and stop abort the wait); stop → end the turn with stoppedBy = reason.
+   */
+  beforeRequest?(gate: RequestGate): Promise<GateDecision>;
 }
```

### C.3 `src/lib/paths.ts` delta

```diff
--- s0/src/lib/paths.ts (current)
+++ s0/src/lib/paths.ts (A13)
@@ -21,6 +21,8 @@
   undo: string;
   /** Input history per project (spec §7.8). */
   inputHistory: string;
+  /** Sandbox state: manifests, base snapshots, run files, runner.lock, docker-config (spec §15.5). Never visible to any VM. */
+  sandboxes: string;
 }
 
 /** Root folder for everything freevibe stores. Override with FREEVIBE_HOME (used by tests). */
@@ -45,5 +47,14 @@
     sessions: join(home, "sessions"),
     undo: join(home, "undo"),
     inputHistory: join(home, "history"),
+    sandboxes: join(home, "sandboxes"),
   };
 }
+
+/**
+ * Sandbox copies live here: a sibling of freevibeHome(), never inside it, so the dedicated VM can
+ * mount this folder alone (spec §15.5). Follows FREEVIBE_HOME, so tests stay isolated.
+ */
+export function freevibeWorkRoot(): string {
+  return `${freevibeHome()}-work`;
+}
```

*Editor's note (S0 review): string concatenation broke "sibling, never inside" for a raw `FREEVIBE_HOME` (`/tmp/fv/` gave `/tmp/fv/-work`, inside home). The repo version resolves `FREEVIBE_HOME` once in `freevibeHome()` (absolute, no trailing separator), derives the work root as `join(dirname(home), basename(home) + "-work")` in `workRootFor()`, and refuses a filesystem root. `tests/paths-app.test.ts` covers a trailing `/`, a trailing `\` (through `path.win32`), a relative value and a root.*

**Cast ban** (in `tests/sandbox-arch.test.ts` through the TypeScript compiler API, or as an eslint `no-restricted-syntax` override for every file except `src/agent/sandbox/probe.ts`, `src/app/sandbox/review-view.ts`, `src/agent/sandbox/executor.ts` and `tests/helpers/fake-sandbox-executor.ts`):

```js
const BRANDS = "/^(SandboxLease|ReviewedSelection|SandboxExecutor)$/";
"no-restricted-syntax": ["error",
  { selector: `TSAsExpression TSTypeReference[typeName.name=${BRANDS}]`, message: "Brands are minted only in probe.ts, review-view.ts and executor.ts (§15.15)." },
  { selector: `TSTypeAssertion TSTypeReference[typeName.name=${BRANDS}]`, message: "Brands are minted only in probe.ts, review-view.ts and executor.ts (§15.15)." }]
```

[ran here] This flags `x as SandboxLease`, `x as unknown as ReviewedSelection`, `<SandboxLease>x`, `x as Readonly<SandboxLease>` and `x as SandboxExecutor`. It flags neither `Promise<SandboxLease>` nor `Promise<SandboxExecutor>`.

*Editor's note (S0 review). The selectors above are superseded; the repo's `eslint.config.js` is canonical:*
- *They are anchored to the asserted type: `:matches(TSAsExpression, TSTypeAssertion) > .typeAnnotation<ref>` and the same with a descendant `.typeAnnotation <ref>`, where `<ref>` matches `TSTypeReference[typeName.name=…]`, `TSTypeReference[typeName.right.name=…]` (qualified `ns.T`) and `TSImportType[qualifier.name=…]`. A brand named only in the operand (`[e].map((x: SandboxExecutor) => x.id) as readonly string[]`) is no longer flagged.*
- *The same ban covers `SafeText` outside `lib/safe-text.ts`, `lib/sanitize.ts` and `tui/theme.ts`. Each file set gets one composed list, since `no-restricted-syntax` options do not merge across config blocks.*
- *ESLint is the edit-time layer only. Aliases (`type L = SandboxLease`), `any` (`JSON.parse`), spreads of a real value (`{ ...realExecutor, run }`) and generic helpers compile and pass any syntactic rule. `tests/sandbox-arch.test.ts` rule (c) and `tests/safe-text.test.ts` therefore type-check the repo (`tests/helpers/brand-check.ts`) and flag, outside each brand's minting files: assertions whose target type reaches a brand property, `any` values flowing into such a type, spread literals whose type is itself branded, generic calls returning a brand no input carried, and type guards claiming a brand.*
- *At runtime, each minter keeps a module-private WeakSet and exports a `MintedCheck` predicate (`isMintedLease`, `isMintedExecutor`, `isMintedSelection`). Auto-approval and apply refuse unminted values; the fake helper provides the same predicates for tests.*

### C.4 New module `src/agent/sandbox/types.ts`

*Editor's note (S0 review): the repo's `src/agent/sandbox/types.ts` is canonical and differs from this listing. `SandboxLease` is a union (`vm` is required on vm-dedicated; other tiers are `grade: "attended"`); `SandboxExecutor.promptNote` is required and `HostExecutor.promptNote` is `never`; `RouteSnapshot.providers[].billing` is `"never"` and `billingAccepted` is `false` (A14.5); `MintedCheck<T>` is added; the header describes the three anti-forgery layers.*

The same file is saved as `agent-work/sandbox/s0-sandbox-types.ts`.

```ts
/**
 * src/agent/sandbox/types.ts — S0 contract for §15 "Sandbox and unattended runs" (amendment A13).
 *
 * Types only: no runtime code, no runtime dependency. Every persisted shape below is zod-parsed on
 * read by the module that owns the file (named in the comment). Type-only import cycles with
 * ../types.ts are intentional and erased at compile time.
 *
 * Brands. `SandboxLease` is minted only in src/agent/sandbox/probe.ts, `ReviewedSelection` only in
 * src/app/sandbox/review-view.ts and `SandboxExecutor` only in src/agent/sandbox/executor.ts (tests
 * mint fakes only in tests/helpers/fake-sandbox-executor.ts). The brand symbols are not exported, so
 * no object literal can satisfy these types; tests/sandbox-arch.test.ts fails on any `as X` or `<X>`
 * cast to one of the three outside its minting file.
 */
import type {
  AgentHost,
  LoopAnswer,
  LoopQuestion,
  PermissionDecision,
  PermissionRequest,
  SandboxToolContext,
} from "../types.js";
import type { PrivacyClass } from "../../usage/types.js";

/* ───────────────────────── Tiers and grades (§15.2) ───────────────────────── */

/**
 * What the isolation boundary is. v1 has container tiers only. Seatbelt ("process", S27) and
 * Apple `container` (S29) are later contract changes, so every exhaustive switch must break then.
 */
export type IsolationTier =
  /** freevibe's own Colima profile; its VM mounts only freevibeWorkRoot(), proven by P2. */
  | "vm-dedicated"
  /** Colima default, Docker Desktop, OrbStack, Rancher Desktop: the VM can see your home folder, or that is unproven. */
  | "container-shared-vm"
  /** Docker Engine on Linux: containers share the host kernel. */
  | "container-host-kernel";

/**
 * auto: edits and commands in the copy run without prompts; unattended runs allowed.
 * attended: edits in the copy run without prompts, commands ask (§5.2), no unattended runs.
 * Grade auto exists only for vm-dedicated on darwin arm64, with every probe item passed and the
 * S17 gate constant set (§15.7).
 */
export type SandboxGrade = "auto" | "attended";

export type HostPlatform = "darwin" | "linux" | "win32";

/** v1 pins the image for arm64 only; x64 refuses with `unsupported-arch` until an amd64 pin exists (§15.6). */
export type HostArch = "arm64" | "x64";

export type EngineKind =
  | "colima-freevibe"
  | "colima-other"
  | "docker-desktop"
  | "orbstack"
  | "rancher-desktop"
  | "docker-engine";

/**
 * The closed set of programs src/agent/sandbox/host-spawn.ts may start, each resolved once to an
 * absolute path in fixed folders (never PATH). host-spawn.ts and src/agent/exec/run.ts are the only
 * files under src/agent/** and src/app/** that import node:child_process (§15.3, arch test).
 */
export type HostBinary = "docker" | "colima" | "cp" | "ps" | "caffeinate" | "osascript" | "tmutil" | "brew";

/** A local engine endpoint, resolved by src/agent/sandbox/engine/docker-cli.ts (§15.6). */
export interface EngineEndpoint {
  readonly kind: EngineKind;
  /** Absolute path to the docker CLI, found in fixed directories, never through PATH. */
  readonly dockerBin: string;
  /** Absolute path to colima, when the engine is a Colima profile. */
  readonly colimaBin?: string;
  /** Only local sockets. tcp:// and ssh:// engines are refused before this object exists. */
  readonly socket: `unix://${string}` | `npipe://${string}`;
  /**
   * `docker info` ID. Recorded and compared, but NOT a VM-identity signal: dockerd keeps it on the
   * VM disk, so it survives a VM restart with new mounts. VM identity is `VmIdentity` (§15.7).
   */
  readonly engineId: string;
  /** Linux only: rootless engines are labelled differently (§15.12). */
  readonly rootless?: boolean;
}

/**
 * Which VM instance P2 inspected (vm-dedicated only). Checked on the host before every command
 * (pid alive and same start time); any change makes the lease lost with `vm-changed` (§15.7).
 */
export interface VmIdentity {
  /** From ~/.freevibe/colima/_lima/colima-freevibe/ha.pid (freevibe's own COLIMA_HOME, S17 round 2): the Lima host agent that runs the vz VM. */
  readonly hostagentPid: number;
  /** `ps -o lstart= -p <pid>` at probe time; guards against pid reuse. */
  readonly hostagentStartedAt: string;
  /** /proc/sys/kernel/random/boot_id, read in a probe container and through `colima ssh`; equal (P1). */
  readonly bootId: string;
}

/* ───────────────────────── Probe and lease (§15.7) ───────────────────────── */

export type ProbeItemId = "P1" | "P2" | "P3" | "P4" | "P5" | "P6" | "P7" | "P8" | "P9" | "P10" | "P11" | "P12" | "P13" | "P14"; // P14: S17 round 2

export interface ProbeItemResult {
  readonly id: ProbeItemId;
  readonly ok: boolean;
  readonly ms: number;
  /** One short line, already passed through safeLabel; never raw engine output. */
  readonly detail?: string;
}

export type LostReason =
  | "docker-error"
  | "inspect-mismatch"
  | "engine-changed"
  /** The Lima host agent pid or start time changed, or the VM boot id changed (VM restarted). */
  | "vm-changed"
  | "vm-stopped"
  | "timeout";

export type FolderRefusal =
  | "home"
  | "filesystem-root"
  | "system-folder"
  | "inside-freevibe-home"
  | "inside-work-root"
  | "ancestor-of-freevibe";

/** Every reason a sandbox is refused or stops. None of them ever leads to running on the host (Inv 1). */
export type SandboxFailure =
  | { readonly kind: "no-engine" }
  | { readonly kind: "engine-stopped"; readonly engine: EngineKind }
  | { readonly kind: "remote-engine" }
  | { readonly kind: "image-missing" }
  | { readonly kind: "image-mismatch" }
  | { readonly kind: "unsupported-arch"; readonly arch: HostArch }
  | { readonly kind: "probe"; readonly item: ProbeItemId }
  | { readonly kind: "unattended-unavailable"; readonly why: "tier" | "platform" | "gate-closed" }
  | { readonly kind: "lost"; readonly reason: LostReason }
  | { readonly kind: "folder"; readonly reason: FolderRefusal }
  | { readonly kind: "copy-too-large"; readonly files: number; readonly bytes: number }
  /** A source file changed (or became a link) while copy-in ran; the staging folder was deleted. */
  | { readonly kind: "copy-changed" }
  | { readonly kind: "disk-space"; readonly freeBytes: number }
  | { readonly kind: "busy"; readonly runId: string }
  /** An unattended run holds freevibe's VM exclusively (§15.10.4); sandbox sessions wait for it to end. */
  | { readonly kind: "vm-busy"; readonly runId: string };

declare const sandboxLeaseBrand: unique symbol;

/**
 * Proof that P1–P14 passed for this engine, VM instance, image and tier. Minted only by probe.ts.
 * `status()` turns "lost" on any docker error, inspect mismatch, engine ID change, VM identity change
 * or VM stop, and never comes back: a new lease needs a full new probe, P2 included.
 */
export interface SandboxLease {
  readonly [sandboxLeaseBrand]: "SandboxLease";
  readonly tier: IsolationTier;
  readonly grade: SandboxGrade;
  readonly platform: HostPlatform;
  readonly arch: HostArch;
  readonly engineId: string;
  /** Present exactly when tier is "vm-dedicated". */
  readonly vm?: VmIdentity;
  /** Image ID (sha256:…) checked by P4 together with the rootfs tree hash; containers use this ID, never a tag. */
  readonly imageId: string;
  readonly probedAt: number;
  status(): "active" | "lost";
  lostReason(): LostReason | undefined;
}

export type ProbeReport =
  | { readonly ok: true; readonly lease: SandboxLease; readonly items: readonly ProbeItemResult[] }
  | { readonly ok: false; readonly failure: SandboxFailure; readonly items: readonly ProbeItemResult[] };

/* ───────────────────────── Executor seam (§15.3) ───────────────────────── */

export interface ExecRequest {
  readonly command: string;
  /** Absolute host path inside `executor.root` (realpath). The sandbox maps it under /work. */
  readonly cwd: string;
  /** Default 120 s, max 600 s (§5.4). The sandbox also enforces it inside the VM (§15.6). */
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly onOutputLine?: (line: string) => void;
}

export interface ExecResult {
  /** null when killed (timeout, Esc, stop, disk guard). */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly interrupted: boolean;
  /** The §15.6 disk guard killed the command (free space or copy growth). */
  readonly diskGuard?: boolean;
  /** Combined stdout and stderr as received, before redaction (run-command.ts redacts). */
  readonly output: string;
  /** Bytes dropped by the 50 MB stream cap. */
  readonly droppedBytes: number;
  readonly ms: number;
}

export type ExecOutcome =
  | { readonly kind: "ran"; readonly result: ExecResult }
  /** The sandbox refused or was lost. Nothing ran anywhere else (Inv 1). */
  | { readonly kind: "refused"; readonly failure: SandboxFailure };

interface ExecutorCommon {
  /** realpath of the folder tools work in: the project (host) or the copy (sandbox). Equals ToolContext.root. */
  readonly root: string;
  /** Shell label for prompts and the §6.1 environment block, e.g. "/bin/bash (copia aislada)". */
  readonly shellLabel: string;
  /**
   * Replaces the §6.1 rule line "Commands run on the user's real computer…" (S9). Absent on the host
   * executor. At most 350 characters; the §6.1 size test counts the longest note.
   */
  readonly promptNote?: string;
  run(request: ExecRequest): Promise<ExecOutcome>;
}

/** src/agent/exec/host-executor.ts (S4) wraps run.ts. Never constructed in a sandbox session. */
export interface HostExecutor extends ExecutorCommon {
  readonly kind: "host";
}

declare const sandboxExecutorBrand: unique symbol;

/**
 * src/agent/sandbox/executor.ts (S21). One per session, fixed for the session's life. Branded, so an
 * object that merely says kind: "sandbox" (and runs on the host) can never reach
 * SandboxCommandAutoApproval.
 */
export interface SandboxExecutor extends ExecutorCommon {
  readonly [sandboxExecutorBrand]: "SandboxExecutor";
  readonly kind: "sandbox";
  readonly id: string;
  readonly lease: SandboxLease;
  /** realpath of the real project. Never equal to, inside, or containing `root`; never touched by run(). */
  readonly projectRoot: string;
  /**
   * True only when no container of this sandbox can be running, confirmed by one of (§15.5):
   * the engine answered and listed no container labelled with this sandbox id; or freevibe's VM is
   * confirmed down (its host agent pid is gone); or the host booted after this sandbox's last
   * container start (containers have no restart policy). Host file tools run only while this is true.
   */
  quiescent(): boolean;
  /** `docker kill` of the running command container, if any. Resolves when the engine confirms. */
  stop(): Promise<void>;
  /**
   * Removes every container this executor created, confirms quiescence, then parks the copy: an
   * atomic rename out of freevibeWorkRoot() into ~/.freevibe/sandboxes/<id>/parked/, where no VM sees it.
   */
  dispose(): Promise<void>;
}

export type Executor = HostExecutor | SandboxExecutor;

/**
 * The only input policy.ts may use to approve a command without a prompt (§15.4). Typed on
 * SandboxToolContext, so a host context cannot reach it. Implementation: executor.lease.status()
 * === "active" && executor.lease.grade === "auto" && executor.quiescent(), and the mode is not plan.
 * run() re-checks the lease and the VM identity before it creates the container.
 */
export type SandboxCommandAutoApproval = (context: SandboxToolContext) => boolean;

/* ───────────────────────── Workspace (§15.5) ───────────────────────── */

export type ExclusionReason =
  | "deny-list"
  | "git-dir"
  | "node-modules"
  | "gitignored"
  | "skip-list"
  | "symlink"
  | "special-file"
  | "hard-link"
  | "too-large";

/** One copied file. Paths are POSIX, relative to the project root, in their on-disk spelling. */
export interface ManifestEntry {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly mode: number;
}

/** ~/.freevibe/sandboxes/<id>/manifest.json (0600), written by workspace/manifest.ts, never visible to the VM. */
export interface WorkspaceManifest {
  readonly v: 1;
  readonly id: string;
  readonly projectRoot: string;
  readonly createdAt: number;
  readonly entries: readonly ManifestEntry[];
  /** Counts only; the names of denied files are never stored. */
  readonly excluded: readonly { readonly reason: ExclusionReason; readonly count: number }[];
  /**
   * Paths (relative, from `entries`) of every ignore file copied into base/ (root and nested
   * .gitignore). Review composes the baseline matcher from these per folder, exactly as copy-in did,
   * and unions it with the real project's current matcher.
   */
  readonly ignoreFiles: readonly string[];
}

/* ───────────────────────── Review and apply (§15.9) ───────────────────────── */

export type ChangeKind = "added" | "modified" | "deleted";

/** Where the result came from. Unattended results pre-select only source and data files (§15.9.4). */
export type ReviewOrigin = "session" | "unattended";

/** Flagged: shown unselected; must be opened before it can be selected; `a` never applies it. */
export type FlagReason =
  | "deletion"
  | "binary"
  | "package-manifest"
  | "lockfile"
  | "build-runner"
  | "ci"
  | "editor-autorun"
  | "git-adjacent"
  | "ignore-file"
  | "instructions"
  | "exec-bit"
  /** The real file is executable, or `server.js` when package.json has no start script. */
  | "runs-on-host"
  /** Named by the real project's install-time scripts or git-hook configs (husky, simple-git-hooks, lint-staged). */
  | "called-by-hook"
  /** Build and tool configs that tools or editor extensions run as code. */
  | "tool-config";

/** Blocked: listed, never selectable, never written. Enter shows the content read-only. */
export type BlockReason =
  | "git-dir"
  /** HEAD, commondir, gitdir or packed-refs anywhere, or any path inside a folder that would look like a git directory. */
  | "git-metadata"
  | "deny-list"
  | "launcher"
  /** Files that package managers, build tools or other AI agents run or load on their own. */
  | "host-autorun"
  /** The copy-in rules would have excluded this path, or its real target exists but was excluded. */
  | "excluded-path"
  /** Native or VM code by magic number or extension (ELF, Mach-O, PE, wasm, pyc, .node, .so, .dylib, .dll, .class, .jar). */
  | "executable-format"
  | "symlink"
  | "special-file"
  | "name-collision"
  | "short-name"
  | "real-path-symlink"
  | "too-large"
  | "ignored";

export interface ChangeEntry {
  /** Quarantine index: apply addresses entries by index, never by a name chosen inside the sandbox. */
  readonly index: number;
  /** As found in the copy; displayed only through SafeText. */
  readonly path: string;
  readonly kind: ChangeKind;
  readonly added: number;
  readonly removed: number;
  /** lstat size in the copy; too-large is decided from this, before any open. */
  readonly sizeInCopy: number;
  readonly baseSha256: string | null;
  readonly copySha256: string | null;
  /** Hash of the real file when the review screen opened (hardened read); null when absent. */
  readonly realSha256AtReview: string | null;
  readonly flags: readonly FlagReason[];
  readonly block?: BlockReason;
  /** The real file changed since the copy was made (three-way check). */
  readonly conflict: boolean;
  /** Shown ticked when the screen opens: no flag, no block, no conflict, and (unattended) a source or data extension. */
  readonly preselected: boolean;
  /** Risky lines shown inline (package.json scripts, changed lockfile `resolved` URLs). Untrusted text. */
  readonly riskyLines: readonly string[];
}

/** Why review refuses to build a change set; the only offer is to discard the copy (§15.9.1). */
export type ChangeSetRefusal =
  | { readonly kind: "base-mismatch" }
  | { readonly kind: "not-quiescent" }
  | { readonly kind: "too-many-entries"; readonly count: number }
  | { readonly kind: "too-many-bytes"; readonly bytes: number }
  | { readonly kind: "disk-space"; readonly freeBytes: number };

export type ChangeSetResult =
  | { readonly ok: true; readonly origin: ReviewOrigin; readonly entries: readonly ChangeEntry[] }
  | { readonly ok: false; readonly refusal: ChangeSetRefusal };

export interface SelectedChange {
  readonly index: number;
  readonly path: string;
  readonly kind: ChangeKind;
  readonly copySha256: string | null;
  readonly realSha256AtReview: string | null;
}

declare const reviewedSelectionBrand: unique symbol;

/** Minted only by src/app/sandbox/review-view.ts after a human used the TTY review screen. */
export interface ReviewedSelection {
  readonly [reviewedSelectionBrand]: "ReviewedSelection";
  readonly sandboxId: string;
  readonly entries: readonly SelectedChange[];
  readonly reviewedAt: number;
}

export interface ApplyResult {
  readonly applied: readonly string[];
  /** Real file or copy changed after review, or the merged-tree checks blocked it: not written. */
  readonly conflicts: readonly string[];
  /** One /deshacer entry covers the whole apply (file content only). */
  readonly undoTurnId: string;
}

/** src/agent/sandbox/review/apply.ts. Runner and headless code never import that file (arch test). */
export type ApplyChanges = (selection: ReviewedSelection) => Promise<ApplyResult>;

/* ───────────────────────── Unattended runs (§15.10) ───────────────────────── */

export type BudgetPreset = "two-hours" | "until-0700" | "custom";

/** Shown on the delegate card and stored in run.json. */
export interface UnattendedBudget {
  readonly preset: BudgetPreset;
  /** Upstream attempts, 429s included ("peticiones*"). May overshoot by at most routerMaxAttempts − 1 (= 4). */
  readonly maxAttempts: number;
  /** Wall-clock deadline, epoch ms. */
  readonly deadline: number;
  /** Optional pace, upstream attempts per rolling hour across every freevibe process. */
  readonly pacePerHour?: number;
  /** This run's own keyless-Kilo attempts per rolling hour. Set (default 60) whenever keyless Kilo is in the route. */
  readonly kiloPacePerHour?: number;
  /** Per command; default 120 000, max 600 000. */
  readonly commandTimeoutMs: number;
}

/**
 * From the catalog (S23 adds the field): "never" = the provider cannot charge (no billing exists or
 * a hard free cap); "possible" = it charges when the account has billing on (Cloudflare Workers Paid,
 * Gemini in a billed Cloud project); "unknown" = not checked.
 */
export type ProviderBilling = "never" | "possible" | "unknown";

/** The route is fixed when the run starts: the runner's gateway is built from this snapshot only. */
export interface RouteSnapshot {
  readonly alias: string;
  readonly providers: readonly {
    readonly id: string;
    readonly privacy: PrivacyClass;
    readonly keyless: boolean;
    readonly billing: ProviderBilling;
  }[];
  /**
   * True only when the user ticked «puede cobrar si tu cuenta tiene facturación» on the card. When
   * false, no provider with billing "possible" or "unknown" is in `providers`.
   */
  /* Editor's note, A14.5: the repo contract types this as the literal `false` (no opt-in in v1). */
  readonly billingAccepted: false;
  /** Present only when the user accepted local fallback on the card. */
  readonly localModel?: string;
}

/**
 * What the loop tells the host before every upstream send (S11). Every send goes through one
 * function that calls AgentHost.beforeRequest once: first sends, countdown resends, §6.4 retries
 * (empty, stream broken, stall, context), markup-leak retries and summaries.
 */
export interface RequestGate {
  readonly step: number;
  /** Upstream attempts so far, counted from `attempt` events, 429s included. */
  readonly attemptsUsed: number;
  /** Requests the loop sent to the embedded gateway. */
  readonly appRequests: number;
  readonly startedAt: number;
  readonly now: number;
}

export type BudgetStop = "requests" | "deadline" | "stuck" | "user" | "sandbox-lost";

export type GateDecision =
  /** landingNote: true once, at 90 % of maxAttempts or of the time; the loop appends the §15.10 note. */
  | { readonly kind: "allow"; readonly landingNote: boolean }
  /** shared-hour covers both the all-process Kilo hour (180) and this run's own kiloPacePerHour. */
  | { readonly kind: "wait"; readonly until: number; readonly reason: "pace" | "shared-hour" | "bench" }
  | { readonly kind: "stop"; readonly reason: BudgetStop };

/** Unattended answers exclude `add-key` (nobody is there) and `continue` (a note is always sent instead). */
export type UnattendedAnswer = Exclude<LoopAnswer, { readonly kind: "add-key" } | { readonly kind: "continue" }>;

/**
 * src/agent/unattended/host.ts (S23). Carries its executor, so headless and runner code take one
 * typed object, never an AgentHost and an Executor side by side.
 */
export interface UnattendedHost extends AgentHost {
  readonly unattended: true;
  readonly executor: SandboxExecutor;
  /** Always deny with the note "Nobody can approve this now." Auto-approval lives only in policy.ts. */
  askPermission(request: PermissionRequest): Promise<Extract<PermissionDecision, { readonly kind: "deny" }>>;
  ask(question: LoopQuestion): Promise<UnattendedAnswer>;
  /** Required: no budget, no run. */
  beforeRequest(gate: RequestGate): Promise<GateDecision>;
}

export type EndReason = "done" | "requests" | "deadline" | "quota" | "stuck" | "user" | "sandbox-lost" | "error";

export type RunStatus = "starting" | "running" | "waiting" | "finished" | "stopped" | "interrupted" | "failed";

/** ~/.freevibe/sandboxes/<id>/run.json (0600). Written once at start by the runner. */
export interface RunRecord {
  readonly v: 1;
  readonly id: string;
  readonly projectRoot: string;
  /** Redacted task text, at most 2 KB. */
  readonly task: string;
  readonly createdAt: number;
  readonly budget: UnattendedBudget;
  readonly route: RouteSnapshot;
  readonly tier: IsolationTier;
  readonly lang: "en" | "es";
}

/** ~/.freevibe/sandboxes/<id>/status.json (0600). Rewritten by temp + rename after every step. */
export interface RunStatusFile {
  readonly v: 1;
  readonly id: string;
  readonly status: RunStatus;
  readonly step: number;
  readonly attemptsUsed: number;
  readonly byProvider: Readonly<Record<string, number>>;
  readonly waitingUntil?: number;
  readonly endedBy?: EndReason;
  readonly updatedAt: number;
}

/**
 * One line of ~/.freevibe/sandboxes/<id>/progress.jsonl (0600, append-only, each line under 4 KB).
 * Every string field can carry model text: `freevibe jobs` prints each one through stripTerminal and
 * safeLabel, never raw.
 */
export type ProgressEvent =
  | { readonly v: 1; readonly k: "start"; readonly t: number; readonly resumed: boolean }
  | { readonly v: 1; readonly k: "probe"; readonly t: number; readonly ok: boolean; readonly items: readonly ProbeItemResult[] }
  | { readonly v: 1; readonly k: "attempt"; readonly t: number; readonly provider: string; readonly model: string }
  | { readonly v: 1; readonly k: "tool"; readonly t: number; readonly callId: string; readonly name: string; readonly ok: boolean; readonly summary: string }
  | {
      readonly v: 1;
      readonly k: "command";
      readonly t: number;
      readonly callId: string;
      /** Redacted, at most 500 chars. */
      readonly command: string;
      readonly exitCode: number | null;
      readonly ms: number;
    }
  | { readonly v: 1; readonly k: "wait"; readonly t: number; readonly until: number; readonly reason: "pace" | "shared-hour" | "bench" | "quota" }
  | { readonly v: 1; readonly k: "note"; readonly t: number; readonly note: "landing" | "repeating" | "markup-leak" }
  | { readonly v: 1; readonly k: "interrupted"; readonly t: number; readonly callIds: readonly string[] }
  | {
      readonly v: 1;
      readonly k: "end";
      readonly t: number;
      readonly reason: EndReason;
      /** The model's last text, redacted, at most 2 KB. Shown only under «La IA dice (freevibe no lo ha comprobado)». */
      readonly modelSays?: string;
    };

/** ~/.freevibe/sandboxes/runner.lock (0600, O_EXCL). One unattended run per machine. */
export interface RunnerLock {
  readonly v: 1;
  readonly runId: string;
  readonly pid: number;
  /** `ps -o lstart= -p <pid>` when the runner started; `jobs stop` signals the pid only if it still matches. */
  readonly pidStartedAt: string;
  readonly hostname: string;
  readonly startedAt: number;
  /** Stale when startedAt is older than the last boot (Date.now() − os.uptime()·1000), the hostname differs, or the pid is gone. */
  readonly bootTimeMs: number;
}

/** Exit codes of `freevibe -p … --sandbox` and `freevibe jobs` (§15.11). 0, 3 and 4 keep their §9 meaning. */
export type SandboxExitCode =
  | 0 /** finished (or started, with --detach) */
  | 1 /** unexpected error; the copy is kept */
  | 2 /** precondition: flags, folder, trust, another run active */
  | 3 /** an action needed approval nobody could give (attended grade) */
  | 4 /** quota did not come back before the deadline */
  | 5 /** sandbox unavailable before start: nothing ran */
  | 6 /** a run limit stopped it: requests, time or no progress */
  | 7 /** sandbox lost mid-run; work kept, resumable */
  | 130 /** stopped by the user */;

/* ───────────────────────── Events for the app (§15.12) ───────────────────────── */

export type SandboxEvent =
  | { readonly kind: "probe-start" }
  | { readonly kind: "probe-done"; readonly ok: boolean; readonly failed?: ProbeItemId }
  /** queued: waiting for the VM-wide command slot (one command container at a time in freevibe's VM). */
  | { readonly kind: "command-container"; readonly state: "queued" | "created" | "started" | "removed" }
  | { readonly kind: "lost"; readonly reason: LostReason }
  | { readonly kind: "budget"; readonly attemptsUsed: number; readonly maxAttempts: number; readonly deadline: number };
```

### C.5 Compile evidence and the contract test

**Harness** [ran here], in a scratch folder on the design machine (`sandbox-spikes/final/tsc/`):
- a copy of `freevibe/src`;
- overlaid with `agent-work/s0/src`, then with C.2, C.3 and C.4;
- with `freevibe/node_modules` linked in.

**Commands:**
- `tsc -p tsconfig.json` (the project's compiler options plus `noEmit`): rc 0.
- The same with `--exactOptionalPropertyTypes`: rc 0.
- The baseline without A13: rc 0.
- `eslint` with the project config on the three files: rc 0.

**`tests/sandbox-contract.test.ts` (S0).** It wraps the body below in a function that is never called, plus one `it("compiles")`, because `pnpm typecheck` type-checks `tests/`. All 9 `@ts-expect-error` lines fire [ran here; case 9 also checked by removing its directive: TS2741]. An unused directive is itself a compile error, which is how the harness caught one misplaced directive while this was written.

```ts
// Compile-only checks for the A13 contract. Every @ts-expect-error must fire (tsc fails if one does not).
import type {
  HostToolContext,
  PermissionMode,
  Redactor,
  SandboxToolContext,
  ToolContext,
  AgentHost,
} from "../src/agent/types.js";
import type {
  ApplyChanges,
  HostExecutor,
  ReviewedSelection,
  SandboxCommandAutoApproval,
  SandboxExecutor,
  SandboxLease,
  UnattendedHost,
  GateDecision,
} from "../src/agent/sandbox/types.js";
import { freevibePaths, freevibeWorkRoot } from "../src/lib/paths.js";

declare const host: HostExecutor;
declare const sandbox: SandboxExecutor;
declare const redactor: Redactor;
declare const signal: AbortSignal;
declare const autoApprove: SandboxCommandAutoApproval;
declare const apply: ApplyChanges;
declare const agentHost: AgentHost;
const mode: PermissionMode = "ask";

const base = { root: "/p", signal, mode, outBudgetChars: 1000, redactor };
const hostCtx: HostToolContext = { ...base, executor: host };
const sandboxCtx: SandboxToolContext = { ...base, executor: sandbox };
const anyCtx: ToolContext = sandboxCtx;

// Positive: the auto-approval input accepts a sandbox context.
autoApprove(sandboxCtx);
// Positive: narrowing a ToolContext by executor.kind reaches the sandbox branch.
if (anyCtx.executor.kind === "sandbox") autoApprove(anyCtx);

// 1. Host executor auto-approval does not compile.
// @ts-expect-error a HostToolContext cannot reach the auto-approval path
autoApprove(hostCtx);

// 2. A ToolContext without an executor does not compile (no host default).
// @ts-expect-error executor is required
const noExecutor: ToolContext = { ...base };

// 3. A SandboxToolContext holding a host executor does not compile.
// @ts-expect-error executor must be a SandboxExecutor
const mixed: SandboxToolContext = { ...base, executor: host };

// 4. A lease cannot be written as a literal (brand symbol is not exported).
// @ts-expect-error the brand property is missing, so a literal is never a lease
const literalLease: SandboxLease = {
  tier: "vm-dedicated",
  grade: "auto",
  platform: "darwin",
  engineId: "e",
  imageId: "sha256:x",
  probedAt: 0,
  status: () => "active",
  lostReason: () => undefined,
};

// 5. UnattendedHost without beforeRequest does not compile.
// @ts-expect-error beforeRequest is required
const noBudget: UnattendedHost = {
  unattended: true,
  executor: sandbox,
  emit: agentHost.emit,
  askPermission: async () => ({ kind: "deny", note: "Nobody can approve this now." }),
  ask: async () => ({ kind: "stop" }),
};

// 6. UnattendedHost cannot allow a permission request.
const allows: UnattendedHost = {
  unattended: true,
  executor: sandbox,
  emit: agentHost.emit,
  // @ts-expect-error only deny is assignable
  askPermission: async () => ({ kind: "allow" }),
  ask: async () => ({ kind: "stop" }),
  beforeRequest: async (): Promise<GateDecision> => ({ kind: "allow", landingNote: false }),
};

// 7. UnattendedHost cannot answer add-key.
const addsKey: UnattendedHost = {
  unattended: true,
  executor: sandbox,
  emit: agentHost.emit,
  askPermission: async () => ({ kind: "deny", note: "Nobody can approve this now." }),
  // @ts-expect-error add-key is excluded for unattended runs
  ask: async () => ({ kind: "add-key" }),
  beforeRequest: async (): Promise<GateDecision> => ({ kind: "allow", landingNote: false }),
};

// 8. Apply without a ReviewedSelection does not compile.
// @ts-expect-error a plain object is not a ReviewedSelection
void apply({ sandboxId: "s", entries: [], reviewedAt: 0 });

// 9. A look-alike executor (kind "sandbox", a real lease, run() on the host) is not a SandboxExecutor.
declare const realLease: SandboxLease;
const lookAlike: SandboxToolContext = {
  ...base,
  // @ts-expect-error the executor brand is missing, so a literal is never a SandboxExecutor
  executor: {
    kind: "sandbox",
    id: "x",
    lease: realLease,
    projectRoot: "/real",
    root: "/p",
    shellLabel: "/bin/bash",
    run: host.run,
    quiescent: () => true,
    stop: async () => undefined,
    dispose: async () => undefined,
  },
};

// Positive: apply() takes a ReviewedSelection, which only review-view.ts mints; the cast ban forbids a cast here.
declare const minted: ReviewedSelection;
void apply(minted);

// Positive: a plain AgentHost (normal session) needs no beforeRequest.
const plainHost: AgentHost = { emit: agentHost.emit, askPermission: agentHost.askPermission, ask: agentHost.ask };

// Paths.
const workRoot: string = freevibeWorkRoot();
const sandboxes: string = freevibePaths().sandboxes;

export { noExecutor, mixed, literalLease, noBudget, allows, addsKey, lookAlike, plainHost, workRoot, sandboxes };
```

---

## Part D. Slices S17–S26

### D.1 Does the sandbox gate the 0.1.0 launch? **Yes, by owner decision (A14).** The text below was the design's original recommendation and is kept only as history.

**Decision.** 0.1.0 ships with the seam (A13.11 duties) and no sandbox code. S17–S26 run on `feat/sandbox` after launch.

**Reasons:**
1. Nothing in 0.1.0 depends on it. Normal mode is complete and honest with today's §5.3 sentence.
2. Grade `auto`, the part the owner asked for, rests on S17. S17 needs owner-approved side effects: starting the default VM starts another project's 9 containers, and a new Colima profile may download about 330 MB. Gating launch on S17 would gate it on those approvals.
3. The seam is cheap now and expensive later. A required executor touches every tool, which is why it lands in S0 and wave 2 and not after launch.
4. Shipping a half-sandbox would contradict the public copy. Part E's rows are added only when S26 ships.

### D.2 Slice table (exclusive ownership; branch `feat/sandbox`; every slice ends with `pnpm typecheck && pnpm lint && pnpm test` green)

| Slice | Owns (exclusive) | Depends on | Wave | Gates launch | Done when |
|---|---|---|---|---|---|
| **S17 Unattended gate** (lead, owner-approved) | `src/agent/sandbox/gate.ts`, `docs/research/sandbox-s17.md`, `scripts/sandbox/{s17-colima,s17-latency,s17-probe,s17-vm}.sh` | S0 (measurements need nothing; files land after S0) | 1–4 (lead, in parallel) | yes | Part F.3 run end to end and recorded with pass or fail per step. `gate.ts` holds the measured `IMAGE_PIN` (registry-rooted, with the rootfs tree hash), the kernel and runc minimums and the latency. `UNATTENDED_GATE_PASSED` is `true` only if every F.3 gate passed. If any failed, it stays `false` and no platform gets grade `auto` |
| **S18 Names and flag tables** | `src/agent/sandbox/canonical.ts`, `src/agent/sandbox/review/flags.ts`, `tests/sandbox-canonical.test.ts`, `tests/sandbox-flags.test.ts`, `tests/sandbox-flags-targets.test.ts` | S0, S2 | 7 | no | §15.9.2 and §15.9.3 rows, the merged-tree `git-metadata` check and the git-config sniff; APFS rows on macOS CI; the targets drift table |
| **S19 Engine client** | `src/agent/sandbox/host-spawn.ts`, `src/agent/sandbox/engine/{docker-cli,colima,detect,image,inspect-schema}.ts`, `tests/sandbox-host-spawn.test.ts`, `tests/sandbox-engine-client.test.ts`, `tests/sandbox-engine-detect.test.ts`, `tests/helpers/fake-docker.ts` | S0, S17 (`gate.ts`) | 7 | no | Inv 2 and Inv 8 tests with a fake docker binary; `host-spawn.ts` runtime checks; zod schemas from recorded `info` and `inspect` fixtures |
| **S20 Workspace** | `src/agent/sandbox/workspace/{copy-in,manifest,safe-fs,layout,retention}.ts`, `tests/sandbox-workspace-copy.test.ts`, `tests/sandbox-workspace-safe-fs.test.ts` | S0, S2, S3 (`ignore.ts`), S18, S19 (`host-spawn.ts`) | 7 | no | Inv 3 and Inv 5 copy rows (fake `cp` argv); safe-fs swap and FIFO cases; parking; `git check-ignore` parity in CI |
| **S21 Executor and probe** | `src/agent/sandbox/{executor,container-args,probe,session}.ts`, `tests/sandbox-executor-run.test.ts`, `tests/sandbox-executor-args.test.ts`, `tests/sandbox-probe.test.ts`, `tests/sandbox-orphan-sweep.test.ts`, `tests/e2e/sandbox-live.test.ts` | S4, S19, S20 | 8 | no | Inv 1 and Inv 2 tests with fake docker; VM identity, command slot, disk guard and orphan sweep. The lead runs the live test on this Mac against the `freevibe` profile and Colima default: P1–P14 pass on the first; P2, P13 and P14 are n/a and the grade is `attended` on the second |
| **S22 Review and apply** | `src/agent/sandbox/review/{changes,apply}.ts`, `src/app/sandbox/review-view.ts`, `tests/sandbox-review-changes.test.ts`, `tests/sandbox-review-limits.test.ts`, `tests/sandbox-apply-escape.test.ts`, `tests/sandbox-apply-write.test.ts` | S3 (diff, undo), S14, S18, S20 | 8 | no | Inv 4 fixture green, including the end-to-end `git status` with no marker; the review limits; headless frames of the review screen at 3 widths |
| **S23 Unattended host and budgets** | `src/agent/unattended/{host,budget,pacing,stuck}.ts`, `tests/unattended-host-answers.test.ts`, `tests/unattended-host-budget.test.ts`, `tests/unattended-host-pacing.test.ts`, `tests/unattended-billing.test.ts`. **Amends after S5 merged:** `catalog/providers.json` and `src/catalog/schema.ts` (the `billing` field) | S0, S5, S6 (event log), S11 | 8 | no | Inv 6 host rows, including the overshoot bound with a 5× retrying mock router, the Kilo pace and the billing filter; every catalog provider has a `billing` value (Cloudflare `possible`) |
| **S24 Runner and jobs CLI** | `src/agent/unattended/{runner,lock,progress,keep-awake,notify,run-task}.ts`, `src/commands/jobs.ts`, `tests/unattended-runner-lifecycle.test.ts`, `tests/unattended-runner-resume.test.ts`, `tests/jobs-cli.test.ts` | S12, S21, S23 | 9 | no | Inv 6 runner rows. The lead runs one 15-minute unattended run on this Mac on local Ollama (no cloud quota), closes the terminal and stops it from another terminal; then one where the runner is SIGSTOPped and `jobs stop` must escalate |
| **S25 App integration** | `src/app/sandbox/{activate-card,delegate-card,jobs-view,engine-cards,badge,copy,commands}.ts`, `tests/sandbox-app-cards.test.ts`, `tests/sandbox-app-commands.test.ts`, `tests/sandbox-copy-honesty.test.ts`. **Amends after their owners merged:** `src/cli.ts`, `src/app/slash.ts`, `src/app/controller.ts` (S15); `src/app/views/footer.ts`, `src/app/views/help.ts` (S14) | S15, S21, S22, S24 | 10 | no | Inv 7; every §15.11 command; PTY smoke of `/aislar` → `/aplicar` on this Mac |
| **S26 Docs and release** | `docs/sandbox.md`, `docs/aislar.md`. **Amends:** `README.md`, `README.es.md`, `RUN.md`, `SECURITY.md`, `docs/decisions.md`, `dist/**` (S16) | all | 11 | no | Part E rows added; `pnpm build` reproducible; §12.4 sandbox gates recorded |
| S27 Seatbelt, `attended` only (later) | `src/agent/sandbox/seatbelt/**` | F.4 gates | later | no | F.4 passed; never grade `auto` |
| S28 Dependency step (later) | `src/agent/sandbox/deps/**` | S21 | later | no | §15.8 shape |
| S29 Apple `container` and podman (later) | `src/agent/sandbox/engine/{apple-container,podman}.ts` | F.5 | later | no | Its own gate; P1–P14 equivalents |

### D.3 Waves (continuing §13)

| Wave | Slices |
|---|---|
| 0–6 | unchanged, plus the A13.11 duties inside S0, S3, S4, S9, S11, S12, S14 and S15 |
| 7 | S17, S18, S19, S20 |
| 8 | S21, S22, S23 |
| 9 | S24 |
| 10 | S25 |
| 11 | S26 |

- **Lead load (A14).** S17 is lead-owned and runs during waves 1–4, in parallel with the builders. Its measurements were started on 2026-12-04 with the owner's approval (new `freevibe` Colima profile, `node:24-bookworm-slim` pulled directly; the default profile is never started).
- **Order inside wave 7.** S19 needs S17's `gate.ts` file to exist. S17 creates it on day one with `UNATTENDED_GATE_PASSED = false` and placeholder pins, then fills the values in.

### D.4 Ownership check [ran here]

`ownership-check.mjs` checked the lists above against the 17 §13 slices it parsed from `agent-app.md` (S0–S16):
- it expands brace lists;
- it treats `*` and `**` as globs.

Result: **0 problems**.
- The 74 new S17+ paths are disjoint from every §13 path and glob, and from each other (re-run after the red-team fixes; it was 67 before).
- Every pre-launch duty file in A13.11 is owned by the slice it is assigned to. Example: `tests/agent-tools-read-hardening.test.ts` falls in S3's `tests/agent-tools-*.test.ts`; `tests/agent-instructions.test.ts` is S9's and `tests/first-run.test.ts` is S15's.
- New pre-launch files (`src/agent/exec/host-executor.ts`, `tests/sandbox-contract.test.ts`, `tests/sandbox-arch.test.ts`, `tests/agent-loop-gate.test.ts`, `tests/helpers/fake-sandbox-executor.ts`) fall inside no other slice.
- The only edits to files of other slices are the S23, S25 and S26 amends. They happen after S5, S14, S15 and S16 have merged, are listed explicitly, and each file is amended by exactly one sandbox slice. S23 amends S5's `catalog/providers.json` and `src/catalog/schema.ts`.

---

## Part E. Public copy (added at launch by the final docs slice, S16+S26; A14)

### E.1 copy.md key points

**One new row** (place it after "Asks before it…"):

| EN | ES |
|---|---|
| **Can work alone on a copy (optional).** On a Mac with Apple silicon and Colima, freevibe can leave the AI working unsupervised on a copy of your project. Its commands run in a virtual machine of freevibe's, with no internet; the AI itself is still online. Your project only changes when you review and apply the result. This lowers the risk; it doesn't remove it, and what the AI reads still goes to its provider. | **Puede trabajar sola en una copia (opcional).** En un Mac con Apple Silicon y Colima, freevibe puede dejar a la IA trabajando sin supervisión en una copia de tu proyecto. Sus comandos se ejecutan en una máquina virtual de freevibe, sin internet; la IA sigue en internet. Tu proyecto solo cambia cuando revisas y aplicas el resultado. Esto reduce el riesgo, no lo elimina, y lo que la IA lee sigue yendo a su proveedor. |

**Required edit of the existing row in the same change.** Once unattended exists, the current wording ("nothing … runs a command … without your OK") is no longer true, so it must change at the same time:

| EN | ES |
|---|---|
| **Asks before it touches your project.** Nothing changes your project, and no command that could change anything runs on it, without your OK. Your keys and `.env` files are never sent to an AI. | **Pregunta antes de tocar tu proyecto.** Nada cambia tu proyecto ni ejecuta en él un comando que pueda cambiar algo sin tu permiso. Tus claves y tus archivos `.env` nunca se envían a una IA. |

### E.2 README "Inside the app" rows (append to the table)

**English (`README.md`):**

| Command | What it does |
| --- | --- |
| `/sandbox` | Work on an isolated copy of your project; its commands run with no internet (the AI itself is online). Your project changes only when you apply the result |
| `/delegate` | Let the AI work alone on a copy, within the limits you set (Mac with Apple silicon and Colima; optional) |
| `/jobs` | See and stop work running on its own |
| `/apply` | Review the changes in the copy and apply the ones you choose |

**Spanish (`README.es.md`):**

| Comando | Qué hace |
| --- | --- |
| `/aislar` | Trabaja en una copia aislada de tu proyecto; sus comandos se ejecutan sin internet (la IA sigue en internet). Tu proyecto solo cambia cuando aplicas el resultado |
| `/encargar` | Deja a la IA trabajando sola en una copia, con los límites que pongas (Mac con Apple Silicon y Colima; opcional) |
| `/trabajos` | Mira y para los trabajos que van solos |
| `/aplicar` | Revisa los cambios de la copia y aplica los que elijas |

**Optional `## Commands` row:**
- en: `freevibe jobs` · List, watch and stop tasks that run on their own.
- es: `freevibe jobs` · Lista, sigue y para los trabajos que van solos.

---

## Part F. Verification plan

### F.1 Before launch: the seam (A14: §15 also ships, so F.3 and the S21/S24/S25 live checks gate launch too)

| # | Run | Pass |
|---|---|---|
| 1 | `pnpm typecheck && pnpm lint && pnpm test` on `feat/app` | green; `tests/sandbox-contract.test.ts` with all 9 directives firing (an unused directive fails typecheck) |
| 2 | `pnpm vitest run tests/sandbox-arch.test.ts` | arch cases (a)–(e) of §15.15: no `child_process` or `cluster` import in `src/agent/tools/**`; `run.ts` imported only by `host-executor.ts`; brand casts only in their minting files and the S0 helper |
| 3 | `pnpm vitest run tests/agent-permissions-sandbox.test.ts tests/agent-loop-gate.test.ts tests/agent-tools-read-hardening.test.ts tests/agent-instructions.test.ts tests/first-run.test.ts` | green, including the one-send-function cases, the `lstat` git root and the work-root refusal |
| 4 | Host parity: the §12.4 A live e2e (Kilo and local) through `HostExecutor` | same results as before A13 (the M1 gate, unchanged) |
| 5 | The FIFO and symlink-swap cases in `tests/agent-tools-read-hardening.test.ts` (no model call) | `read_file` on a FIFO errors in under 100 ms; nothing hangs |
| 6 | (removed by A14: the sandbox commands ship and are announced in 0.1.0) | – |

### F.2 Before launch, read-only, no side effects (recommended; informs S17; already done once [ran here])

```
colima version                       # 0.10.3
colima list                          # default Stopped
colima start --help | grep -E -- '--mount|--activate|--port-forwarder|--disk-image|--ssh-agent'
docker create --help | grep -E -- '--init|--pids-limit|--memory-swap|--read-only|--tmpfs|--mount|--pull'
grep -A3 '^mounts:' ~/.colima/_lima/colima/lima.yaml       # "~" writable → default is container-shared-vm
ls -l ~/Library/Caches/colima/caches/                        # 332,354,401-byte cached VM image
which container podman; ls -l /usr/bin/sandbox-exec          # container, podman absent; sandbox-exec present
```

### F.3 S17 on this Mac (owner-approved 2026-12-04; gates launch per A14; adapted: step 4 pulls into the `freevibe` profile, the default profile is never started, step 12 uses a throwaway folder, step 19 is skipped because it would sleep the owner's Mac; (S17 round 2) every `colima` call runs with `COLIMA_HOME=~/.freevibe/colima`, every `docker` and `colima` call is timed (§15.6), and the scripts are `s17/scripts/s17-{common,colima,probe,vm,latency}.sh`)

**Owner approvals to ask for first:**
- (a) (S17 round 2: obsolete. Step 4 pulls by index digest straight into freevibe's engine, so the `default` profile is never started.) ~~Starting Colima `default` starts another project's 9 supabase containers. It is needed only for step 4. `colima stop` deletes the `colima` docker context; restore it as in spike B.~~
- (b) Creating the `freevibe` profile may download a VM image (about 330 MB) if `-i` with the cached image is refused.
- (c) Step 4 reads image metadata from Docker Hub's registry API (an anonymous token and two manifest reads, a few KB; no layers).
- (d) Step 16 deletes and recreates the `freevibe` profile once, as unattended runs will.

Record every output in `docs/research/sandbox-s17.md`.

| # | Step | Command (abridged) | Pass |
|---|---|---|---|
| 1 | Work root | `mkdir -p ~/.freevibe-work && chmod 700 ~/.freevibe-work` | – |
| 2 | Create the profile with no download | (S17 round 2) `COLIMA_HOME=~/.freevibe/colima`, with `colima.yaml` and `_lima/_config/override.yaml` written first (§15.6); `colima start -p freevibe -i ~/Library/Caches/colima/caches/b0992ab88f5a3c0c436bbb3065c01466f20dc1dd0eb0a60299d410176f21a1c3 -V "$HOME/.freevibe-work:w" --activate=false --port-forwarder none --cpus 2 --memory 3 --disk 20 --vm-type vz --mount-type virtiofs`, with the nftables `provision` script in `colima.yaml`; watch `ls -l ~/Library/Caches/colima/caches/` and the network | rc 0, no new download, time recorded. If Colima insists on downloading: stop and ask the owner (size shown) |
| 3 | P2 by hand | (S17 round 2: paths under `~/.freevibe/colima/`) `grep -A4 '^mounts:' ~/.freevibe/colima/_lima/colima-freevibe/lima.yaml`; `grep -E 'forwardAgent\|rosetta' ~/.freevibe/colima/freevibe/colima.yaml ~/.freevibe/colima/_lima/colima-freevibe/lima.yaml`; `colima ssh -p freevibe -- cat /proc/mounts`; `colima ssh -p freevibe -- ls -la "$HOME"` | exactly one writable mount at `$HOME/.freevibe-work`; `forwardAgent: false` in both; `rosetta: false`; record **every** `/proc/mounts` line and its fstype: exactly one host share, and the Lima-internal mounts (cidata, anything else) become P2's allowlist; only `.freevibe-work` under the home path. Record the profile's folder names (`_lima/colima-freevibe` is the expected name) |
| 4 | Pin the image from the registry, pull by index digest | `curl` an anonymous token for `library/node`, then the index for `node:24-bookworm-slim` and its linux/arm64 manifest (metadata only); (S17 round 2, A-PULL) `docker -H <freevibe sock> pull node:24-bookworm-slim@sha256:<index>` under the pull rules (`fw-pull.nft`), then the full rules again; no `default` profile, no `save \| load`. ~~[unverified: S17 round 1 ran this pull with the whole table deleted, and round 2 tested the pull rules only with a registry HEAD; step 4 passed on the pin match, not on this command under the pull rules]~~ (S17 round 3) Ran for real (`s17-vm.sh pull`, log r3/02): the loaded image was removed first, so all 5 layers were downloaded; the pull ran under `fw-pull.nft` (rc 0, 4.63 s, `docker pull` deadline 300 s), with `fw.nft` re-applied right after (window 5.27 s); the index, arm64 manifest and config blobs hash to the pinned digests, and the layer list equals the pin; `.Id` is the index digest, P4's tree hash is `9481007d…`, and P13 passed after the window. The registry metadata was not re-read with `curl` in round 3, because only the pull was approved; the pin comes from round 1's registry reads (`s17/state/`); `docker -H …freevibe… image inspect` (`.Id`, `.RepoDigests`) and `docker info --format '{{.DriverStatus}}'` (which image store); `colima stop`; restore the `colima` context | the moved image's config digest equals the registry's arm64 **config** digest (under the containerd store, compare the index or manifest digest instead, whichever `.Id` is) → write `IMAGE_PIN` (index, manifest and config digests from the registry, the accepted IDs). Record the image store and whether `RepoDigests` survived `load`. Then compute `ROOTFS_TREE_SHA256` in a probe container and record it |
| 5 | Context side effects | `docker context ls` before and after `colima start -p freevibe` and `colima stop -p freevibe` | the user's contexts are unchanged. If not, freevibe must restore them, and §15.6 is amended |
| 6 | `--mount` with an unshared source | `docker -H …freevibe… run --rm --pull never --mount type=bind,src=/tmp/nowhere,dst=/x <id> true` | errors out (it does not create an empty folder). Record the result either way; P12 covers it |
| 7 | Per-command latency | `scripts/sandbox/s17-latency.sh`: 20× `create` (the full §15.6 args) → `inspect` → `start -a` (`true`, then `node -e 0`) → `rm -f`; median and p95 | median ≤ 1.0 s and p95 ≤ 2.0 s; otherwise record it and keep per-command for grade `auto` (§15.6) |
| 8 | Probe by hand | `scripts/sandbox/s17-probe.sh` runs P1–P14 (P14: S17 round 2) as shell commands against the freevibe socket, including the P10 canary under `~/.freevibe` searched in the container and with `colima ssh -p freevibe -- sudo find / -name 'sandbox-canary-*' -not -path '/proc/*'`; record `docker info` kernel and runc versions as the `gate.ts` minimums; time P4's tree hash | every item as §15.7 |
| 9 | Kill and leftovers | P11, plus a `setsid sh -c 'sleep 900 &'` command, then `rm -f`; `docker ps -a --filter label=freevibe.sandbox=s17` | no container; the VM `ps` has no `sleep 900` |
| 10 | Deadline in the VM | A command `setsid sh -c 'sleep 900 &'; sleep 900` with the `timeout -s KILL 10` main process; `kill -9` the host `docker start -a` client at once; after 20 s, `colima ssh -p freevibe -- ps aux` | the container has exited and no `sleep 900` is left (`--init` + `timeout` killed the namespace with the host client gone) |
| 11 | Attach with no log driver | One command with `--log-driver none` that prints 1 MB | `start -a` streams all of it; `docker logs` has nothing |
| 12 | VM identity and restart | Record `ha.pid`, `ps -o lstart=` and `boot_id` (container and `colima ssh`); `colima stop -p freevibe && colima start -p freevibe` with **an extra mount** (`-V ~/Desktop:w`, then remove it again); re-read all three and `docker info` engine ID | the engine ID is **unchanged** (confirms why it can't be the signal) while pid or start time and `boot_id` change; `s17-probe.sh` fails P2 on the extra mount. S21's live test later repeats the restart between two commands and must end with `vm-changed` |
| 13 | VM network (P13) | Through `colima ssh -p freevibe`: `nft list ruleset`; `nc -z -w 3 1.1.1.1 443`; `nc -z -w 3 192.168.5.2 <a port a host process listens on, on 127.0.0.1>` with the rules on, then with the rules flushed (to learn whether `192.168.5.2` reaches the host's loopback) | with the rules: both fail and Lima's SSH still works; without: record what is reachable. If nftables is absent, P13 can't pass and the gate stays closed. (S17 round 2) Also, under the pull rules: an HTTPS HEAD to `registry-1.docker.io/v2/` answers, DNS resolves, and connects to `192.168.5.2` on a host port other than 53 (4198, 11434) and to non-public ranges fail; P13 fails in pull mode; then the full rules are re-applied and P13 passes |
| 14 | Quiescence without the engine | With a container running, `kill` the Lima host agent pid | the VM is gone (no `vz` process) and nothing writes the copy any more, confirming that "host agent pid gone" means "nothing writes the copy". (S17 round 2, A-TIMEOUT) **The socket fails:** ~~a timed `docker info` returns non-zero within 10 s (a deadline hit counts), and `quiesce()` asserts it.~~ (S17 round 3) a `docker info` with a **10 s deadline** (`T_DOCKER_QUIESCE`, this check only; every other `docker` call keeps 30 s, §15.6) returns non-zero. A deadline hit (rc 124) counts. The kill-and-reap overhead is allowed up to 1 s past the deadline, and `quiesce()` asserts both. The socket itself hangs: the failure comes from the deadline [ran here: S17 r3, rc 124 after 10.06 s, log r3/04; r2 used 8 s]. Then recover (kill the orphaned mux, `colima stop --force`) and show that the next start passes P1, P13 and P14 |
| 15 | Copy-in | `cp -c` per folder of freevibe's include list (3.6 MB, no `node_modules`) and of a 5,000-file fixture, into `~/.freevibe-work/s17/.staging`; `df -k` before and after; then `cp -c -R` to a `base/` | time recorded; disk use about 0 on the same APFS volume; with the project on another volume, recorded as a full copy |
| 16 | Fresh VM for a run | (S17 round 2) `time colima delete -p freevibe -f --data`; rewrite `colima.yaml` and `override.yaml`; `time colima start -p freevibe -i <cached image> …` (same args as step 2); rewrite `engine.json`; `docker info` engine ID, `docker ps -a -q \| wc -l`, `docker images -a -q \| wc -l`; P13 and P14; sha256 check of the host-side tarball; `time docker load`; `image inspect .Id`; its size (approval d) | **fresh-VM check (gate):** the engine ID differs from the one before the delete; 0 containers and 0 images before the load; `.Id` in `acceptedIds` after it; P13 and P14 pass at the first probe. Times and size recorded; the delegate card's `{s}` comes from here |
| 17 | Keep awake | `caffeinate -s -t 30 -w <a sleep 600 pid>`; `pmset -g assertions` at 5 s and at 40 s | the assertion exists at 5 s and is gone at 40 s (`-t` ends it while the pid still lives) |
| 18 | Spotlight | Write `~/.freevibe-work/s17/fv-spotlight-canary.txt` with a unique word; wait 2 min; `mdfind <word>` | not found (`.metadata_never_index` and the hidden folder) |
| 19 | Sleep and resume | Start a 300 s `sleep` command; `pmset sleepnow`; wake; `scripts/sandbox/s17-probe.sh --only P1,P2,P11,P13,P14` (P14: S17 round 2) | the items pass after wake, or the result is recorded as `sandbox-lost` (the card says it may stop and wait for a resume either way) |
| 20 | Cold start and stop | `colima stop -p freevibe; time colima start -p freevibe` | recorded (the card says "about 15 s" only if the measured value is ≤ 20 s). (S17 round 2) Measured 17.1–21.5 s over 10 starts, so the card says about 20 s |
| 21 | Cleanup | `colima stop -p freevibe` (keep the profile for S21's live test); delete `~/.freevibe-work/s17` | – |

**Gate.** `UNATTENDED_GATE_PASSED = true` only if steps 2, 3, 4, 5 (or an amended §15.6), 8 (P1–P14), 9, 10, 12, 13, 14 and 16's fresh-VM check pass (S17 round 2: P14 and the fresh-VM check added). (S17 round 3) Step 4 now passes on the amended command itself, the pull under `fw-pull.nft`, not only on round 1's pin match (log r3/02). Steps 7, 11, 15–20 set numbers and copy, not the gate; a failure in 11 (attach) or 17 (`caffeinate -t`) changes §15.6 or §15.10.4 before release. ~~Delete the whole profile with `colima delete -p freevibe` only if the gate fails.~~ (S17 round 2) Keep the profile, stopped, whether the gate passes or fails: S21's live test and any later round need it, and nothing in it is trusted, because every unattended run starts from `colima delete -p freevibe -f --data`. To remove it, `/aislar borrar` (or the same command) deletes it with its data disk.

### F.4 sandbox-exec (for S27 later; no side effects; can run any time)

Use a profile of this shape: `(deny default)`; `(allow file-read*)`, then `(deny file-read* (subpath HOME))`, then re-allow reads and writes for the workspace and the toolchain folders; no network rules.

| # | Check | Pass |
|---|---|---|
| 1 | `sandbox-exec -f p.sb -D HOME=$HOME -D WS=<ws> /bin/bash -c 'cat ~/.zshrc'` | EPERM |
| 2 | Canaries outside HOME: `$TMPDIR/fv-canary`, `/private/tmp/fv-canary`, `/Users/Shared/fv-canary` | all denied. They were readable under the beginner design's profile shape (judge, [ran here]), so the profile must deny them explicitly |
| 3 | LaunchServices replay: build `Esc.app` in WS, then `open -g Esc.app` and `open -a TextEdit` | both fail (spike A1 escaped under `(allow default)`) |
| 4 | Toolchain under HOME (nvm) re-allow: `node --test`, `npm test`, `git init && git commit` | pass |
| 5 | Spawn with `cwd=WS` and `PWD=WS` | no `getcwd` noise |
| 6 | `setsid` double-fork survivor after the parent is killed | **record only**: Seatbelt has no reliable way to kill it, which is why Seatbelt never gets grade `auto` |

### F.5 Apple `container` (S29 later)

Not installed on this Mac [ran here: `which container` → not found]. When the owner installs it (a download, owner-approved):
1. `container --version`.
2. Does a `--network none` equivalent exist?
3. Is there a route from the container to host services (`192.168.64.1:<gateway port>`)?
4. Is a CLI-env canary absent inside (the CVE class behind P8)?
5. Which mounts does each per-container VM get?

Until all pass, detection shows `detectado, aún no compatible` / `detected, not supported yet`.

### F.6 Stays unverified on Linux and Windows (stated in the UI as «sin verificar»)

- **Linux.**
  - Docker Engine rootful and rootless behaviour of P3–P12.
  - cgroup v1 hosts (P9 fails closed by design).
  - AppArmor and SELinux interactions.
  - `--mount` bind semantics.
  - Exit codes and kill timing.
  - Whether ext4's case sensitivity lets `Package.json` and `package.json` coexist in a copy (the `name-collision` block handles it on apply either way).
  - No keep-awake.
- **Windows.**
  - Docker Desktop with WSL2: npipe socket detection, bind semantics from `%USERPROFILE%`.
  - NTFS case and 8.3 behaviour against `canonical()`.
  - `stop.request` timing.
  - Path mapping of `/work/<cwd>`.
  - No keep-awake (the card never implies an overnight run there; unattended is refused).
- **Both.**
  - The CI `tests/e2e/sandbox-live.test.ts` skips unless an engine **and** the pinned image are present (`docker image inspect`). It is never run in CI.
  - Unit tests run on all 3 OSes with the fake docker binary.

---

## Part G. Decisions log (one line each, for `docs/decisions.md`)

- 2026-12-04 sandbox: the base is the unattended design (S3 tools unchanged, rooted at the copy). Its seam costs the least, and the judges' security fixes all apply on top of it.
- 2026-12-04 sandbox: a host copy under `~/.freevibe-work`, bind-mounted, instead of a docker volume plus a tar helper. The dedicated VM mounts only that folder, so it exposes no more than the volume design while skipping the helper protocol and the S2/S3 restructuring. [judge conflict: security vs feasibility]
- 2026-12-04 sandbox: the static ban covers `node:child_process` and `node:cluster` in `src/agent/tools/**`, not `node:fs`, because the fail-open the ban targets is a host spawn and S3 keeps its fs reads. [judge conflict]
- 2026-12-04 sandbox: the dedicated Colima profile mounts only `freevibeWorkRoot()` (`-V <workRoot>:w`), not `-V none`, because `-V none` silently empties the bind (spike B). [judge conflict, middle ground]
- 2026-12-04 sandbox: unattended (grade `auto`) only on `vm-dedicated` on macOS after S17. Colima default and Docker Desktop are `attended`, because their VM can see `$HOME` or it is unproven. [judge conflict: beginner reach vs security]
- 2026-12-04 sandbox: Seatbelt is not in the first release. It comes later, as `attended` only, behind the F.4 gates, because `(allow file-read*)` leaked `$TMPDIR` and `/private/tmp` and setsid survivors can't be killed.
- 2026-12-04 sandbox: `PermissionMode` is unchanged. Auto-approval is decided in `policy.ts` from `ctx.executor` alone, so no mode cycle, setting or flag can reach it.
- 2026-12-04 sandbox: `UnattendedHost.askPermission` always denies, and `UnattendedHost` carries its `SandboxExecutor`, so headless code never pairs a host executor with an auto-approving host.
- 2026-12-04 sandbox: budgets count upstream attempts through a required `beforeRequest`, and the card states an overshoot of at most 4 (router `maxAttempts` 5), instead of adding a gate inside the S7 interceptor. [judge conflict: exact-N vs honest bound]
- 2026-12-04 sandbox: the detached runner stays in v1, because the owner asked to leave it running and the beginner judge made surviving a closed terminal a must-fix. Its second gateway's Kilo cost is handled by event-log pacing. [judge conflict: feasibility cut vs beginner must-fix]
- 2026-12-04 sandbox: pacing and bench-sync read the existing usage event log from `src/agent/unattended/`, so they add no gateway-folder file and no IPC. [judge conflict: v1 vs v1.1]
- 2026-12-04 sandbox: v1.1, not v1: the queue, the final check run by freevibe, git-branch apply, patch export, the battery warning and most task CLI verbs. This keeps v1 to the core plus the runner.
- 2026-12-04 sandbox: the time presets («2 horas», «Hasta las 07:00») stay in v1, because overnight is the main unattended case and they are constants. [judge conflict]
- 2026-12-04 sandbox: `--network none` always in v1, with no install phase. The future dependency step follows the security S26 shape only.
- 2026-12-04 sandbox: the image is `node:24-bookworm-slim`, run directly, pinned by index digest plus accepted image IDs, with no local build. It is cached on this Mac, glibc, and avoids a network build step.
- 2026-12-04 sandbox: gitignored files are excluded with S3's `ignore.ts`, not `git ls-files`, so no git process runs anywhere in the feature. A CI parity test against `git check-ignore` covers drift.
- 2026-12-04 sandbox: `canonical()` = NFKC, strip default-ignorables, upper then lower, NFKC; short names are blocked. It over-matches on purpose; there is no case-fold table, so no new dependency.
- 2026-12-04 sandbox: one container per command (create → inspect → start → rm), because nothing survives a command and spike B's timings suggest well under 1 s. The warm-keeper fallback is `attended` only.
- 2026-12-04 sandbox: `--mount type=bind` instead of `-v`, so an unshared source errors instead of becoming an empty folder (S17 confirms; P12 catches it anyway).
- 2026-12-04 sandbox: quiescence is confirmed by the engine (no container with the sandbox label), not by "our child exited".
- 2026-12-04 sandbox: the nonce lives in a read-only second bind and the probe uses its own folder, so the host never rewrites names inside `ws/`.
- 2026-12-04 sandbox: apply writes content only. The exec bit becomes a flag, not a block, so scripts stay reviewable. No symlinks, no modes, no `.git`, no host git.
- 2026-12-04 sandbox: deletions, binaries at any size, ignore files, instruction files and editor auto-run configs are flagged. Launchers, case collisions and short names are blocked.
- 2026-12-04 sandbox: names are `/aislar`, `/encargar`, `/trabajos`, `/aplicar` and `freevibe jobs`. There is no `/parar`, to avoid confusion with the daemon's `freevibe stop`.
- 2026-12-04 sandbox: exit codes keep §9's 0, 3 and 4 and add 1, 2, 5, 6, 7 and 130. `-p --sandbox` on grade `attended` exits 3 when a command needed approval.
- 2026-12-04 sandbox: `/aislar` starts a new session (the executor is fixed per session), and the card says the conversation restarts.
- 2026-12-04 sandbox: the install path is GUI first (the Docker Desktop installer for the attended tier). Colima is installed by freevibe running `brew install` after an explicit yes, or through a guide. The user is never told to type `brew install`. (Open question 7.)
- 2026-12-04 sandbox: no launch gate. Nothing in 0.1.0 needs the sandbox, and S17 needs owner-approved side effects. The seam lands in waves 0–5; sandbox code in waves 7–11.
- 2026-12-04 sandbox: S17 runs in wave 7 (after launch), not wave 5, to keep lead time on the launch. Nothing before launch depends on its numbers.
- 2026-12-04 sandbox: `freevibeWorkRoot()` is a sibling of `freevibeHome()` (`<home>-work`), so the VM never mounts anything inside `~/.freevibe` and P10 stays meaningful.
- 2026-12-04 sandbox: the copy.md "Asks before it acts" row is reworded when unattended ships, because "runs a command … without your OK" would otherwise be false.
- 2026-12-04 sandbox: foreground `-p --sandbox` runs on any grade (it exits 3 when a command needed approval). Only `/encargar` and `--detach` need grade `auto`.
- 2026-12-04 sandbox: file tools in a sandbox session run only while the executor is quiescent, enforced once in the S11 loop, so a leftover container can never race a host read.
- 2026-12-04 sandbox: the image with git, python3 and build tools is not in v1. The copy has no `.git` and no network, so they would add a network build step for little gain.
- 2026-12-04 sandbox (red team): copy-in names only included files to `/bin/cp -c`, one call per folder, into `.staging/`, then verifies and renames. Node's `COPYFILE_FICLONE` made a full copy on this Mac, and cloning the whole tree first would briefly put `.env` in the VM-visible folder.
- 2026-12-04 sandbox (red team): finished copies are parked under `~/.freevibe/sandboxes/<id>/parked/`, so the VM sees only copies in use and review never depends on the engine.
- 2026-12-04 sandbox (red team): VM identity is the Lima host agent pid plus its start time and the kernel `boot_id`, not the engine ID, which lives on the VM disk and survives restarts.
- 2026-12-04 sandbox (red team): unattended runs delete and recreate freevibe's VM and load the image from a hashed host-side tarball, and hold the VM exclusively. Attended sessions keep the VM and rely on P4's rootfs tree hash. Chosen over per-binary hashes (too narrow) and a per-session fresh VM (about 15 s more per `/aislar`; (S17 round 2) measured 22.45–23.3 s, with `colima delete -f --data`).
- 2026-12-04 sandbox (red team): the host-disk guard is a 1 s `statfs` poll with `docker kill`, plus review caps by `lstat` size. A size-capped sparsebundle as the work root was not taken: it would sit on another volume, so APFS clones would become full copies, and it adds a mount lifecycle.
- 2026-12-04 sandbox (red team): nftables in freevibe's VM is defence in depth only. A root escape can remove it, and T18 and the cards say so; no host firewall, because that needs admin rights.
- 2026-12-04 sandbox (S17 round 2): freevibe's VM gets its own Colima home, `COLIMA_HOME=~/.freevibe/colima` (A-HOME), so that a Lima `override.yaml` can stop guest→host port forwarding and the `*:53` listener for freevibe's VM only. Chosen over an override in the user's `~/.colima/_lima/_config/`, which would change the user's `default` profile too. Cost: a second Lima home and network; a missing home makes Colima fall back to `~/.colima`, so `engine/colima.ts` refuses to spawn without it.
- 2026-12-04 sandbox (S17 round 2): the C8 pull window uses a narrow ruleset (no non-public IPv4, DNS to `1.1.1.1`/`1.0.0.1`, IPv4 `:443`) instead of deleting freevibe's table, and the VM's DNS uses fixed Cloudflare resolvers (`network.dns`, `hostResolver` off). Chosen over Lima's host resolver, which needs the `*:53` forwarder. Cost: pull-time DNS goes to Cloudflare, and IPv6 is not used for the pull.
- 2026-12-04 sandbox (S17 round 2): every docker and colima call has a hard deadline, and a timeout is a lost lease. After a host-agent death the socket hangs instead of failing.
- 2026-12-04 sandbox (red team): the image pin is rooted in Docker Hub's registry metadata and a rootfs tree hash, never in a local engine; arm64 only, so Intel Macs are refused until someone measures an amd64 pin.
- 2026-12-04 sandbox (red team): files that package managers, builds or other AI tools run on their own are blocked (`host-autorun`); instruction-only files (`GEMINI.md`, `.clinerules`…) stay flagged, because they steer an AI but run nothing; `server.js` is flagged, not blocked, because "make me a server" is a core beginner request.
- 2026-12-04 sandbox (red team): a nested git directory is blocked by file name (`head`, `commondir`, `gitdir`, `packed-refs`) and by a merged-tree structure check; git-config-looking content elsewhere is a flag, because ordinary INI files have `[core]` sections.
- 2026-12-04 sandbox (red team): blocked rows open read-only, so a legitimate file can be recreated by hand; the copy's path is still never printed.
- 2026-12-04 sandbox (red team): `caffeinate -s -t`, not `-i`: an unplugged Mac sleeps and the run pauses, rather than refusing to start on battery (Node can't read the power source without another spawn).
- 2026-12-04 sandbox (red team): keyless Kilo gets a per-run pace of 60 per hour by default whenever it is in the route.
- 2026-12-04 sandbox (red team): providers that can charge money are out of unattended routes unless ticked on the card (Open question 8 for the owner: allow the tick at all?). *(Resolved by A14.5: no tick; `billingAccepted` is the literal `false`.)*
- 2026-12-04 sandbox (red team): one send function in S11 calls `beforeRequest` before every upstream send, so the overshoot bound of 4 holds for retries and summaries too.
- 2026-12-04 sandbox (red team): one sandbox spawn helper (`host-spawn.ts`) with a closed binary list and `cwd: "/"`; `SandboxExecutor` is branded, and only `executor.ts` and one S0 test helper mint it.
- 2026-12-04 sandbox (red team): no git process finds the git root, in any session (an `lstat` walk), and normal mode refuses to work inside the copies folder.
- 2026-12-04 sandbox (red team): one command container at a time in freevibe's VM, so concurrent sessions queue instead of running the VM out of memory.
- 2026-12-04 sandbox (red team): unattended results pre-select only source and data extensions.
- 2026-12-04 sandbox: unreviewed copies are kept 30 days, like sessions (A6), with a notice; closes Open question 6.

---

## Appendix. Judge must-fixes and grafts → where they are closed

**Security judge must-fixes:**

| Must-fix | Closed in |
|---|---|
| Fail-open default executor | Part C (required, union), §15.3, Inv 1 tests |
| Lease-keyed allow; typed headless pairing | §15.4, §15.3 last bullet, `UnattendedHost.executor`, contract test cases 1, 6 |
| Unattended only on a VM proven to mount nothing from the host | §15.2, §15.7 P2, grade rule |
| S17 is a blocking gate | Part D S17, F.3 gate line, `UNATTENDED_GATE_PASSED` |
| No auto-approval on Seatbelt | §15.2 later tiers, S27 `attended` only |
| `canonical()` everywhere, with fixture rows | §15.9.3, Inv 4 and Inv 5 tests |
| Hard links excluded | §15.5 table, Inv 5 fixture `notes.txt` |
| Gitignored excluded | §15.5 table |
| Host access only through `O_NOFOLLOW` + `fstat` or temp + rename; nonce off `ws/` | §15.5 host access, §15.7 P12 |
| Deletions flagged; binaries at any size; launchers blocked | §15.9.2 |
| Branded `ReviewedSelection`; arch test | Part C, §15.9.5, Inv 1 and Inv 4 tests |
| Budget hook in S0 | `AgentHost.beforeRequest?`, `UnattendedHost.beforeRequest`, A13.11 S11 |
| AGENTS.md from the real project | A13.5, §15.10.5 |
| Install step shape | §15.8, S28 |
| No host git in apply | §15.9.5 |
| Local engine and client hygiene | §15.6 |
| Honest per-tier sentences, render test, copy.md wording | §15.12.3, §15.12.7, Part E.1 |

**Beginner judge must-fixes:**

| Must-fix | Closed in |
|---|---|
| Seatbelt branch stated | branch "no Seatbelt in v1" (§15.2); no «sin instalar nada» copy |
| Survives a closed terminal; lid line | §15.10.4, delegate card |
| No `brew install` instruction; GUI first; prerequisites; «sin verificar» before install | §15.12.6 C9, C11–C14 |
| Real download sizes | §15.12.5 (measured 332 MB VM image; 81 MB is Docker Hub's figure, labelled as such), C8 |
| Protects and does-not-protect on the first screen, per tier | §15.12.2 |
| No top label on a home-seeing VM; caveat in the badge | §15.12.1 |
| An upgrade doesn't silently break the workflow | activation card dependency line, §15.8, prompt note |
| Network-install copy | §15.8 (S28) |
| Deletions unselected; ignore files flagged; canonical | §15.9.2, §15.9.3 |
| "La IA dice (no comprobado)" | §15.9.4, §15.12.4 `model.says` |
| Fixed route with badges; Kilo shared line | §15.10.2, delegate card |
| `/aislar` restarts the conversation | §15.12.2, §15.3 |
| No branch apply, no queue | §15.10.6, Part G |
| Windows track | §15.17, C13, F.6 |
| One set of names and exit codes; no `/parar` | §15.11, Part G |

**Feasibility judge must-fixes:**

| Must-fix | Closed in |
|---|---|
| Required executor | Part C |
| Dedicated profile vs bind mount | `-V <workRoot>:w`, §15.6, F.3 step 3 |
| CLI env: `HOME` | `--env HOME=/tmp/home` explicit; CLI env `{PATH, HOME, DOCKER_CONFIG}`, §15.6 |
| Overshoot bound | §15.10.2 |
| v1 scope cut | §15.10.6, Part G |
| Case-insensitive flags | §15.9.3 |
| Latency measured, with a fallback | F.3 step 7, §15.6 |
| Downloads owner-gated | F.3 approvals; `docker save \| docker load` |
| CI gating on image presence | A13.10, F.6 |
| Seatbelt never unattended | S27 |
| Lead bandwidth and waves | Part D.3 |
| No S2/S3 restructuring | Part G lines 1–3 |

**Grafts.** All named grafts are taken except those listed here.

**Deferred to v1.1** (Part G gives each a one-line reason):
- final check run by freevibe (its label is also banned);
- the queue;
- git-branch apply (never in v1);
- the battery warning.

**Not taken in v1:**
- **The image with git, python3 and build tools** (beginner/feasibility). The copy has no `.git` and no network, so those tools add a network build step for little gain. The card and the prompt state the limit instead.
- **Offering the dependency step at the moment of upgrade** (beginner). The only acceptable shape is S28's (manifest and lockfile only, `--ignore-scripts`, allowlisted https). Until S28 exists, the activation card says plainly that tests may not run.

**Taken in changed form:**
- The dedicated VM mounts only `freevibeWorkRoot()`, not nothing (Part G line 4).
- Node 24 instead of Node 22 for the pinned bookworm-slim image (cached here).
- The first latency gate runs on the freevibe profile with that image, not on Colima default with alpine (F.3 step 7).
- `/tareas` and `freevibe task` become `/trabajos` and `freevibe jobs`.
- The dedicated VM is offered as `/aislar preparar`, not `/aislar nivel`.
- `caffeinate` and the osascript notification run with fixed argv only.
- The Seatbelt file helper and the canaries outside HOME are kept for S27 (F.4 rows 2–3).

---

## Red-team log

A red team attacked the design above (16 attacks, 11 honesty problems, 9 feasibility problems). Every item is resolved, or its remainder is stated as residual risk (attack 8), in the sections named here. "Test" names the file that must fail if the fix regresses; `S17 n` is a step of Part F.3.

### Attacks

| # | Attack | Severity | Resolution | Where | Test |
|---|---|---|---|---|---|
| 1 | Four plain files (`HEAD`, `config` with `fsmonitor`, `objects/…`, `refs/…`) turn a folder into a git repository whose fsmonitor runs on the host | critical | **Fixed.** New block `git-metadata`: any added or changed `head`, `commondir`, `gitdir` or `packed-refs` (canonical names), and any change inside a folder that looks like a git directory in the merged tree (real listing plus changes, empty folders counted). Lead re-ran the plant: it also fires with empty `objects/` and `refs/`, with no parent repository, and as `head` + `CONFIG`. Git-config-looking content elsewhere is flagged (`git-adjacent`), not blocked (ordinary INI files have `[core]`). No git process finds the git root in any session (`lstat` walk), and `host-spawn.ts` always uses `cwd: "/"`. Docs recommend `git config --global safe.bareRepository explicit`; freevibe never sets it | §15.9.2, §15.9.5, A13.5, §15.3 | `tests/sandbox-apply-escape.test.ts` (the 4-file plant, the `head`/`CONFIG` spelling, a `config` added next to a real `HEAD` with empty `objects/` and `refs/`, and the end-to-end real `git status` in every folder with no marker); `tests/agent-instructions.test.ts` |
| 2 | New files that package managers and tools run on their own (`.pnpmfile.cjs`, `binding.gyp`, `.yarnrc.yml`, `bunfig.toml`, `patches/**`, `.cargo/config.toml`, gradle and maven wrappers, other AI tools' configs, `.githooks/**`…) were pre-selected | critical | **Fixed, with two deliberate deviations.** New block `host-autorun` with the red team's list plus `sitecustomize.py`, `usercustomize.py`, `.vscode/mcp.json`, `.codex/**`, `.windsurf/**`, `.roomodes`. The AI-tool part is kept from drifting by a test table over `src/configure/targets/` (the targets write home-level configs, so the table maps each to the project file the tool reads). Unattended results pre-select only source and data extensions. Deviations: instruction-only files (`GEMINI.md`, `.clinerules`, `.windsurfrules`) stay flagged as `instructions` because they run nothing; `server.js` is flagged (`runs-on-host`), not blocked, because "make me a server" is a core beginner request | §15.9.2, §15.9.1 step 9 | `tests/sandbox-apply-escape.test.ts` (one row per file), `tests/sandbox-flags-targets.test.ts` |
| 3 | Changed content of existing executables, of files called by existing hooks, and of tool configs was a normal change | high | **Fixed.** New flags `runs-on-host` (a modified file whose real mode has an x bit; `server.js` with no `start` script), `called-by-hook` (paths named by the real install-time scripts, husky, simple-git-hooks, pre-commit, lint-staged, `.husky/*`, a prisma generator `provider`) and `tool-config` (`*.config.*`, babel, gradle, CMake, meson, `conftest.py`, `*.tf`, `Podfile`, `Vagrantfile`, `prisma/schema.prisma`). `package-manifest` risky lines gain `main`, `packageManager`, `workspaces`, `pnpm.*`, `overrides`, `resolutions`, hook-config keys and `npm:`/`link:` specs | §15.9.2 | `tests/sandbox-apply-escape.test.ts` (`scripts/deploy.sh` already +x, `scripts/setup.js` named by the real `postinstall`, `vite.config.ts`, `server.js`), `tests/sandbox-flags.test.ts` |
| 4 | Writes into copy-excluded folders and over host files the copy never had; a planted `.so` shadows `mod.py` | high | **Fixed.** New block `excluded-path`: the copy-in predicate applied at review, plus any `added` path whose real target exists and is excluded (symlink, special, hard link, over 50 MB, ignored). The `ignored` block uses every ignore file of the baseline (`manifest.ignoreFiles`, per folder) united with the real project's current rules. New block `executable-format` by magic number and extension. `real-path-symlink` covers the last component. Real files are hashed with the hardened read | §15.9.1, §15.9.2, §15.9.5, Part C (`WorkspaceManifest.ignoreFiles`) | `tests/sandbox-apply-escape.test.ts` (`node_modules/vite/dist/node/cli.js`, `.venv/…/x.pth`, `config.local.json` ignored by a nested `.gitignore`, the `.so`, an ELF named `tool`); `tests/sandbox-review-limits.test.ts` (FIFO in the real project) |
| 5 | Host disk fill during a command, and sparse files turned into real ones at review | high | **Fixed.** A 1 s `statfs` disk guard during every command kills it under 3 GB free or 2 GiB below its start value (`ExecResult.diskGuard`). Review classifies by `lstat` size before any open (over 50 MB is never opened), and caps the walk at 70,000 entries and 2 GiB, the change set at 20,000, and checks free space before quarantining; past any cap only discard is offered (`ChangeSetResult`). Copy-in needs twice the copy's size free. The sparsebundle quota was considered and not taken (Part G) | §15.6 step 5 and limits, §15.9.1 | `tests/sandbox-review-limits.test.ts` (1 TB sparse file never opened, 100,000 empty files), `tests/sandbox-executor-run.test.ts` (fake `statfs`) |
| 6 | Orphaned command containers run forever after the app or runner dies | medium | **Fixed.** The container's main process is `timeout -s KILL <t+5>` under `--init`, so the PID namespace dies at the deadline with no host involvement [S17 10]. Orphan sweep of every `freevibe.kind=command` container older than 15 min at every app and runner start. `jobs stop` escalates: `stop.request`, SIGTERM, SIGKILL (only if the pid's start time still matches), then `docker kill` by label from the CLI. `--log-driver none` [S17 11]. The runner has a hard deadline timer | §15.6, §15.10.4, §15.11 | `tests/sandbox-orphan-sweep.test.ts`, `tests/jobs-cli.test.ts`, `tests/unattended-runner-lifecycle.test.ts`, `tests/sandbox-executor-args.test.ts` |
| 7 | A VM restart with new mounts is not detected, because the engine ID survives restarts | medium | **Fixed.** `VmIdentity` (Lima host agent pid, its start time, kernel `boot_id`) is recorded by the probe; P1 requires the container's `boot_id` to equal the one from `colima ssh`; `run()` checks pid and start time on the host before every command; any change → lease lost (`vm-changed`) → only a full probe with P2 mints a new lease. P2 also runs on wake. The engine ID stays as a secondary check, documented as not a VM-identity signal | §15.6, §15.7, Part C (`VmIdentity`, `LostReason`) | `tests/sandbox-executor-run.test.ts` (`vm-changed`), `tests/sandbox-probe.test.ts` (`boot_id` mismatch); S17 12 |
| 8 | After a container escape, the VM has internet and the host's loopback, and it persists across runs and projects | medium | **Partly fixed; the rest is stated residual.** nftables in the VM drop all egress outside the C8 pull (P13), labelled defence in depth because VM root can remove them. (S17 round 2) During the pull only DNS to fixed resolvers and public `:443` pass; guest ports are not forwarded to the Mac and the Mac has no `*:53` listener (P14); fresh VMs use `colima delete -f --data`. Finished copies are parked outside the VM-visible folder. Unattended runs get a freshly made VM loaded from a hashed host tarball, exclusively. P4 checks a rootfs tree hash, so a tampered layer with the same ID fails. P1 enforces kernel and runc minimums. The embedded gateway already needs its ephemeral token (§2.1). **Residual (no fix without admin rights):** a root escape can lift the rules and reach unauthenticated host services such as Ollama; stated in T18 and on the cards (`notprot.vm-dedicated`) | §15.6, §15.7 (P1, P4, P13, P14), §15.5 parking, §15.16 T18 | `tests/sandbox-probe.test.ts` (P13, P14 and P4 failing alone), `tests/e2e/sandbox-live.test.ts` (P13 and P14 live); S17 13, 16 (round 2: 13 narrow lift, 16 fresh-VM check, P14) |
| 9 | Fail-open seams: unbranded `SandboxExecutor`, narrow arch tests, possible host git in the copy | medium | **Fixed.** `SandboxExecutor` is branded; only `executor.ts` and `tests/helpers/fake-sandbox-executor.ts` mint it; the cast ban covers it. Arch test (d) covers every sandbox tree; (e) allows `node:child_process` under `src/agent/**` and `src/app/**` only in `exec/run.ts` and `sandbox/host-spawn.ts` (the existing `src/lib/term.ts` and `src/commands/{doctor,ide,gateway}.ts` are outside that scope). `host-spawn.ts` asserts the binary and `cwd: "/"` at runtime. Git root by `lstat` only. `HostExecutor` refuses a cwd under the work root, and normal mode refuses to open it. The copy's path is never printed; the work root has `.metadata_never_index` and a Time Machine exclusion [S17 18] | §15.3, A13.3, A13.5, A13.8, §15.5, Part C | `tests/sandbox-contract.test.ts` (case 9), `tests/sandbox-arch.test.ts` (a)–(e), `tests/sandbox-host-spawn.test.ts`, `tests/agent-exec-host-executor.test.ts`, `tests/first-run.test.ts`, `tests/agent-instructions.test.ts` |
| 10 | Unattended runs can spend real money; the route snapshot had no cost class | medium | **Fixed; one owner question.** `billing: never \| possible \| unknown` per catalog provider (S23 amends S5's catalog and schema; Cloudflare is `possible` per freevibe's own catalog note). `RouteSnapshot` carries it plus `billingAccepted` *(A14.5: the literal `false`; no tick in v1)*; `possible` and `unknown` providers are left out unless ticked on the card (unticked by default). Card line and T33. Open question 8: may the tick exist at all? | §15.10.2, §15.12.4, Part C (`ProviderBilling`, `RouteSnapshot`), §15.16 T33 | `tests/unattended-billing.test.ts` |
| 11 | Resends that skip `beforeRequest` would break the "overshoot at most 4" promise | medium | **Fixed.** One send function in S11 calls `beforeRequest` once before every upstream send: first sends, countdown resends, every §6.4 retry, the markup-leak retry, summaries | A13.6, A13.11 S11, §15.10.2, Part C (`RequestGate` doc) | `tests/agent-loop-gate.test.ts` (each path once; 429 `retry-after: 1` forever stops at `maxAttempts + 4`) |
| 12 | `caffeinate -i` drains the battery, and a hung runner keeps the Mac awake | low | **Fixed.** `caffeinate -s -t <deadline + 10 min> -w <pid>`; the runner's hard deadline timer; the card says an unplugged or closed laptop sleeps and the task pauses | §15.10.4, §15.12.4 | `tests/unattended-runner-lifecycle.test.ts` (argv, hard timer); S17 17 |
| 13 | Keyless Kilo: the default preset can take most of the office's hourly quota | low | **Fixed.** `kiloPacePerHour`, default 60, whenever keyless Kilo is in the route; shown and editable on the card | §15.10.2, Part C (`UnattendedBudget`) | `tests/unattended-host-pacing.test.ts` (Kilo plus Groq) |
| 14 | `freevibe jobs log` and status print model text outside SafeText | low | **Fixed.** Every `jobs` output field goes through `stripTerminal` then `safeLabel` | §15.11, Part C (`ProgressEvent` doc) | `tests/jobs-cli.test.ts` (T4 fuzz corpus on every field) |
| 15 | The "La IA dice" summary can talk the user into running host commands | low | **Fixed.** A command-like line gets `model.says.command` («freevibe no ha ejecutado esto fuera de la copia…»); new threat T35 | §15.9.4, §15.12.4, §15.16 T35 | `tests/sandbox-copy-honesty.test.ts` |
| 16 | The image trust root in S17 was circular (the local shared engine became the pin) | low | **Fixed.** The pin's index, arm64 manifest and config digests are read from Docker Hub's registry API (metadata only); the moved image must match the config digest (or the index/manifest digest under the containerd store); P4 also checks the rootfs tree hash | §15.6 image, F.3 step 4 | `tests/sandbox-probe.test.ts` (P4 failing alone); S17 4 |

### Honesty problems

| # | Problem | Resolution | Where |
|---|---|---|---|
| H1 | Part E.1 and the README rows said the AI works "inside its own virtual machine" and "with no internet" | Reworded: its **commands** run in a VM with no internet, the AI itself is online. Lint forbids «su propia máquina virtual» / "its own virtual machine" and requires every «sin internet» / "no internet" / "offline" string to name commands | Part E, §15.1 naming rules, §15.12.7 |
| H2 | `end.sandbox-lost` and C10 claimed «no se ejecutó nada fuera de ella» | Now «freevibe no ejecutó ningún comando fuera de la copia»; the old phrases are forbidden | §15.12.4, §15.12.6, §15.12.7 |
| H3 | C9 and C10 promised «te pregunto antes de cada cambio» in every mode | New `{mode.line}` per mode (Preguntar, Editar sin preguntar, Solo plan, matching §5.1 and the §5.3 auto-run list); lint forbids the hard-coded line | §15.12.6, §15.12.7 |
| H4 | `protects.vm-dedicated` listed «tus carpetas y tu red», and the tier label said «no ve tus carpetas» | Label «que solo ve las copias de freevibe»; protects says «tus carpetas (la máquina virtual solo ve las copias de freevibe)» and «los comandos no tienen internet ni acceso a tu red»; new `notprot.vm-dedicated` says an escape would have the VM's network (internet, host services like Ollama) and the copies in use. Parking makes "copies in use" true | §15.12.1, §15.12.2, §15.12.3, §15.5 |
| H5 | §15.5 claimed `COPYFILE_FICLONE` is a clone using no space | Claim removed; measured false here (524,344 KB for 512 MiB; `FICLONE_FORCE` → `ENOSYS`); copy-in uses `cp -c` (about 0 KB measured); the card states the real cost when the project is on another disk | §15.5, §15.12.2 `disk.other-volume`, header evidence |
| H6 | The delegate card omitted money and battery | Adds «cargos en IA de pago si marcas la casilla» and the billing tick; battery is handled by `caffeinate -s` and stated in the sleep line | §15.12.4, §15.10.2, §15.10.4 |
| H7 | «se para hasta que se despierte» implied it continues after wake | Now: the task pauses; on wake freevibe checks the isolation again, and if that fails it stops and the user resumes it; unplugged or lid closed, the Mac sleeps | §15.12.4, §15.10.4 |
| H8 | `apply.done` «/deshacer los revierte» | Now «devuelve su contenido anterior, pero no deshace lo que esos archivos hayan ejecutado»; the old phrase is forbidden | §15.12.4, §15.9.5 |
| H9 | The conflicts row didn't say choosing it overwrites the user's later edits | Row and open-confirm text say the AI's version replaces the whole file, the user's later changes included; no three-way merge in v1 | §15.9.4 |
| H10 | «No se copian: .env y claves ({n})» read as "secrets are not copied" | «.env y claves que freevibe reconoce ({n})»; `notprot.common` keeps the unrecognised-data line | §15.12.2 |
| H11 | The badge «sin internet» next to the AI privacy badge | «comandos sin internet», with a short form under 60 columns | §15.12.1 |

### Feasibility problems

| # | Problem | Resolution | Where |
|---|---|---|---|
| X1 | Node `COPYFILE_FICLONE` is a full copy; `cp -c -R` straight into the work root would expose `.env` | Include list first, then one `cp -c` per folder naming only included files into `.staging/`, verification (regular, `nlink` 1, hashes, unchanged source), atomic rename, `cp -c -R` to `base/`; free space for 2×; timed in S17 15 | §15.5 copy-in |
| X2 | The engine ID survives VM restarts | `VmIdentity` (attack 7) | §15.6, §15.7 |
| X3 | `quiescent()` undefined when the engine is unreachable | Three confirmations: the engine lists nothing; the host agent pid is gone (S17 14 confirms the VM runs inside it); the host rebooted after the last container start | §15.5, Part C |
| X4 | The `ignored` block used only the root `.gitignore` | `manifest.ignoreFiles` (replaces `baselineIgnoreSha256`), per-folder baseline matcher united with the real one | §15.9.2, Part C |
| X5 | Docker 29's containerd image store and arm64-only IDs | `IMAGE_PIN` holds registry digests and IDs for both stores; S17 4 records the store; Intel Macs refused with `unsupported-arch` (Risk 17) | §15.6, §15.2, Part C |
| X6 | P2's "exactly one host share" may fail on Rosetta and cidata mounts | Host shares counted by fstype; Lima-internal mounts allowlisted by fstype and path (cidata); Rosetta never enabled and read back as `false`; S17 3 records every mount | §15.7 P2, §15.6 |
| X7 | Several sessions can each run a 2 GiB container in a 3 GiB VM | One command container at a time in freevibe's VM (`vm-command.lock`, `queued` event and wait message); unattended runs hold the VM exclusively | §15.6, Part C (`SandboxEvent`) |
| X8 | VM-level egress and the `192.168.5.2` claim had no S17 row | P13 and S17 13 (with and without the rules, to learn whether `192.168.5.2` reaches the host's loopback; it does [ran here]). (S17 round 2) P14 for guest→host forwarding, and S17 13's narrow-lift test | §15.7, F.3 |
| X9 | Evidence list | The lead re-ran the bare-repo plant (and two variants) and the `FICLONE` measurement; the other red-team results are labelled as red-team evidence; nothing that needs Colima running was run | header |
