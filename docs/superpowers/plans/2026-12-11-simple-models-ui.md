# One model for everything, a simple /modelo and a calmer terminal — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With a new "Equipo de modelos" setting off by default, the model the user picks does all the work (no silent switch, a card when it fails). /modelo shows plain rows and every local model (unusable ones say why). Help, /modo, /ajustes, the footer and the warnings show only the basics.

**Architecture:** One pure module (`src/agent/orchestrator/model-team.ts`) decides team on/off, the start model and the single-model roles. The TUI controller, headless `-p` and the web session all call it, so the three hosts cannot drift. Single mode removes the session route, escalation, loop advisors and helper tools at session setup. A new `model-failed` loop question travels the existing prompt broker as a shared CardSpec. Local discovery splits Ollama (native `/api/tags` + `/api/show`) from OpenAI-compatible local servers (`/v1/models`). Interface slimming is data (a `basic` flag, `CYCLE_MODES`, `BASIC_SETTINGS`), not removal.

**Tech Stack:** TypeScript strict (NodeNext), zod, vitest (`tests/*.test.ts`), Playwright (`tests/e2e`), node-pty/Python PTY driver, `@xterm/headless` for screen counts.

**Spec:** `docs/superpowers/specs/2026-12-11-simple-models-ui-design.md` (approved by the owner: "Sí, apruebo").

## Global Constraints

- "TypeScript strict, zod at boundaries, tests first (red then green), es/en copy for everything user-facing, decisions logged in `docs/decisions.md`."
- "Gate: `pnpm build` (dist committed, `dist/cli.js` 100755), `pnpm check`, `pnpm e2e`, `node tests/e2e/pty-entry.mjs`, plus a real PTY walkthrough in Spanish at 100x30 and 120x40 with screenshots, and the same counts as the recon (commands shown, rows on /modelo page 1, terms) to show the improvement."
- "Scratch `FREEVIBE_HOME`/`FREEVIBE_ARENA_DIR`/`TMPDIR`; never the real `~/.freevibe`, never port 4141; PTY drivers set `HISTFILE=/dev/null`. $0: Kilo's free models only."
- Every command in this plan runs with the scratch env: `S=<your scratchpad>/fv-simple; mkdir -p $S/home $S/arena $S/tmp; export FREEVIBE_HOME=$S/home FREEVIBE_ARENA_DIR=$S/arena TMPDIR=$S/tmp/ HISTFILE=/dev/null README_KIT_SCRATCH=$S/readme`. Without `README_KIT_SCRATCH` the README kit (Task 11) writes into another session's scratchpad (`src/config.mjs:32`).
- Each task's suite step is `pnpm check` (typecheck + eslint + vitest), never `pnpm test` alone: vitest does not typecheck.
- "Running inference on the owner's Ollama in tests (it saturates the Mac)" is a non-goal: "Tests use fake local servers." Use `fetchImpl` seams or `node:http` fakes on port 0.
- No run in this plan reaches the real Ollama on 127.0.0.1:11434, not even `/api/tags`:
  - vitest and Playwright use fakes, or catalogs whose local provider is a mock on port 0 (`testCatalog`).
  - Every real-CLI run either lists `ollama` in its scratch config's `disabledProviders` or redirects 11434 to a fake. That covers `tests/e2e/pty-entry.mjs` (Task 3 adds this), the README kit (it already disables it) and the walkthrough (its preload redirects).
- An installed local model is never picked automatically: not as the start model, a role, a fallback link or an arena lane. Only `config.localModel` takes part in automatic picks, as today. An automatic local pick would run Ollama on the owner's Mac.
- "Removing any working feature" is a non-goal: "Hidden ≠ removed: every command, role and route stays reachable."
- Unchanged: "the arena, the judge, the gateway aliases, providers or prices"; "the arena is unchanged … and so are the gateway aliases external tools call (`freevibe/agent`, `freevibe/coder`…)". No web redesign.
- "The branch already holds the unreleased "Aceptar todo" mode (feat/v0.4 up to b077a847); /modo changes keep it working with its danger card."
- Setting name: "Equipo de modelos" / "Model team", in /ajustes → Avanzado and in /modelo → Avanzado, off by default.
- Fixed copy (Spanish first, English pair in the same `ui({ en, es })`): "Usando X · cámbialo con /modelo"; "Se queda como modelo de este proyecto; vuelve con /modelo"; "no sabe usar herramientas"; "no cabe en la memoria: 39,5 GB y tu Mac tiene 24 GB"; page-1 words "actual", "Gratis y listos", "En tu ordenador", "Más modelos…", "Conectar otro proveedor…", "necesita clave", "gratis", "de pago", "local"; modes "Preguntar", "Editar sin preguntar", "Solo planear", "Más modos…"; settings "Modelo", "Modo", "Idioma", "Colores", "Tope de gasto", "Avanzado…"; footer "`modo · modelo · /ayuda`".
- No CHANGELOG entry and no version bump: the v0.6.0 release is a separate step.
- One Conventional Commit per task; never push.

## Review Focus

1. **Upgrade of a customised setup:** an `app.json` written by 0.5.x with saved `roleModels`, `tierPreference` ≠ "balanced", `autoAdvisor`/`autoSubtasks` false, or a route in `projectModels` starts with the team on. It says so once and never again, and a fresh `app.json` starts single. The notice survives a first write by another process (trust card, web, `-p`) because it is a saved flag, not an in-memory one. Test: Task 1, `migrateModelTeam` table, the second-start case and the web-wrote-first case.
2. **Provider-side routers as the start model:** `kilo/kilo-auto/free` ranked first by score, or the only free model left when discovery fails, must never become the start model or a page-1 row with the team off. Test: Task 1 `singleStartModel` cases; Task 4 page-1 values.
3. **Ollama not running or slow:** /modelo page 1 still opens within `LOCAL_LIST_TIMEOUT_MS`, and "En tu ordenador" says Ollama is not running instead of hanging or hiding the section. Test: Task 3 timeout case; Task 4 "Ollama off" page.
4. **LM Studio / llama-server on 127.0.0.1:** the provider counts as local for privacy (no Kilo warning, `/local` works). It never receives `/api/show` or `/api/chat`; its turn goes to `/v1/chat/completions`. Test: Task 3 fake-server path log and privacy class.
5. **No card where nobody can answer, and no silent switch:** on a headless or autonomous host the failure ends the run with the named model and exit 1 (no card, no wait). With the team on no `model-failed` card ever opens. A string of failures answered "retry" sends every request to the same model. Test: Task 2 loop cases and the headless case.
6. **Routes and other models never sneak back with the team off:**
   - `previous` after `setModelTeam(false)` on `freevibe/agent`, `--model freevibe/agent`, and a saved route all go through `allowedWithoutTeam`.
   - The `/plan-uso` planner ignores the plan's own candidate.
   - Installed local models stay out of the automatic picks.
   Tests: Task 1 and Task 3.

---

### Task 1: Single-model core

**Files:**
- Create: `src/agent/orchestrator/model-team.ts`
- Modify: `src/app/app-state.ts` (schema, `SOFT_KEYS`, `migrateModelTeam`, `readAppStateReport`)
- Modify: `src/agent/orchestrator/session-roles.ts` (`singleStartModel`, `headlessSetup`)
- Modify: `src/agent/service/session-factory.ts` (`sessionModelFor`)
- Modify: `src/agent/service/plan-control.ts` (`PlanChange` and `planChange` gain `modelTeam: true`; the TUI and the web both apply it)
- Modify: `src/web/project/session.ts` (~281: pass `team: teamOn(state)` to `sessionModelFor`, or the web stops compiling; the rest of the web is Task 10)
- Modify: `src/app/controller.ts`:
  - `resolveRole` ~371, `plannerModel` ~502, `#buildExtraTools`, `#loopAdvisors`, `#toolsPort().loops`
  - `#openSession` ~575-630, `#applyPlanChange` ~762, `run()` ~1201-1240
  - new `setModelTeam`
- Modify: `src/app/views/welcome.ts` (team rows), `src/app/commands/roles.ts` (`oneModelNote`, `rolesCommand`), `src/app/commands/connect.ts` (`teamLine` ~91: with the team off, "Modelo: {m}"), `src/app/commands/index.ts` (`/advisor`, `/subtareas`: the team-off line), `src/app/main.ts` (~190-205)
- Unchanged, verify only: `src/agent/session-setup.ts` (`fallback` is already optional), `src/agent/orchestrator/fallback-chain.ts`, and `escalate()` in `src/agent/loop.ts` (with no `escalationModel` it returns false). `grep -rn "onEscalate" src` has no caller in the app or web today; keep it that way. The only `pin: false` switch is `roles.ts:146`, which with the team off is never reached.
- Test: create `tests/model-team.test.ts` and `tests/controller-single-model.test.ts`, and modify `tests/headless-model.test.ts` and `tests/app-headless-run.test.ts`.
  - `grep -rln "autoSubtasks: \(true\|false\)" tests` finds 39 files with `AppState` literals, including `tests/e2e/admin-rig.ts`, `tests/helpers/admin-plane.ts` and `tests/helpers/app-plane.ts`. Add `modelTeam: true` to each, so they keep testing the team they were written for. `tsc` requires the key in every `AppState` literal anyway.

**Interfaces:**
- Consumes: `appStartCoder`, `headlessRoles`, `RoleInput` (session-roles.ts); `isRouterId` (live-catalog.ts); `isAgentRoute`, `AGENT_PRIVATE_ROUTE` (agent-routes.ts); `RoleAssignments` (roles.ts); `HeadlessTeam` (headless.ts).
- Produces:
  - `AppState.modelTeam: boolean` (zod `.default(false)`).
  - `AppState.modelTeamNotice?: true` (zod `.optional()`). It is a saved flag: "your team stays on" is still owed.
  - `migrateModelTeam(raw: unknown, state: AppState): { readonly state: AppState; readonly kept: boolean }`. When `kept`, the state also has `modelTeamNotice: true`.
  - `teamOn(state: Pick<AppState, "modelTeam">): boolean`.
  - `singleModelRoles(model: string): Required<RoleAssignments>`.
  - `allowedWithoutTeam(ref: string): boolean`: false for every agent route except `AGENT_PRIVATE_ROUTE`, true for any other ref (a provider-side router included: it stays pickable by hand).
  - `catalogFreeRefs(ctx: TargetContext): readonly string[]` (model-team.ts):
    - Covers the catalog models of providers `readyAccess` accepts whose model has the `tools` tag and that `knownFreeModel` (pricing.ts) calls free.
    - In catalog order, routers included; `singleStartModel` drops the routers.
    - The catalog has no per-model price, so `knownFreeModel` is the rule.
  - `singleStartModel(input: RoleInput & { readonly catalogFree: readonly string[] }): { readonly ref: string; readonly live: boolean } | undefined`. `live` is false when it came from `catalogFree`.
  - `headlessSetup(input: SessionModelInput & { readonly team: boolean; readonly catalogFree: readonly string[] }): { readonly model: string | undefined; readonly team: HeadlessTeam; readonly withFallback: boolean }`. Headless never pins.
  - `sessionModelFor(input: { previous?: string; explicit?: string; projectModel?: string; coder?: string; team: boolean }): string`.
  - `AppController.setModelTeam(on: boolean): Promise<void>` (saves, reopens the session, prints one line).

- [ ] **Step 1: Write the failing tests**

```ts
// tests/model-team.test.ts
it("never starts on a provider-side router, even when it ranks first", () => {
  expect(singleStartModel({ ...input, liveModels: [live("kilo/kilo-auto/free", { coding: 90 }), live("kilo/acme/free-a:free", { coding: 20 })], catalogFree: [] })).toEqual({ ref: "kilo/acme/free-a:free", live: true });
});
it("never starts on a paid model", () => { expect(singleStartModel({ ...input, liveModels: [paid("openrouter/acme/p"), live("kilo/acme/f:free")], catalogFree: [] })?.ref).toBe("kilo/acme/f:free"); });
it("never starts on a model without tools, nor on what the catalog scoring returns when it is a router", () => {
  expect(singleStartModel({ ...input, liveModels: [live("kilo/acme/chat:free", { coding: 90, supportsTools: false }), live("kilo/acme/f:free")], catalogFree: [] })?.ref).toBe("kilo/acme/f:free");
  expect(singleStartModel({ ...input, liveModels: [], catalogFree: ["kilo/kilo-auto/free"] })).toBeUndefined();
});
it("falls back to the first fixed free catalog model when discovery found nothing", () => {
  expect(singleStartModel({ ...input, liveModels: [], catalogFree: ["kilo/kilo-auto/free", "kilo/acme/fixed:free"] })).toEqual({ ref: "kilo/acme/fixed:free", live: false });
});
it("catalogFreeRefs lists the keyless catalog's free models", () => { expect(catalogFreeRefs(testCtx).every((ref) => ref.startsWith("kilo/"))).toBe(true); });
it.each([
  [{ roleModels: { coder: "x/y" } }], [{ tierPreference: "best-quality" }], [{ tierPreference: "free-first" }], [{ autoAdvisor: false }], [{ autoSubtasks: false }],
  [{ projectModels: { "/p": "freevibe/agent-fast" } }],
])("keeps the team on for a customised 0.5 setup and owes one notice: %o", (raw) => {
  const { state, kept } = migrateModelTeam(raw, parsed(raw));
  expect([state.modelTeam, state.modelTeamNotice, kept]).toEqual([true, true, true]);
});
it("starts a fresh app.json single, with no notice", () => { expect(migrateModelTeam({}, parsed({}))).toMatchObject({ state: { modelTeam: false }, kept: false }); });
it("never migrates again once modelTeam is saved", () => { expect(migrateModelTeam({ modelTeam: false, roleModels: { coder: "x/y" } }, parsed({ modelTeam: false, roleModels: { coder: "x/y" } })).kept).toBe(false); });
it("any save writes modelTeam, so a later autoAdvisor: false (web) cannot turn the team on", async () => {
  await writeRaw({}); await updateAppState((s) => ({ ...s, autoAdvisor: false }));
  expect(JSON.parse(await readRaw()).modelTeam).toBe(false);
  expect((await readAppState()).modelTeamNotice).toBeUndefined();
});
it("when another process writes first (trust card, web, -p), the notice is still owed", async () => {
  await writeRaw({ roleModels: { coder: "x/y" } }); await trustProject("/p");
  expect(JSON.parse(await readRaw())).toMatchObject({ modelTeam: true, modelTeamNotice: true });
});
it("refuses routes without the team, except Privado", () => {
  expect(["freevibe/agent", "freevibe/agent-local", "freevibe/agent-private"].map(allowedWithoutTeam)).toEqual([false, false, true]);
});

// tests/controller-single-model.test.ts (mock upstreams alpha + beta, as controller-welcome-roles.test.ts)
it("with the team off a failing model never reaches another provider", async () => { /* alpha always 502 */ expect(beta.requests).toBe(0); });
it("with the team off the model is offered neither ask_advisor nor run_subtask", async () => {
  expect(toolNames(alpha.bodies[0])).not.toEqual(expect.arrayContaining(["ask_advisor"]));
  expect(toolNames(alpha.bodies[0])).not.toContain("run_subtask");
});
it("every role and the welcome box name the one model", async () => {
  expect(["architect", "advisor", "worker"].map((r) => app.resolveRole(r))).toEqual(["alpha/alpha-coder", "alpha/alpha-coder", "alpha/alpha-coder"]);
  expect(text).not.toMatch(/Equipo:/u);
});
it("the first launch in a folder saves the start model and says so", async () => {
  expect(text).toMatch(/Usando .+ · cámbialo con \/modelo/u);
  expect((await readAppState()).projectModels[project.root]).toBe(startRef);
});
it("a start model from the catalog fallback (discovery failed) is used but not saved, so the next launch ranks again", async () => {
  expect((await readAppState()).projectModels[project.root]).toBeUndefined();
});
it("with the team off a repeating tool loop never changes the model", async () => { expect(new Set(alpha.bodies.map((b) => b.model))).toEqual(new Set(["alpha/alpha-coder"])); });
it("with the team on a failing model still falls back (unchanged)", async () => { /* modelTeam: true */ expect(beta.requests).toBeGreaterThan(0); });
it("applying a /plan-uso plan turns the team on and reopens the session with it", async () => { expect((await readAppState()).modelTeam).toBe(true); expect(app.resolveRole("architect")).toBe("beta/beta-architect"); });
it("with the team off the /plan-uso planner is the session model, whatever the plan's candidate", () => { expect(app.plannerModel("beta/beta-advisor")).toBe("alpha/alpha-coder"); });
it("turning the team off on a route reopens on a concrete model, not the route", async () => {
  /* modelTeam: true, session on freevibe/agent */ await app.setModelTeam(false);
  expect(app.session.model()).not.toMatch(/^freevibe\/agent/u);
});
it("--model freevibe/agent with the team off says it needs Equipo de modelos and starts on the start model", async () => { expect(text).toMatch(/Equipo de modelos/u); expect(app.session.model()).toBe(startRef); });
it("the team-kept notice shows once and clears its flag", async () => { expect(first).toMatch(/sigue activado/u); expect(second).not.toMatch(/sigue activado/u); expect((await readAppState()).modelTeamNotice).toBeUndefined(); });
it("/advisor on with the team off saves it and says it applies with Equipo de modelos", async () => { expect(committed).toMatch(/Equipo de modelos/u); });
it("/roles with the team off names the one model and offers to turn the team on", async () => { expect(text).toMatch(/Un solo modelo para todo/u); expect(optionValues).toContain("team-on"); });

// tests/headless-model.test.ts
it("headlessSetup with the team off gives every role the session model, no fallback and no helpers", () => {
  expect(headlessSetup({ ...input, team: false, catalogFree: [] })).toMatchObject({ withFallback: false, team: { autoAdvisor: false, autoSubtasks: false, roles: singleModelRoles(model) } });
});
// tests/app-headless-run.test.ts
it("-p --model freevibe/agent with the team off exits 2 and names Equipo de modelos; with the team on it runs as today", async () => {
  expect(refused.code).toBe(2); expect(refused.stderr).toMatch(/Equipo de modelos/u); expect(teamOn.code).toBe(0);
});

// tests/headless-model.test.ts
it("headlessSetup with the team off ignores a saved coder role and a saved route, and starts on singleStartModel", () => {
  expect(headlessSetup({ ...input, team: false, catalogFree: [], state: { ...input.state, roleModels: { coder: "beta/b" } }, projectModel: "freevibe/agent" }).model).toBe("kilo/acme/f:free");
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm vitest run tests/model-team.test.ts tests/controller-single-model.test.ts tests/headless-model.test.ts tests/app-headless-run.test.ts`
Expected: FAIL (`singleStartModel`, `migrateModelTeam`, `headlessSetup` not exported; beta receives requests).

- [ ] **Step 3: Implement**
  - `app-state.ts`:
    - Add `modelTeam: z.boolean().default(false)` and `modelTeamNotice: z.literal(true).optional()`, and add both keys to `SOFT_KEYS`. A garbled value falls back, and the migration then decides.
    - `readAppState`, `readAppStateReport` and `updateAppState` all apply `migrateModelTeam` on read, so every save writes the key.
    - In `migrateModelTeam`, a raw object without the `modelTeam` key is customised when any of these holds: non-empty `roleModels`, `tierPreference` other than `"balanced"`, `autoAdvisor === false`, `autoSubtasks === false`, or any `projectModels` value where `isAgentRoute` is true.
    - When customised: `modelTeam = true, modelTeamNotice = true, kept = true`.
  - Team-kept notice:
    - The welcome shows it once when `state.modelTeamNotice`: "Tu equipo de modelos sigue activado; desactívalo en /ajustes → Avanzado" / "Your model team stays on; turn it off in /settings → Advanced".
    - Then the controller clears the flag with `updateAppState`.
    - It is a saved flag, not a `readAppStateReport` field, because `main.ts:123`, the trust card, the web and `-p` may write `app.json` before `run()`.
  - `singleStartModel`:
    - Run the `headlessRoles` → `appStartCoder` ranking over `liveModels` filtered to `isFree && supportsTools && eligible && !isRouterId(modelId)`.
    - A result that is not one of those filtered refs counts as no result. `headlessRoles` falls back to the catalog's own scoring, whose keyless coder is `kilo/kilo-auto/free`.
    - Without a result, take the first `catalogFree` ref whose model part is not `isRouterId`.
    - Return undefined only when both are empty. The caller then keeps `DEFAULT_MODEL`, and the decision is logged (see the owner question in the review notes).
  - `sessionModelFor`: team on is unchanged. Team off picks the first allowed of `previous`, `explicit`, `projectModel`, then `coder ?? DEFAULT_MODEL`. Allowed means `allowedWithoutTeam`.
    - `previous` is filtered too: after `setModelTeam(false)` on `freevibe/agent`, the reopened session must not stay on the route.
    - A refused `explicit` (`--model freevibe/agent`) prints "Automático y las otras rutas solo existen con Equipo de modelos (/ajustes → Avanzado)" once.
  - Controller team off:
    - Omit `setup.fallback`, so there is no route and no `escalationModel`.
    - `advisorModels` → `[]` and `advisorModel` → undefined.
    - `#buildExtraTools` passes `autoAdvisor: false, autoSubtasks: false`; the saved values stay untouched.
    - `#toolsPort().loops` reports the advisor as off.
    - `resolveRole(role)` → the session's model. This also covers the `/advisor <pregunta>` question.
      - It never dereferences an unset `this.session`. `#openSession` with the team off neither calls `resolveRole` nor `startCoder` before the new session exists: it uses the model it is opening, the stats baseline included.
    - `plannerModel(candidate)` → the session's model. `helperModels().planner` prefers the plan's own candidate over the advisor role, so overriding `resolveRole` alone is not enough.
    - With no project model, start on `singleStartModel({ ..., catalogFree: catalogFreeRefs(runtime) })`.
      - When `live` is true, pin it in `projectModels`; a catalog fallback runs unpinned.
      - Either way, add the welcome line `Usando {m} · cámbialo con /modelo` / `Using {m} · change it with /model`.
    - Typed `/advisor on|off|<model>`, `/subtareas on|off` and `/roles <role> <model>` save as today. Each adds "Se aplica cuando actives Equipo de modelos (/ajustes → Avanzado)" / "It applies when the model team is on (/settings → Advanced)".
  - `#applyPlanChange`:
    - `modelTeam: true` arrives through `planChange`.
    - When the team was off, reopen the session after choosing the coder, so the fallback and helpers come back. `chooseModel` alone does not reopen.
    - Print "Equipo de modelos activado: el plan usa un modelo por rol" / "Model team on: the plan uses one model per role".
  - `welcome.ts`: no team rows when the team is off.
  - `roles.ts`:
    - With the team off, show one row "Un solo modelo para todo: {m}" and the options `team-on` ("Activar Equipo de modelos") and `keep` ("Dejarlo así").
    - `oneModelNote` (team on, one model ready) becomes "Solo hay un modelo listo; con más proveedores (/conectar) cada rol puede usar otro." It stops calling a single model a defect.
  - `main.ts`: use `headlessSetup` and pass `fallback` only when `withFallback`.
    - The refusal comes first. With the team off, `main.ts` checks `--model` before calling `headlessSetup`, next to today's unknown-model check: a route other than Privado fails there like an unknown model (exit 2), and the message names Equipo de modelos and /ajustes → Avanzado. So `headlessSetup` never sees a refused flag.
    - `headlessSetup` with the team off then takes the flag when given. Otherwise it takes the project model when `allowedWithoutTeam`, else `singleStartModel(...)?.ref`. A saved `roleModels.coder` is a team setting, kept for when the team is on.

- [ ] **Step 4: Run to verify they pass, then the whole suite**

Run: `pnpm vitest run tests/model-team.test.ts tests/controller-single-model.test.ts tests/headless-model.test.ts tests/app-headless-run.test.ts && pnpm check`
Expected: PASS. Every other failure is either a team test that reads `app.json` from disk (give it `modelTeam: true`) or a test asserting the old default (rewrite it to the new default). Likely: `controller-helpers-gate`, `es-advisor-asesor`, `premium-cost-advisor-command`, `subtask-child-paid-model`, `orch-headless-helpers`, `start-coder-polish-s7`, `first-answer-default`. List each one in the commit body.

- [ ] **Step 5: Log in `docs/decisions.md`** (one line each):
  - ask_advisor and run_subtask are not offered with the team off, and there is no loop advisor consult.
  - A live-ranked start model is saved per project; a catalog fallback is not.
  - Existing test fixtures get `modelTeam: true`.
  - With the team off, `-p --model <route>` other than Privado exits 2.
  - The team-kept notice is a saved flag.

- [ ] **Step 6: Commit** `feat(models): one model for everything unless the model team is on`

### Task 2: Failure card and headless exit

**Files:**
- Modify: `src/agent/types.ts` (`LoopQuestion`, `AgentSessionOptions` in loop.ts)
- Modify: `src/agent/loop.ts` (`retryOnce` 834, `onRateLimited` 853, `onError` 879, `onEmpty` 914, `judge` 926 markup-leak, `answerStep` 947 `used`)
- Modify: `src/agent/service/prompt-broker.ts` (`PromptKind` :41, `decodeQuestionAnswer` :347)
- Modify: `src/agent/service/cards.ts` (`questionCard`, `QuotaCardFacts`, `quotaOptions`), `src/agent/service/copy.ts` (`MODEL_FAILED_COPY`), `src/agent/service/service-event.ts`, `src/agent/service/agent-service.ts` (`askQuestion` :452)
- Modify: `src/app/views/turn.ts` (`questionPrompt` :514), `src/app/views/quota-card.ts`, `src/app/controller.ts` (`#quotaFacts` 974, `#onServiceEvent` 985, turn end 1133, session options)
- Modify: `src/agent/headless.ts`, `src/app/main.ts` (~235), `src/cli.ts` (`appUsageLines`)
- Test: create `tests/loop-model-failed.test.ts`, `tests/service-model-failed.test.ts`, `tests/controller-model-failed.test.ts` and `tests/fixtures/headless-json-model-failed.jsonl`.
  - Modify `tests/app-headless-run.test.ts`.
  - Modify `tests/web-parity.test.ts`: its `PROMPT_KINDS: Record<PromptKind, true>` makes `tsc` fail on the new kind. Add `"question/model-failed"` there and change `toHaveLength(29)` to 30.

**Interfaces:**
- Consumes: Task 1's `teamOn`. Also these existing pieces:
  - `runSlash(app, "/modelo", "")`.
  - The service's model port, `ModelPort.apply(ref, pin)` (`model-control.ts:32`). `AgentServiceDeps.models` is optional, and without it the service uses a no-op port, so a service with no model port does not offer `use-local`.
  - `gateway.localInfo()` and `config.localModel`.
  - Task 3 improves the local choice, but this task must work without it.
- Produces:
  - `LoopQuestion` gains `{ kind: "model-failed"; model: string; error: LoopError; localModel?: string }`. The quota question gains `single?: true; localModel?: string`.
  - `QuotaCardFacts.single?: boolean` (adds the `pick-model` option); `PromptKind` gains `"question/model-failed"`.
  - `AgentSessionOptions.singleModel?: boolean` and `AgentSessionOptions.localModel?: () => string | undefined` (a concrete local ref that can use tools).
  - `isModelFailure(error: LoopError): boolean` (exported from loop.ts).
  - `DecodedQuestion.openModels?: true`; `ServiceEvent` `{ type: "action"; kind: "open-models" }`.
  - No new `AgentServiceDeps` field. `use-local` goes through the service's existing model port, `deps.models.apply(ref, true)`, which the TUI (`#applyModel`) and the web session already provide. The service then publishes an `info` event with the kept line, so every client gets it. A new required dep would break the web session and about seven `createAgentService(...)` test fixtures.
  - `headlessModelFailedMessage(model: string): Localized` (copy.ts).
  - `AppController.localChoice(): string | undefined` (Task 3 replaces its body).

- [ ] **Step 1: Write the failing tests**

```ts
// tests/loop-model-failed.test.ts (fake transport + host, as agent-loop-scenarios.test.ts)
it("with one model, all_failed asks model-failed instead of ending", async () => { expect(asked[0]).toMatchObject({ kind: "model-failed", model: "alpha/a" }); });
it("answering retry resends to the same model every time", async () => { expect(new Set(transport.models())).toEqual(new Set(["alpha/a"])); });
it("never asks on an autonomous host: the turn ends in error", async () => { expect(asked).toEqual([]); expect(summary.stoppedBy).toBe("error"); });
it("never asks with the team on (a route is set)", async () => { expect(asked.map((q) => q.kind)).not.toContain("model-failed"); });
it("a long 429 on an autonomous single-model host ends in error, not quota", async () => { expect(summary.stoppedBy).toBe("error"); });
it.each(["all_failed", "no_providers", "stall", "stream_broken", "empty", "malformed"])("%s counts as a model failure", (kind) => { expect(isModelFailure(errorOf(kind))).toBe(true); });
it("an http 401 is not a model failure; an http 503 is", () => { expect([isModelFailure(http(401)), isModelFailure(http(503))]).toEqual([false, true]); });
it("network (freevibe's own gateway, or the local no-tools refusal) is not a model failure: the turn ends with its message", () => { expect(isModelFailure(errorOf("network"))).toBe(false); });
it("with one model, the markup-leak card offers another model instead of a retry that would reach the same one", async () => { expect(values(askedCard)).toEqual(["pick-model", "stop"]); });

// tests/service-model-failed.test.ts
it("offers retry, another model, a local model (only when usable) and stop", () => {
  expect(values(questionCard({ kind: "model-failed", model: "alpha/a", error, localModel: "ollama/fake-coder:7b" }))).toEqual(["retry", "pick-model", "use-local", "stop"]);
  expect(values(questionCard({ kind: "model-failed", model: "alpha/a", error }))).toEqual(["retry", "pick-model", "stop"]);
});
it("pick-model stops the turn and opens /modelo", () => { expect(decodeQuestionAnswer({ value: "pick-model" }, {})).toEqual({ answer: { kind: "stop" }, openModels: true }); });
it("the card's retry decodes to continue, not to stop", () => { expect(decodeQuestionAnswer({ value: "retry" }, {})).toEqual({ answer: { kind: "continue" } }); });
it("the single-model quota card offers another model", () => { expect(values(quotaCard({ ...facts, single: true }, tz))).toContain("pick-model"); });
it("use-local pins the concrete local model through the existing model port and says it stays", async () => {
  expect(applied).toEqual([["ollama/fake-coder:7b", true]]); // deps.models.apply(ref, pin)
  expect(infoText).toContain("Se queda como modelo de este proyecto; vuelve con /modelo");
});

// tests/controller-model-failed.test.ts (mock upstream 502)
it("after pick-model the TUI opens /modelo when the turn ends and the pick becomes the project model", async () => {
  expect(prompts.map(title)).toContain("Modelo");
  expect((await readAppState()).projectModels[root]).toBe("beta/beta-coder");
});

// tests/app-headless-run.test.ts
it("a failed single-model run names the model and how to change it, and exits 1", async () => {
  expect(result.code).toBe(1);
  expect(stderr).toMatch(/alpha\/alpha-coder/u); expect(stderr).toMatch(/--model/u); expect(stderr).toMatch(/\/modelo/u);
});
it("--json: a failed single-model run matches tests/fixtures/headless-json-model-failed.jsonl", async () => { expect(events).toEqual(fixtureLines("headless-json-model-failed.jsonl")); });
it("--help says a failing model ends the run with exit 1 unless the model team is on", () => { expect(helpText).toMatch(/Equipo de modelos|model team/u); }); // `--model` is already in appUsageLines: it proves nothing
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm vitest run tests/loop-model-failed.test.ts tests/service-model-failed.test.ts tests/controller-model-failed.test.ts tests/app-headless-run.test.ts`
Expected: FAIL (`isModelFailure` missing, no `model-failed` kind).

- [ ] **Step 3: Implement**
  - `isModelFailure` returns true for `all_failed`, `no_providers`, `stall`, `stream_broken`, `empty`, `malformed`, and `http` with `status >= 500` that is not a context overflow.
    - It returns false for `network`. That kind is freevibe's own gateway (closed, unreachable) and the local "cannot use tools" refusal (Task 3). A card saying the model "is not answering" would be wrong there, and a retry would fail the same way.
  - Where the loop would `end("error", error)`, it first checks `singleModel && !isAutonomous(core) && isModelFailure(error)`. When that holds it asks `model-failed` instead.
  - With `singleModel`, the markup-leak card's `retry-other-model` becomes `pick-model`. With no route, `skipPast` does nothing, so "retry with another model" would quietly resend to the same model.
  - Answers to `model-failed`:
    - `retry` / `continue` → `RETRY`, and the `used` retry set is cleared. It is `answerStep`'s local set, so `Retry` needs a way to say "reset".
    - `stop` → `end("error", error)`.
    - Never change `core.state.model` in the loop.
  - `onRateLimited` with `singleModel`:
    - On an autonomous host, past the countdown → `end("error", error)`.
    - Otherwise ask quota with `single: true` and `localModel`.
    - A `use-local` that reaches the loop in single mode is never turned into `LOCAL_MODEL`. The service already applied the concrete ref and answers `continue`.
  - `decodeQuestionAnswer`: `retry` → `{ kind: "continue" }`; `pick-model` → `{ answer: { kind: "stop" }, openModels: true }`.
  - `askQuestion` handling:
    - `model-failed` opens `question/model-failed` with `questionCard`.
    - `pick-model` emits `action open-models`.
    - `use-local` with `question.localModel` awaits `deps.models.apply(ref, true)`, then publishes `{ type: "info", tone: "ok", text }`. The text is "Se queda como modelo de este proyecto; vuelve con /modelo" / "It stays as this project's model; switch back with /model". It returns `{ kind: "continue" }`.
    - The single-model quota card's label uses `question.localModel` (a ref), not `config.localModel` (a bare Ollama name): `#quotaFacts` reads it from the question.
  - Card copy (`MODEL_FAILED_COPY`):
    - Title "{m} no responde" / "{m} is not answering".
    - One body line per error kind in plain words: "está ocupado" (busy), "falló" (failed), "tardó demasiado" (took too long), "contestó vacío" (answered with nothing).
    - Options "Reintentar con {m}", "Elegir otro modelo…", "Usar {local} (en tu ordenador)", "Parar aquí".
  - TUI: `#onServiceEvent` sets `#needsModels` on `open-models`. At turn end it runs `runSlash(this, "/modelo", "")`, as `#needsKeys` runs /claves at :1133. A pick there pins as /modelo always does, and the controller prints the kept line.
  - `localChoice()` in this task: the configured local model's ref, when its probe says it can use tools.
  - Headless:
    - On `stoppedBy === "error"` with a model-failure error in single mode, print `headlessModelFailedMessage(model)`: "{m} no responde. Prueba otro con --model <proveedor/modelo> o elige uno con /modelo en la app." / "{m} is not answering. Try another with --model <provider/model> or pick one with /model in the app." Exit code 1.
    - With the team on, exit codes are unchanged (quota still 4).
    - Add one line to `appUsageLines` (es/en) saying this.
    - Write the JSON event for the fixture.

- [ ] **Step 4: Run to verify they pass, then** `pnpm check` — Expected: PASS.

- [ ] **Step 5: Log** these decisions:
  - Which error kinds count as a model failure (`network` does not).
  - A headless 429 exits 1 only with the team off.
  - The single-model markup-leak card offers another model.

- [ ] **Step 6: Commit** `feat(models): ask before changing a failing model; headless names it and exits 1`

### Task 3: Every local model, Ollama and OpenAI-compatible

**Files:**
- Modify: `src/providers/readiness.ts:12`, `src/providers/live-catalog.ts` (~213 name, ~264-270 the `config.localModel` row), `src/agent/service/local-models.ts`
- Unchanged, verify only: `src/lib/runtime.ts:28`. A custom local server keeps kind `"local"` for privacy; `localApi` decides the transport.
- Create: `src/providers/local-api.ts`
- Modify: `src/agent/gateway/embedded.ts` (~130 start, ~196-204 directLocal), `src/agent/gateway/interceptor.ts:107`, `src/providers/discovery.ts:55`, `src/agent/model-privacy.ts` (only if the class test fails)
- Modify: `src/app/controller.ts` (`localModels`, `localChoice`, the session-open refresh, `ControllerOptions.refreshLocalModels?: boolean`), `src/app/main.ts` (sets `refreshLocalModels: true` for the interactive app)
- Modify: `tests/e2e/pty-entry.mjs`. Its scratch config gets `disabledProviders: ["ollama"]`, as the README kit's does. Without it the real CLI's session-open refresh would reach the owner's Ollama.
- Create: `tests/helpers/no-real-ollama.ts` and add it to `vitest.config.ts` `setupFiles`.
  - It wraps `globalThis.fetch` and rejects any request to port 11434 on 127.0.0.1, localhost or [::1] as a refused connection.
  - It stays off when `FREEVIBE_LIVE_E2E=1`: the owner's opt-in live smoke, `tests/e2e/live-agent.test.ts`, uses the real Ollama. Tests that pass their own `fetchImpl` or `vi.stubGlobal("fetch")` are unaffected. The Ollama listing's default `fetchImpl` is the global `fetch`, read at call time (`src/providers/ollama.ts:93`).
  - Why it is needed: `tests/helpers/catalog-files.ts` puts `ollama` on the real 11434. After Task 4, any real `AppController` test that opens /modelo or /local would list it: `app-roles-command`, `app-plan-usage-command`, `es-no-english-roles`, `paid-providers` and others drive those commands on that catalog. With the guard, a test that forgets to override `app.localModels` sees "Ollama no está en marcha" instead of the owner's models.
- Test: create `tests/local-discovery.test.ts`

**Interfaces:**
- Consumes: `listOllamaModels(OllamaOptions)`, `isOllamaBaseUrl`, `bytesToGb` (ollama.ts, 1024³ bytes per GB); `listLocalModels(deps: LocalModelsDeps)` and the existing `LOCAL_LIST_TIMEOUT_MS = 1_500` (local-models.ts).
- Produces:
  - `localApi(provider: Provider, ctx: Pick<TargetContext, "config">): "ollama" | "openai"` (local-api.ts).
    - It returns `"openai"` for a provider listed in `config.customProviders` whose base URL is not Ollama's (`!isOllamaBaseUrl`).
    - It returns `"ollama"` for every other local provider: the bundled `ollama`, and the test catalogs' `local` mock on a random port. `tests/agent-interceptor-gateway.test.ts` and `tests/web-api-local-privacy.test.ts` expect that mock to get `/api/show` and `/api/chat`.
    - A port-only rule would send those tests to `/v1/chat/completions`.
  - `listOpenAiLocalModels(baseUrl: string, options: { fetchImpl?: FetchLike; timeoutMs?: number }): Promise<readonly string[]>`.
  - `LocalModelsDeps.timeoutMs?: number` (default `LOCAL_LIST_TIMEOUT_MS`) and `LocalModelsDeps.baseUrl?: string` (the Ollama-API provider's own URL; default `OLLAMA_ORIGIN`).
  - `LocalUnusable = { kind: "no-tools" } | { kind: "too-big"; sizeBytes: number; memoryBytes: number }`.
  - `LocalModelRow.unusable?: LocalUnusable`, plus `LocalModelRow.provider: string` and `LocalModelRow.ref: string`.
  - `LocalModelsState.models` also holds the custom servers' rows. `running` stays Ollama's.
  - `localUnusableText(reason: LocalUnusable): SafeText`.
  - `AppController.localModels(): Promise<LocalModelsState>`:
    - It is a field that tests override, like `discoverModels`.
    - It lists Ollama and the custom servers and caches the result.
    - The cache refreshes whenever /modelo or /local opens.
    - It also refreshes in the background at session open (not awaited), but only when `ControllerOptions.refreshLocalModels` is true. Only `main.ts` sets it.
      - The 33 test files that build an `AppController` therefore make no new request.
      - `tests/helpers/catalog-files.ts` puts an `ollama` provider on the real 11434; a default-on refresh would make those tests list the owner's Ollama.
    - `localChoice()` stays synchronous and reads that cache.
  - Discovery (`discoverAllReadyModels`) does not list installed local models.
    - Only `config.localModel` is a live model, as today, and only under the Ollama-API provider: a custom server no longer shows the Ollama model under its own name.
    - So the team optimizer, `singleStartModel`, the fallback chain, the arena and every existing discovery test are unchanged.
    - The pickers (Task 4) and the web (Task 10) read `localModels()` / `GET /models/local`.

- [ ] **Step 1: Write the failing tests** (fakes only: a `fetchImpl` answering `/api/tags` + `/api/show`, and a `node:http` server on port 0 for the OpenAI-compatible one)

```ts
it("lists every installed Ollama model with its full name", async () => {
  expect(rows.map((r) => [r.ref, r.id])).toEqual([["ollama/fake-coder:7b", "fake-coder:7b"], ["ollama/fake-chat:3b", "fake-chat:3b"], ["ollama/qwen4-uncensored:Q3_K", "qwen4-uncensored:Q3_K"]]);
});
it("an unusable local model says why, in Spanish (GB = 1024³ bytes, as bytesToGb; no ',0')", () => {
  expect(plain(localUnusableText({ kind: "no-tools" }))).toBe("no sabe usar herramientas");
  expect(plain(localUnusableText({ kind: "too-big", sizeBytes: 39.5 * 1024 ** 3, memoryBytes: 24 * 1024 ** 3 }))).toBe("no cabe en la memoria: 39,5 GB y tu Mac tiene 24 GB"); // darwin; elsewhere "tu ordenador"
});
it("keeps a vendor prefix strip for 'Anthropic: Claude' but not for 'fake-coder:7b'", () => { expect(names).toEqual(["Claude", "fake-coder:7b"]); });
it("Ollama's models are listed without config.localModel", async () => { expect((await listLocalModels({ ...deps, fetchImpl: fakeOllama })).models.map((r) => r.ref)).toContain("ollama/fake-coder:7b"); });
it("discovery stays as it was: installed local models are not live models without config.localModel", async () => {
  expect(liveRefs(await discoverAllReadyModels(ctxWithout("localModel"), opts)).filter((ref) => ref.startsWith("ollama/"))).toEqual([]);
});
it("a custom OpenAI-compatible local server (config.customProviders) is ready without config.localModel; the catalog's local mock is not", () => {
  expect(readyAccess(lmstudio, ctxWithCustom("lmstudio"))).toBeDefined();
  expect(readyAccess(catalogLocal, ctxWithout("localModel"))).toBeUndefined();
});
it("automatic picks are unchanged: with Ollama running (fake, three models) and no localModel, freevibe/local, freevibe/coder, the team-on roles, singleStartModel and the arena's picks are what they were", async () => {
  expect(await resolveAll(["freevibe/local", "freevibe/coder"])).toEqual(BEFORE); expect(roles).toEqual(ROLES_BEFORE);
  expect(start).toEqual(START_BEFORE); expect(arenaPicks).toEqual(ARENA_BEFORE);
});
it("Ollama not running, or a hung /api/show, answers within the timeout", async () => {
  const started = Date.now();
  expect((await listLocalModels({ ...deps, fetchImpl: never, timeoutMs: 50 })).running).toBe(false);
  expect((await listLocalModels({ ...deps, fetchImpl: tagsThenHangingShow, timeoutMs: 50 })).running).toBe(true); // the whole listing, /api/show included, is bounded
  expect(Date.now() - started).toBeLessThan(500);
});
it("the catalog's local mock on a random port still gets /api/show and /api/chat (native path unchanged)", async () => { expect(mock.paths).toContain("/api/chat"); });
it("vitest never reaches the real Ollama: a fetch to 127.0.0.1:11434 is refused", async () => { await expect(fetch("http://127.0.0.1:11434/api/tags")).rejects.toThrow(); });
it("picking an Ollama model writes config.localModel; picking a custom server's model does not", async () => { expect(configs.map((c) => c.localModel)).toEqual(["fake-coder:7b", "fake-coder:7b"]); });
it("with config.localModel set, its live row appears only under the Ollama-API provider, not under a custom server", async () => { expect(liveRefs(models).filter((r) => r.endsWith("/fake-coder:7b"))).toEqual(["ollama/fake-coder:7b"]); });
it("a controller without refreshLocalModels lists nothing at session open; with it, the cache fills without blocking the welcome", async () => { expect(fakeListing.calls).toEqual([0, 1]); });
it("a custom local server is listed from /v1/models and never asked /api/show", async () => { expect(fake.paths).toEqual(["/v1/models"]); });
it("a custom local server's turn goes to /v1/chat/completions, not /api/chat", async () => { expect(fake.paths).not.toContain("/api/chat"); expect(fake.paths).toContain("/v1/chat/completions"); });
it("a custom local server's model counts as local for privacy", () => { expect(privacyOf("lmstudio", "qwen")).toBe("local"); });
it("the local-tools error is Spanish in Spanish and names the model", () => { expect(message).toBe("El modelo local fake-chat:3b no sabe usar herramientas: elige otro con /modelo"); });
```

- [ ] **Step 2: Run** `pnpm vitest run tests/local-discovery.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement**
  - `readiness.ts:12`:
    - Keep the `config.localModel` rule for Ollama-API providers (`localApi(...) === "ollama"`). Routing, gateway aliases and the arena stay as they are, and picking an Ollama model sets `config.localModel`.
    - Custom OpenAI-compatible local servers (`localApi(...) === "openai"`) are ready once configured.
    - Listing does not go through readiness: `localModels()` lists Ollama whenever the provider is enabled, whether or not it is ready.
    - Log this reading of "ready no longer depends on `config.localModel`". It is an owner question; see the review notes.
  - `live-catalog.ts:213`: strip a vendor prefix only with `/^[^:]+:\s+/`.
  - `live-catalog.ts` ~264-270: the `config.localModel` row is emitted only for the Ollama-API provider.
  - Local listing goes through `localModels()`:
    - Ollama through `listLocalModels`, against the enabled Ollama-API provider's own base URL. Today the code hard-codes `OLLAMA_ORIGIN` and checks the owner on 11434.
    - Every `"openai"` local provider through `listOpenAiLocalModels`.
    - Both get `LOCAL_LIST_TIMEOUT_MS` (for the whole listing, `/api/show` calls included) and a `fetchImpl` seam.
  - `unusable`: no `tools` capability → `no-tools`; `sizeBytes > totalMemBytes` → `too-big`.
    - GB is `bytesToGb` with one decimal and a Spanish comma, and ",0" is dropped (24 GB, 39,5 GB).
    - The computer is "tu Mac" / "your Mac" on darwin, else "tu ordenador" / "your computer".
  - Custom local models have tools unknown: they are selectable, with the note "comprueba que el modelo sabe usar herramientas" / "check that the model can use tools".
  - `embedded.ts` (start ~130 and `directLocal` ~196) and `interceptor.ts` take the native Ollama path (`/api/show`, `/api/chat`) only when `localApi(...) === "ollama"`.
  - The English "Choose a local Ollama model with tool support." travels as `TransportError.message`, a plain string. It becomes `tr()` of { en: "The local model {m} cannot use tools: pick another with /model", es: "El modelo local {m} no sabe usar herramientas: elige otro con /modelo" }, with {m} filled. `ui()` returns `SafeText`, not a string.
  - Picking an Ollama-API model sets `config.localModel` and restarts the gateway, as /local does today. A custom server's model is pinned as its own ref and never written to `config.localModel`.
  - `localChoice()` returns the recommended usable row's `ref` from the cache.

- [ ] **Step 4: Run** the test file, then `pnpm check` — Expected: PASS.

- [ ] **Step 5: Log** the timeout, the vendor-strip rule, and that custom local servers count as "local" for privacy.

- [ ] **Step 6: Commit** `feat(local): list every local model with the reason it cannot be used; OpenAI-compatible local servers`

### Task 4: The new /modelo

**Files:**
- Modify: `src/app/commands/model-select.ts` (`recommendedPage` 118 → `simplePage`, `searchPage` 160, `activateTyped` 263, `activate` 281, `linePicker` 294, `chooseModel` 309)
- Create: `src/app/views/model-page.ts`
- Modify: `src/app/views/model-picker.ts` (`modelPickerPrompt`, the plain-terminal picker: routes only with the team on, local rows from Task 3)
- Modify: `src/tui/screen.ts` (`ChoiceOption.section?: SafeText`), `src/tui/select-list.ts` (draw a dim, unnumbered section line when `section` changes)
- Modify: `src/app/app-state.ts` (`recentModels`, also in `SOFT_KEYS`: a garbled list falls back to none), `src/app/controller.ts` (`#applyModel` records recents)
- Test: modify `tests/app-model-select.test.ts`, `tests/tui-engine-select-list.test.ts`, `tests/tui-select-window.test.ts`

**Interfaces:**
- Consumes:
  - Task 1: `teamOn`, `allowedWithoutTeam`, `setModelTeam`.
  - Task 2: `AppController.localChoice()`.
  - Task 3: `LocalModelRow`, `localUnusableText`, `AppController.localModels()`.
  - Existing: `recommendModels`, `groupOf`, `consentFor`.
- Produces:
  - `AppState.recentModels?: readonly string[]` (zod `.optional()`, so the 39 fixtures need no edit; read as `?? []`; max 3, newest first, no duplicates, no routes).
  - `ModelSelectApp` gains these members:
    - `readonly state: Pick<AppState, "modelTeam" | "recentModels">`. It is a property: `AppController.state` already is one, and a `state()` method would not type-check against it.
    - `localModels(): Promise<LocalModelsState>`.
    - `setModelTeam(on: boolean): Promise<void>`.
  - `simpleModelOptions(input: SimplePageInput): readonly ChoiceOption<string | undefined>[]` (model-page.ts).
  - Constants `FREE_ROWS = 4`, `LOCAL_ROWS = 6`, `RECENT_ROWS = 3`.
  - Sentinel values `MORE = "__more__"`, `MORE_LOCAL = "__more_local__"`, `CONNECT = "__connect__"`, `ADVANCED = "__advanced__"`, `UNUSABLE_PREFIX = "__unusable__:"`.
  - `chooseModel(app, arg, deps?, options?: { only?: "local" })`.

- [ ] **Step 1: Write the failing tests** (rewrite the "/modelo" describe: the "Recomendados … Automático" test, the header-alignment test, the 80-column tag test and the OpenRouter-connect test move to the search page)

```ts
it("page 1 with the team off: current, recent, Gratis y listos, En tu ordenador, then more, connect, advanced", async () => {
  expect(page.options.map((o) => o.value)).toEqual(["kilo/acme/free-a:free", "openrouter/acme/cheap-a", "kilo/acme/free-b:free", "ollama/fake-coder:7b", "__unusable__:ollama/fake-chat:3b", "__more__", "__connect__", "__advanced__"]);
  expect(page.options.map((o) => o.section && plain([o.section])[0])).toContain("Gratis y listos");
  expect(page.options.map((o) => o.section && plain([o.section])[0])).toContain("En tu ordenador");
});
it("page 1 has no route, no model that needs a key and no router with the team off", async () => {
  expect(values.filter((v) => v?.startsWith("freevibe/") || v?.includes("kilo-auto"))).toEqual([]);
  expect(values).not.toContain("openrouter/acme/premium-a"); // keys: {} → needs a key
});
it("routers stay findable in Más modelos…", async () => { expect(search.items.map((i) => i.value)).toContain("kilo/kilo-auto/free"); });
it("page 1 has no ctx, $/M, ★ or token words", async () => { expect(plainPage).not.toMatch(/ctx|\$\/M|1M|★|tokens/u); });
it("tags rows gratis, de pago · barato/caro, local", async () => { expect(plainPage).toMatch(/gratis/u); expect(plainPage).toMatch(/de pago · barato/u); expect(plainPage).toMatch(/local/u); });
it("an unusable local model says why and the page opens again", async () => {
  expect(fake.committed.join("\n")).toContain("no sabe usar herramientas");
  expect([fake.prompts.length, fake.chosen]).toEqual([2, []]);
});
it("with Ollama off, En tu ordenador says it is not running", async () => { expect(plainPage).toMatch(/Ollama no está en marcha/u); });
it("routes and the Avanzado commands appear only with the team on", async () => { expect(valuesTeamOn).toContain("freevibe/agent"); expect(advancedTeamOff).toEqual(["team"]); });
it("the search page count matches its rows, and paid rows without a key say necesita clave", async () => {
  expect(plain([search.title])[0]).toContain(String(search.items.length));
  expect(plainSearch).toMatch(/necesita clave/u);
});
it("an empty search points to /conectar and local models", async () => { expect(plainEmpty).toMatch(/\/conectar/u); expect(plainEmpty).toMatch(/En tu ordenador|\/local/u); });
it("a typed ollama/<name> that cannot be used says why", async () => { expect(committed).toContain("no sabe usar herramientas"); expect(fake.chosen).toEqual([]); });
it("a typed route with the team off says it needs Equipo de modelos", async () => { expect(committed).toMatch(/Equipo de modelos/u); });
it("choosing records the model in recentModels, newest first, at most 3", async () => { expect(state.recentModels).toEqual(["c/c", "b/b", "a/a"]); });
it("every page-1 row fits 80, 100 and 120 columns", async () => { for (const w of [80, 100, 120]) expect(maxRowWidth(w)).toBeLessThanOrEqual(w); });
it("with more local models than LOCAL_ROWS, the section ends with a row that shows all of them", async () => { expect(values).toContain("__more_local__"); expect(allLocal.length).toBe(LOCAL_ROWS + 2); });
it("the search page lists the local rows too, unusable ones with their reason", async () => { expect(plainSearch).toMatch(/fake-chat:3b.*no sabe usar herramientas/u); });
it("plain terminals (no searchChoose) offer no route with the team off and list the usable local models", async () => { expect(linePickerValues).not.toContain("freevibe/agent"); expect(linePickerValues).toContain("ollama/fake-coder:7b"); });
```

- [ ] **Step 2: Run** `pnpm vitest run tests/app-model-select.test.ts tests/tui-engine-select-list.test.ts tests/tui-select-window.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement**
  - `simplePage` rows in this order:
    - current ("· actual"; for `AGENT_PRIVATE_ROUTE` the name "Privado").
    - up to `RECENT_ROWS` recent.
    - section "Gratis y listos": up to `FREE_ROWS` ready free, non-router models with tools that need no key.
    - section "En tu ordenador": up to `LOCAL_ROWS` local rows from `localModels()`, usable first.
      - Unusable rows are dim, with value `UNUSABLE_PREFIX + ref`, and print `localUnusableText` before the page reopens.
      - When there are more rows, the last one is "Ver los {n} de tu ordenador…" (`MORE_LOCAL`), the /local view with every row. No installed model is missing without a reason.
      - With `ollama` in `disabledProviders` and no custom local server, the section is left out instead of saying Ollama is not running.
    - `Más modelos…`, then `Conectar otro proveedor…` (runs `/conectar`), then `Avanzado…`.
    - Dedupe: a ref appears once, in its first place (current, then recent, then its section).
  - With the team on, the route rows (Automático, Rápido, Razonamiento, Privado, Solo local) come after current. "Solo local" appears only when `localChoice()` is defined.
  - Row tag: "gratis" | "de pago · barato" (`groupOf === "cheap"`) | "de pago · caro" | "local". No columns. There is no Cancel row; Esc cancels, and the hint says so.
  - `Avanzado…` always opens with "Equipo de modelos: Activado/Desactivado" first. With the team on it also lists /roles, /plan-uso, /esfuerzo, /advisor, /subtareas, /pensar, each running its command.
  - Search page:
    - Full columns, title count = `items.length`.
    - It appends the `localModels()` rows; unusable ones show their reason and are not activated.
    - With the team off, routes are left out. Paid rows without a key carry "necesita clave".
    - The empty hint is "Nada con «{q}». Conecta más proveedores con /conectar o mira En tu ordenador (/local)." (es/en).
  - `linePicker` / `modelPickerPrompt` (plain terminals) follow the same rules: no routes with the team off, "Solo local" only when `localChoice()` is defined, and the usable local rows from `localModels()`.
  - `activateTyped`: a local ref with `unusable` prints the reason. With the team off, a route other than Privado prints "Automático y las otras rutas solo existen con Equipo de modelos (/ajustes → Avanzado)". A typed ref that matches nothing says so.

- [ ] **Step 4: Run** the test file, then `pnpm check` — Expected: PASS.

- [ ] **Step 5: Log** the row layout, the price words "barato/caro" (`CHEAP_MAX_OUTPUT_PER_1M`), and that Avanzado always holds the team toggle.

- [ ] **Step 6: Commit** `feat(modelo): plain first page with recent, free, local and the reason a local model cannot be used`

### Task 5: /local and /privado

**Files:**
- Modify: `src/app/commands/index.ts` (`local` 87-113; the `/privado` case and its message at 585-587, the only copy: `private-control.ts` has none), `src/app/views/model-picker.ts` (`routeName`)
- Test: modify the existing /local and /privado tests (`grep -rln "agent-local\|setPrivate" tests`); create `tests/app-local-privado-single.test.ts`

**Interfaces:**
- Consumes: Task 4 `chooseModel(app, "", deps, { only: "local" })`; Task 3 `LocalModelRow`; Task 2 `localChoice()`; Task 1 `teamOn`, `allowedWithoutTeam`.
- Produces: no new exports.

- [ ] **Step 1: Write the failing tests**

```ts
it("/local with the team off pins a concrete local model, never freevibe/agent-local", async () => { expect(chosen).toEqual(["ollama/fake-coder:7b"]); });
it("/local with no usable model says why and how, and changes nothing", async () => {
  expect(committed).toMatch(/no sabe usar herramientas|Ollama no está en marcha/u); expect(committed).toMatch(/\/conectar/u); expect(chosen).toEqual([]);
});
it("/privado with the team off keeps the private route, and the screens call it Privado", async () => {
  expect(app.session.model()).toBe("freevibe/agent-private");
  expect(welcomeAndFooter).toMatch(/Privado/u);
  expect(welcomeAndFooter).not.toMatch(/alpha-coder/u);
});
it("the Solo local route is offered only when a local model can be used (team on)", async () => { expect(values).not.toContain("freevibe/agent-local"); });
```

- [ ] **Step 2: Run** the new file — Expected: FAIL.
- [ ] **Step 3: Implement**
  - `/local` opens `chooseModel(..., { only: "local" })`: every `localModels()` row, not capped at `LOCAL_ROWS`, with unusable ones dim and their reason. When nothing is usable it prints each row's reason and "Instala un modelo con herramientas en Ollama o conecta un servidor local con /conectar".
  - Picking an Ollama model there sets `config.localModel` and restarts the gateway, as today's `/local` does (Task 3 rule).
  - With the team on, `/local` keeps today's route behaviour, but only when `localChoice()` is defined.
  - `routeName("freevibe/agent-private")` → "Privado" / "Private".
  - The `/privado` message drops to two lines.
  - The local setup offer stays.
- [ ] **Step 4: Run** it, then `pnpm check` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(local): /local picks a model on this computer; /privado stays the one route without the team`

### Task 6: /modo with three basics and Shift+Tab

**Files:**
- Modify: `src/app/modes.ts` (`CYCLE_MODES`, `nextMode`, `modeFor`), `src/app/commands/mode.ts` (`modeChoices`), `src/app/views/help.ts` (`MODE_DETAILS` gets the shell fine print; the `/modo` summary at :43, see Step 3), `src/web/routes/meta.ts:60`, `src/agent/service/mode-control.ts:164`, `src/app/commands/index.ts:216`
- Modify (the new names must be the same everywhere; `tests/web-mode-names.test.ts` and `tests/words-mode-names.test.ts` enforce it):
  - `src/app/views/footer.ts:28` (`modeLabel`).
  - `web/i18n-project.ts:71-73` (`modeAutoEdit`, `modePlan`) and the en block.
  - `src/web/project/sandbox-desk.ts:57-61`.
  - `web/i18n-tools.ts:12,127` (`modeTitle`, the Shift+Tab hint: it now cycles only the three).
- Test: update these:
  - `tests/service-moves.test.ts:38`, `tests/app-mode-command.test.ts:107,150-160`, `tests/accept-all-core.test.ts:42-51`, `tests/accept-all-tui.test.ts:101`.
  - `tests/web-plane-routes.test.ts:56-57`, `tests/app-views-welcome.test.ts:38,40`, `tests/web-mode-names.test.ts` (the hint text).
  - `tests/e2e/session-tools-s6.spec.ts:36,44,81,82,122`, `tests/e2e/sandbox-panel.spec.ts:238`, `tests/e2e/parity-s6.spec.ts:135` (the Shift+Tab sequence).
  - Add cases to `tests/app-mode-command.test.ts` and `tests/words-mode-names.test.ts`.

**Interfaces:**
- Consumes: `SavedMode`, `PERMISSION_MODES` (unchanged: still what can be saved), `confirmFull`, `confirmAcceptAll`.
- Produces: `CYCLE_MODES: readonly SavedMode[] = ["ask", "auto-edit", "plan"]`; `nextMode(current: PermissionMode): SavedMode` cycles `CYCLE_MODES` (any other mode → "ask").

- [ ] **Step 1: Write the failing tests**

```ts
it("Shift+Tab cycles Preguntar → Editar sin preguntar → Solo planear → Preguntar", () => {
  expect(["ask", "auto-edit", "plan"].map(nextMode)).toEqual(["auto-edit", "plan", "ask"]);
});
it("from auto, full or accept-all Shift+Tab goes to ask", () => { expect(["auto", "full", "accept-all"].map(nextMode)).toEqual(["ask", "ask", "ask"]); });
it("/modo page 1 shows 3 modes, one line each, and Más modos…", async () => {
  expect(page1.options.map((o) => o.value)).toEqual(["ask", "auto-edit", "plan", "more"]);
  expect(page1.options.every((o) => o.detail === undefined || !/bash|PowerShell|npm|pytest/u.test(plain([o.detail])[0]))).toBe(true);
});
it("Más modos… lists Auto, Permisos completos and Aceptar todo, and Aceptar todo keeps its danger card", async () => {
  expect(page2.options.map((o) => o.value)).toEqual(["auto", "full", "accept-all"]);
  expect(acceptAllCard.tone).toBe("danger");
});
it("/ayuda modo carries the shell fine print", () => { expect(helpModo).toMatch(/PowerShell|bash/u); });
it("the footer, the web and /modo use the same new names, and each name typed back selects its mode", () => {
  expect(plain([modeLabel("auto-edit")])[0]).toBe("Editar sin preguntar");
  expect(["Editar sin preguntar", "Solo planear", "Edit without asking", "Plan only", "auto-editar"].map(sessionModeFor)).toEqual(["auto-edit", "plan", "auto-edit", "plan", "auto-edit"]);
});
```

- [ ] **Step 2: Run** `pnpm vitest run tests/app-mode-command.test.ts tests/accept-all-core.test.ts tests/accept-all-tui.test.ts tests/service-moves.test.ts tests/web-plane-routes.test.ts tests/words-mode-names.test.ts tests/web-mode-names.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**
  - Mode lines:
    - "Preguntar — pregunta antes de cambiar archivos o ejecutar comandos".
    - "Editar sin preguntar — cambia archivos sin preguntar; pregunta antes de ejecutar comandos".
    - "Solo planear — lee y propone un plan, sin cambiar nada".
    - English: "Ask", "Edit without asking", "Plan only".
  - Page 2 keeps today's labels and danger cards.
  - The rename is global:
    - `modeLabel` (footer, welcome, status), the web names and the sandbox desk all say "Editar sin preguntar" / "Solo planear" ("Edit without asking" / "Plan only").
    - `modeFor` also accepts those names, in either case.
    - The old typed words (`auto-editar`, `plan`, `editar`) keep working, and `modeUsage` keeps listing the typed words.
  - The web `modeCycle` uses `CYCLE_MODES`. Its hint says Shift+Tab cycles Preguntar, Editar sin preguntar and Solo planear.
  - The `/modo` summary in `help.ts:43` becomes: es "Modo de permisos: Preguntar, Editar sin preguntar o Solo planear (Mayús+Tab); el resto en Más modos…", en "Permission mode: Ask, Edit without asking or Plan only (Shift+Tab); the rest under More modes…". This is the final wording: Task 9's ⇧Tab rule is already met here.
    - Keep each `HELP_COMMANDS` entry as one literal of the shape `{ group, id, names, risky?, summary: { en, es } }`, with no `"` inside the strings.
    - The README kit (`/Users/macbook/proyectosfuturo/freevibe-launch/readme-kit/src/lib/facts.mjs:59`) reads those literals with a fixed regex to build the README command table. It throws below 30 matches or when an id it needs (`/modo`, `/modelo`, `/local`, …) is missing.
- [ ] **Step 4: Run** them, then `pnpm check` — Expected: PASS. Then `grep -rn` `tests/e2e` for every label this task changes, update those specs, and run `pnpm build && pnpm e2e && node tests/e2e/pty-entry.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(modo): three basic modes, the rest under Más modos…; Shift+Tab cycles the three`

### Task 7: Help and the "/" palette show the basics

**Files:**
- Modify: `src/app/views/help.ts` (`BASIC_COMMANDS` and `isBasicCommand(id)`, `KEY_GROUPS`, `helpLines`; no new field inside the `HELP_COMMANDS` literals, see Task 6 on the README kit's parser), `src/app/slash.ts` (`PALETTE_PRIORITY`, `completeSlash`), `src/tui/screen.ts` (`Completion.basicOnly?: true`), `src/tui/rich-screen.ts` (`PALETTE_ROWS` 7 → 12 at :16; `renderPalette` ~300 draws the "/ayuda todo" line when `basicOnly`), `src/web/routes/meta.ts` (`commandMeta`, `helpMeta` carry `basic`), `src/agent/service/parity.ts` (only if the parity test needs it)
- Test: update `tests/help-views.test.ts`, `tests/palette-enter.test.ts`, `tests/slash-aliases.test.ts`; add cases there

**Interfaces:**
- Consumes: `HELP_COMMANDS`, `HelpCommandId`.
- Produces: `BASIC_COMMANDS: readonly HelpCommandId[] = ["/modelo", "/apis", "/modo", "/nuevo", "/reanudar", "/deshacer", "/ajustes", "/uso", "/privacidad", "/idioma", "/ayuda", "/salir"]`. `/apis` is shown as /conectar. `PALETTE_PRIORITY` = `BASIC_COMMANDS`. `isBasicCommand(id: HelpCommandId): boolean`.

- [ ] **Step 1: Write the failing tests**

```ts
it("a bare / shows the 12 basic commands and a line that says how to find the rest", () => {
  expect(paletteIds("/")).toEqual(BASIC_COMMANDS);
  expect(paletteText("/")).toMatch(/\/ayuda todo/u);
});
it("a bare / completion is marked basicOnly; a typed prefix is not", () => { expect(completeSlash("/", 1)?.basicOnly).toBe(true); expect(completeSlash("/es", 3)?.basicOnly).toBeUndefined(); });
it("typing still finds every command: /est completes /estadisticas", () => { expect(completeSlash("/est", 4)?.candidates[0]?.insert).toBe("/estadisticas"); });
it("/ayuda lists the 12 basics; /ayuda todo lists all 45", () => { expect(helpIds("")).toHaveLength(12); expect(helpIds("todo")).toHaveLength(HELP_COMMANDS.length); });
it("the Empezar group is about getting started, not money", () => { expect(empezar).not.toEqual(expect.arrayContaining(["/maxcost"])); expect(empezar).not.toContain("/plan-uso"); expect(empezar).not.toContain("/goal"); });
it("every HELP_COMMANDS entry still matches the README kit's literal shape (no new field inside an entry)", () => { expect(helpSource.match(KIT_ENTRY_RX)?.length).toBe(HELP_COMMANDS.length); }); // KIT_ENTRY_RX copied from readme-kit src/lib/facts.mjs:59
it("the web palette marks the same 12 commands as basic", () => { expect(commandMeta().filter((c) => c.basic).map((c) => c.id)).toEqual(BASIC_COMMANDS); });
```

- [ ] **Step 2: Run** `pnpm vitest run tests/help-views.test.ts tests/palette-enter.test.ts tests/slash-aliases.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**
  - The 12 basics are the `BASIC_COMMANDS` list. A `basic: true` field inside each `HELP_COMMANDS` entry would stop the README kit's regex from matching those 12 entries. Task 11 would then fail with "help.ts has no /modelo".
  - Short `/ayuda` groups: "Empezar" (/modelo, /conectar, /modo, /ajustes), "Tu trabajo" (/nuevo, /reanudar, /deshacer), "Más" (/uso, /privacidad, /idioma, /ayuda, /salir).
  - The palette ends with "Escribe para buscar entre todos · /ayuda todo".
  - `/ayuda todo` is unchanged apart from the groups' order.
- [ ] **Step 4: Run** them, then `pnpm check` — Expected: PASS. Then `grep -rn` `tests/e2e` for every label this task changes, update those specs, and run `pnpm build && pnpm e2e && node tests/e2e/pty-entry.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(ayuda): twelve basic commands in help and the palette; every command still typed`

### Task 8: /ajustes with five basics and Avanzado

**Files:**
- Modify: `src/app/commands/settings-rows.ts` (`SettingKey` + `"model" | "team"`, `BASIC_SETTINGS`, `settingsRows`, remove `settingsSavedLine`), `src/app/commands/index.ts` (`settings` ~235: the page-1 select, the "advanced" row opening page 2, and the typed keys)
- Test: update `tests/app-settings-rows.test.ts` (its `settingsSavedLine` case at :33 goes with the line); add a controller case

**Interfaces:**
- Consumes: Task 1 `AppController.setModelTeam`; Task 4 `chooseModel`.
- Produces:
  - `BASIC_SETTINGS: readonly SettingKey[] = ["model", "mode", "lang", "theme", "budget"]`.
  - `settingsRows(state: AppState, page: "basic" | "advanced"): readonly ChoiceOption<SettingKey | "advanced">[]`. There is no `SettingRow` type: today it returns `ChoiceOption<SettingKey>[]`, and the "Avanzado…" row's value is `"advanced"`.
  - Typed keys:
    - `team` / `equipo` take `on|off`, and `model` / `modelo` open /modelo. The typed dispatcher accepts es and en synonyms, as it does for `tope`, `asesor` and the rest.
    - `/ajustes avanzado` and `/settings advanced` open page 2.

- [ ] **Step 1: Write the failing tests**

```ts
it("page 1 shows Modelo, Modo, Idioma, Colores, Tope de gasto and Avanzado…", () => { expect(labels(settingsRows(state, "basic"))).toEqual(["Modelo", "Modo", "Idioma", "Colores", "Tope de gasto", "Avanzado…"]); });
it("no file path line", () => { expect(plainCard).not.toMatch(/app\.json|\.freevibe/u); });
it("Avanzado… starts with Equipo de modelos, off by default, and keeps every other setting", () => {
  expect(keys(settingsRows(state, "advanced"))[0]).toBe("team");
  expect(value(settingsRows(state, "advanced")[0])).toBe("Desactivado");
  expect(keys(settingsRows(state, "advanced"))).toEqual(expect.arrayContaining(["effort", "steps", "cost", "advisor", "subtasks", "net", "context", "thinking", "ui", "shell"]));
});
it("turning the team on reopens the session with roles from the team", async () => { expect(app.resolveRole("architect")).not.toBe(app.session.model()); });
it("/ajustes equipo on and /settings team off work typed", async () => { expect(states).toEqual([true, false]); });
it("with the team off, the Avanzado rows for the advisor and subtasks say they need Equipo de modelos", () => { expect(details(settingsRows(state, "advanced")).advisor).toMatch(/Equipo de modelos/u); });
```

- [ ] **Step 2: Run** `pnpm vitest run tests/app-settings-rows.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**
  - "Modelo" opens /modelo.
  - "Equipo de modelos" calls `setModelTeam`, which prints one of:
    - "Equipo de modelos activado: cada rol puede usar otro modelo y, si uno falla, responde otro." / "Model team on: each role can use another model, and when one fails another answers."
    - "Equipo de modelos desactivado: un solo modelo para todo; si falla, te preguntamos." / "Model team off: one model for everything; when it fails, you are asked."
  - With the team off, the Avanzado rows for the advisor and subtasks keep their saved value. Their detail adds "se aplica con Equipo de modelos" / "applies with the model team" (Task 1 rule).
- [ ] **Step 4: Run** it, then `pnpm check` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(ajustes): five basic settings and Avanzado with Equipo de modelos`

### Task 9: Footer, warnings once, jargon, /conectar and /uso

**Files:**
- Modify: `src/app/views/footer.ts` (`modelSegment`, `contextText`, `privacyToken`, `statusSegments`, `footerLines`), `src/app/views/welcome.ts:212`, `src/app/views/turn.ts` (`privacyNoticeOnce`), `src/agent/service/copy-notices.ts:89`, `src/app/controller.ts` (first command approval line)
- Modify: `src/app/commands/connect.ts` (`connectApi` first page), the /uso view (`src/app/views/usage-panel.ts`, whose "sin clave" rows come from `src/app/views/format.ts:500,558`)
- Modify: every page-1 string named in the jargon table below
- Test: update the files that render the footer: `tests/app-views-turn.test.ts`, `tests/app-views-snapshots.test.ts`, `tests/app-views-honesty.test.ts`, `tests/words-plain.test.ts`, `tests/words-key-hints.test.ts`, `tests/tui-line-screen-plain.test.ts` and `tests/web-usage-format.test.ts`. There is no `tests/app-views-footer*.test.ts`.
  - Also update the welcome, connect and usage view tests, and add cases there.
  - `tests/accept-all-tui.test.ts:128-132` stays as it is: Accept all is still drawn in the danger colour in the new footer.

**Interfaces:**
- Consumes: Task 5 `routeName`; Task 1 session model.
- Produces:
  - `LOW_MEMORY_PCT = 80`.
  - `RECOMMENDED_CONNECT: readonly string[] = ["openrouter", "gemini", "groq"]`.
  - `footerLines` output shape `modo · modelo · /ayuda` (+ `Esc parar` only while a turn runs).

- [ ] **Step 1: Write the failing tests**

```ts
it("the footer is mode · model · /ayuda, and names the chosen model, not the last provider", () => { expect(footer(idle)).toBe("Preguntar · Fake Coder · /ayuda"); expect(footer(idle)).not.toMatch(/kilo|esf\.|pet\.|200k/u); });
it("Esc parar shows only during a turn", () => { expect(footer(running)).toMatch(/Esc parar/u); expect(footer(idle)).not.toMatch(/Esc/u); });
it("Accept all keeps its danger colour in the new footer", () => { expect(footerRaw({ ...idle, mode: "accept-all" })).toContain(ctx.theme.style.danger(modeLabel("accept-all"))); });
it("memory shows only when it runs low", () => { expect(footer({ ...idle, contextPct: 50 })).not.toMatch(/memoria/u); expect(footer({ ...idle, contextPct: 85 })).toMatch(/memoria casi llena · \/compactar/u); });
it("the Kilo data warning shows on the first turn of a session only, and not in the footer or the welcome", () => { expect(countKiloWarnings(twoTurns)).toBe(1); });
it("the sandbox line is plain words and shows once, before the first command approval", () => { expect(lines.filter((l) => /Para aislarlos, usa \/sandbox/u.test(l))).toHaveLength(1); });
it("/conectar page 1 shows 3 recommended free providers and Ver todos…", () => { expect(values).toEqual(["openrouter", "gemini", "groq", "__all__"]); });
it("/uso lists only providers that are ready", () => { expect(plainUso).not.toMatch(/sin clave/u); });
it("no jargon on the screens a new user meets", () => { expect(firstScreens).not.toMatch(/\btokens?\b|\bctx\b|\$\/M|\bruta\b|\bgateway\b|\bprompts\b|extended thinking|\btrial\b|\bpet\.|\besf\.|Kilo AI Gateway/u); });
```

- [ ] **Step 2: Run** the updated view tests — Expected: FAIL.
- [ ] **Step 3: Implement**
  - Jargon replacements on the welcome box, palette, /ayuda, /modelo page 1, /modo page 1, /ajustes page 1, footer, /conectar page 1, /uso and the first turn:

    | Term | Becomes |
    | --- | --- |
    | tokens | "texto" |
    | ctx, $/M | hidden |
    | ruta | the route's name |
    | gateway | "freevibe" |
    | prompts | "mensajes" |
    | extended thinking | "pensar más" |
    | trial | "prueba gratis" |
    | pet., esf. | out of the footer (still in /estado) |
    | "memoria X% de 200k" | only at ≥ `LOW_MEMORY_PCT`, as "memoria casi llena · /compactar" |
    | Kilo AI Gateway | "Kilo" |
    | ⇧Tab | "Mayús+Tab" |

  - English keeps the same choices.
  - The Kilo warning stays on the trust card, the first turn per session that uses a provider that may keep data, and /privacidad.
  - The sandbox line: "Los comandos se ejecutan en tu ordenador. Para aislarlos, usa /sandbox." / "Commands run on your computer. To isolate them, use /sandbox."
  - `/conectar` page 1 lists the `RECOMMENDED_CONNECT` providers not yet connected, then "Ver todos…" (the current full list, Servidor local included).
- [ ] **Step 4: Run** them, then `pnpm check` — Expected: PASS. Then `grep -rn` `tests/e2e` for every label this task changes, update those specs, and run `pnpm build && pnpm e2e && node tests/e2e/pty-entry.mjs` — Expected: PASS.
- [ ] **Step 5: Log** the final jargon list in `docs/decisions.md`.
- [ ] **Step 6: Commit** `feat(ui): steady footer, each warning once, plain words, short /conectar and /uso`

### Task 10: Web parity

**Files:**
- Modify: `src/web/project/roles.ts` (`projectRoles`), `src/web/project/session.ts` (~262 quota facts, ~270-315 open, the helper deps' `planner`), `src/web/routes/models.ts` (`factsOf`, list/search, roles), `src/web/model-list.ts` (`routesOf`, `modelListWire`, `searchModelList`), `src/web/routes/agent-settings.ts` (`agentSettingsBodySchema`), `src/web/routes/local.ts` (~50: list custom OpenAI-compatible local servers too, through Task 3's listing)
- Modify: `web/i18n-models.ts`, `web/i18n-models-settings.ts`, `web/views/models-settings.ts`, `web/project/model-picker.ts`, `web/project/page.ts` (follow `open-models` as `open-keys` at :61/:136)
- Modify: `tests/e2e/admin-rig.ts` (~231). When a spec gives no `localModels`, default it to a `fetchImpl` that refuses, as `review2-s7.spec.ts`'s `noOllama` does. Otherwise `src/web/plane.ts:277` falls back to `{}`, a real fetch to 11434, as soon as the project's model picker asks `/models/local`.
- Test: update `tests/web-api-models.test.ts`, `tests/web-api-agent-settings.test.ts` (strict-schema case), `tests/web-api-local.test.ts`, the open-keys follow test (`grep -rln "addKeyAnsweredAt" tests`); create `tests/web-single-model.test.ts`

**Interfaces:**
- Consumes:
  - Task 1: `teamOn`, `singleModelRoles`, `singleStartModel`, `sessionModelFor`, `allowedWithoutTeam`.
  - Task 2: the `model-failed` card, `open-models`, and `use-local` through `deps.models.apply`.
  - Task 3: `LocalModelRow.unusable` and `localApi`.
  - Task 4: the sentinel rules (routes only with the team on).
- Produces:
  - `agentSettingsBodySchema` gains `modelTeam: z.boolean().optional()`.
  - `GET /models` rows carry `routes` only with the team on.
  - `GET /models/local` rows carry `unusable` and include custom local servers' models.
  - `PUT /models/local` pins a concrete ref with the team off.

- [ ] **Step 1: Write the failing tests**

```ts
it("GET /models with the team off lists no route and no router", async () => { expect(body.routes).toEqual([]); });
it("PUT agent settings { modelTeam: true } saves it; an unknown key is still refused", async () => { expect((await readAppState()).modelTeam).toBe(true); expect(bad.status).toBe(400); });
it("a web session with the team off never reaches another provider", async () => { expect(beta.requests).toBe(0); });
it("GET /models/local lists an unusable model with its reason", async () => { expect(rows.find((r) => r.id === "fake-chat:3b")?.unusable).toEqual({ kind: "no-tools" }); });
it("PUT /models/local pins the concrete model with the team off", async () => { expect((await readAppState()).projectModels[root]).toBe("ollama/fake-coder:7b"); });
it("only the tab that answered pick-model follows open-models", () => { expect(follows(otherTab)).toBe(false); expect(follows(answeringTab)).toBe(true); });
it("a web /plan-uso with the team off plans on the session model, not the plan's candidate", async () => { expect(plannerRequests.map((r) => r.model)).toEqual(["alpha/alpha-coder"]); });
it("GET /models/local lists a custom OpenAI-compatible local server's models", async () => { expect(rows.map((r) => r.ref)).toContain("lmstudio/qwen"); });
```

- [ ] **Step 2: Run** `pnpm vitest run tests/web-single-model.test.ts tests/web-api-models.test.ts tests/web-api-agent-settings.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**
  - Swap the duplicated role and session logic for the Task 1 functions. With the team off the web session follows the same rules as the TUI:
    - No `fallback`, `advisorModels` `[]`, and helpers off.
    - The planner is the session model whatever the plan's candidate.
    - `previous`, `explicit` and the project model go through `allowedWithoutTeam`.
  - New i18n keys `teamName` ("Equipo de modelos"/"Model team"), `localNoTools`, `localTooBig`, `needsKey`, `modelFailedKept`.
  - The models settings view gets the team toggle.
  - No layout redesign.
- [ ] **Step 4: Run** them, then `pnpm check` and `pnpm build && pnpm e2e` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the same one-model default, team setting and local listing`

### Task 11: Docs and README (no CHANGELOG)

**Files:**
- Modify (README kit, outside the repo, not a git repo):
  - `/Users/macbook/proyectosfuturo/freevibe-launch/readme-kit/src/readme/README.es.md`: line 101 (helpers with `-p`: add "con Equipo de modelos"), 130 (/modelo and /plan-uso wording), 147 ("Nunca te quedas sin IA"), 250 (/local), 275-277 (the fallback ladder: one model by default, the card, the team as the opt-in).
  - `README.en.md`: the same lines.
  - Leave 289 and 314-317 (the gateway for editors: a non-goal).
- Modify (repo): `README.md`, `README.es.md`, `docs/media/**` from the kit's `out/`; `README.pt.md`, `README.fr.md`, `README.it.md` by hand, including their `/modo` row at :335, which still lists Auto-edit, Auto, Plan and Full with ⇧Tab. `README.md:347` and `README.es.md:347` come from `help.ts` through the kit's `slashTable`; `docs/beginners-guide.md`, `docs/guia-principiantes.md`, `docs/customization.md`, `docs/personalizacion.md`, `docs/best-practices.md`, `docs/buenas-practicas.md` wherever they describe fallback, roles, /modelo, /modo or Shift+Tab (`grep -n "fallback\|roles\|Shift+Tab\|⇧Tab\|/modelo\|/model\b\|/modo\|/mode\b\|Auto-edit\|Auto-editar\|Solo plan\|Auto-édition\|Auto-modifica\|Só plano\|Plan seul\|Solo piano" README*.md docs/*.md`)

**Interfaces:**
- Consumes: final copy and command names from Tasks 1-9.
- Produces: nothing in code.

- [ ] **Step 1: Write the failing check.** The kit's `node src/readme-lint.mjs` checks that commands exist in the app and en/es parity. Run it after editing the sources, before building.
- [ ] **Step 2: Build the worktree's CLI.** In `/Users/macbook/proyectosfuturo/freevibe-v04`, run `pnpm build`. Expected: `dist/cli.js` 755. The kit reads it through `README_KIT_FREEVIBE`, whose default is this worktree.
- [ ] **Step 3: Re-record the stills, at $0 with keyless Kilo.** In `/Users/macbook/proyectosfuturo/freevibe-launch/readme-kit`, with the scratch env (so `README_KIT_SCRATCH=$S/readme`), run `node src/record.mjs stills-es stills-en --takes 3`, then `node src/build.mjs --no-web`. The stills' acceptance list in `src/sessions.json` (`(Modelo +Rol|Model +Role)`, from /plan-uso) must still pass. If a /modelo or /plan-uso label changed, update that list, never a cast.
  - Do not add a shell (`!`) step to the stills. `src/record.py` passes an allowlisted env without `HISTFILE`, so a shell step would write the scratch shell's history; today's stills have none.
  Expected: `out/README.md`, `out/README.es.md`, and `out/docs/media/v0.2/term/models-{en,es}.svg` showing the new page 1.
- [ ] **Step 4: Run** `node src/readme-lint.mjs && pnpm test` in the kit — Expected: PASS. Copy `out/` over the repo root. Edit pt/fr/it to match.
- [ ] **Step 5: Run** `pnpm check` in the repo — Expected: PASS. Add one decisions.md line for the docs pass.
- [ ] **Step 6: Commit** (repo files only) `docs: one model by default, the new /modelo and local models`

### Task 12: Gate and the integrated PTY walkthrough

**Files:**
- Modify: `dist/**` (build output, committed), `docs/decisions.md` (one line with the before/after numbers)
- Scratch only (not the repo): a copy of the recon harness and the screenshots

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Gate**

Run, with the scratch env:
```bash
pnpm build && stat -f %Lp dist/cli.js   # 755
pnpm check && pnpm e2e && node tests/e2e/pty-entry.mjs
```
Expected: `755`; all PASS; the PTY smoke prints its OK line.

- [ ] **Step 2: Prepare the walkthrough harness**
  - `cp -R /private/tmp/claude-501/s/380947002471/scratchpad/ux/tui/harness $S/harness` (if the scratchpad was cleared, rebuild it from the description below).
  - In `run.sh`, set `CLI=<worktree>/dist/cli.js`.
  - Keep `preload.mjs`: it refuses 127.0.0.1:4141 and redirects 11434 to the fake Ollama.
  - Add `HISTFILE=/dev/null` to the driver env.
  - Point `count.cjs`'s `require` at `<worktree>/node_modules/@xterm/headless`.
  - Keep its `JARGON` list unchanged.
  - Fake Ollama serves `fake-coder:7b` (tools), `fake-chat:3b` (no tools) and `big-model:70b` (`size` 42_412_802_048 with tools, which is 39,5 GB in `bytesToGb`'s 1024³ units, so `too-big` on a 24 GB host).
  - Steps (same screens as the recon): trust, welcome, "/" palette, /ayuda, /ayuda todo, /modelo, /modelo → Más modelos…, /ajustes, /modo, /roles, /uso, /privacidad, /conectar, /local, one real turn on a Kilo free model, footer after the turn, second start. Spanish, at 100x30 and 120x40.
- [ ] **Step 3: Measure and compare against the recon baseline (0.5.2):**

  | Screen | 0.5.2 at 100x30 / 120x40 | Target |
  | --- | --- | --- |
  | "/" palette | 7 commands + "+38 más" | the 12 basics |
  | /modelo page 1 (card) | 22 rows, 9 options, 7 colours, jargon `$/M, 1M, OpenRouter, ctx, razona, tokens`; 4/7 model rows need a key | ≤ 14 rows; none of `ctx $/M 1M ★ tokens ruta razona`; 0 rows need a key |
  | Ver todos | "Modelos · 9" vs "1–12 de 14" | count equals rows |
  | /modo (card) | 20 rows, 6 items, 16 jargon | 4 items, 0 shell terms |
  | /ajustes | 29 rows / 11 items + "↓ 4 más" (100); 35 rows / 15 items (120) | 6 items, no path line |
  | /conectar (card) | 22 rows, 17 items | 4 items |
  | /uso (card) | 10 rows, 5 items, 14 "sin clave" providers in all | ready providers only |
  | welcome | 12 rows, no team row on first start | same, plus "Usando … · cámbialo con /modelo" |
  | Kilo warning | 4 places | trust card, first turn, /privacidad |
  | footer after a turn | `kilo`, `esf.`, `pet.`, `200k` present | `modo · modelo · /ayuda` |

  Expected: every target met. A miss goes back to the task that owns the screen before this one closes.
- [ ] **Step 4: Save** the screenshots under `$S/png` (never the repo root). Add one decisions.md line with the measured numbers.
- [ ] **Step 5: Commit** `chore(build): dist for the one-model default and the simpler terminal`

## Review notes: owner decisions this plan assumes

The plan review on 2026-12-11 fixed the plan in place. These five calls go beyond the spec's words. The builder follows them as written unless the owner says otherwise, and logs each in `docs/decisions.md`.

1. **Ollama readiness stays tied to `config.localModel` (Task 3).** The spec says readiness no longer depends on it. The plan applies that only to custom OpenAI-compatible servers, plus listing. For Ollama, dropping the rule would make `freevibe/local`, the gateway aliases and the arena pick an installed model by themselves, and the spec keeps those unchanged. Ollama models are still listed and pickable without `localModel`.
2. **No free model anywhere (Task 1).** With the team off, when live discovery and the catalog both have no free non-router model with tools, `singleStartModel` returns undefined. The session then starts on `DEFAULT_MODEL`, which is the `freevibe/agent` route. The alternative is to refuse to start and point to /conectar.
3. **Headless 429 with the team off exits 1, not 4 (Task 2).** "Quota" exit 4 stays for the team. Scripts that check for 4 see 1 in single mode.
4. **`-p --model <route>` with the team off is refused with exit 2 (Task 1).** In the app the same flag prints a line and starts on the start model. Only `freevibe/agent-private` (Privado) is allowed without the team.
5. **A catalog-fallback start model is not saved (Task 1).** Only a live-ranked start model is pinned in `projectModels`. The fallback is re-chosen on each start until discovery works.
