# One model for everything, a simple model picker and a calmer terminal — design

Status: draft for the owner's approval (2026-12-11). Target release: v0.6.0 (owner decides when to publish).

## Intent and why

The owner tried freevibe's terminal and the model picker and says it is "muy complicado de utilizar y hay muchas cosas", that the picker "no me deja seleccionar los modelos locales", and that they want to "poner que utilice 1 solo modelo para todo". freevibe's end users are mostly non-technical Spanish SMEs, so the terminal has to read like a simple tool, not like a router's control panel.

The owner decided two things in conversation:
1. **One model for everything is the default.** The model you pick does all the work. The multi-model "team" (fallback chain, architect, advisor, subtask and reviewer roles) stays available, but as an opt-in advanced setting that starts off.
2. **Everything ships in one release** (approach B below): the model behaviour, the new picker, local models and the interface cleanup together.

## What exists today (0.5.2, measured in a real PTY, evidence in the recon)

Evidence: `/private/tmp/claude-501/s/380947002471/scratchpad/ux/` (tui/png has 55 screenshots; selector/, roles/, prior/). Key facts:

- **/modelo only changes one of five roles.** It sets the session (coder) model and the per-project pin (`app.json` `projectModels`). The architect, advisor, worker and reviewer stay automatic (`controller.ts:350-376`, `roles.ts`). Every session also gets a fallback chain to another vendor's model (`session-setup.ts`, `fallbackChain()`), escalation to the architect on loops/empty/malformed answers (`escalate()`), loop advisors, `ask_advisor`, `run_subtask` (the AI may even name any model) and the `/plan-uso` planner. The only true pin today is privacy (`isPinnedModel`: /local, /privado). There is no setting to stop any of this.
- **The screens disagree.** After /modelo the footer keeps the model that answered last (`footer.ts:147`), /roles keeps the old coder, the next launch shows an "Equipo: Arquitecto … · Asesor …" header, and /roles calls a single model a defect ("Añade una API gratis… para tener un equipo de verdad").
- **Local models are nearly unreachable.** Ollama is "ready" only when `config.localModel` is set (`readiness.ts:12`); freevibe never lists a local provider's models (`live-catalog.ts:324`) and emits at most the one configured model (`live-catalog.ts:264-270`). /local hides, without saying why, models without the `tools` capability or bigger than RAM (`commands/index.ts:98`) — the owner's 39.5 GB Qwen4 can never appear on this 24 GB Mac. Names lose everything up to the first colon (`live-catalog.ts:213`: `fakecoder:7b` → "7b", the owner's models → "Q4_K_M", "latest"). Custom "Servidor local" providers (LM Studio, llama-server) become kind `local` (`runtime.ts:28`) and inherit Ollama-only calls (`/api/show`, `embedded.ts:196-204`), so every turn fails; their `/v1/models` is never read. The "solo local" route is always offered and silently selectable with no local model, then fails on the next turn (`agent-routes.ts`, `model-select.ts:290`). A typed `/modelo ollama/x` falls silently into an empty search unless Ollama is already ready. The per-turn error "Choose a local Ollama model with tool support." is English inside the Spanish UI.
- **Too much on screen.** 45 slash commands (about 12 decide which AI answers; the short help's "Empezar" group is 3/4 about dollars). /modelo page 1 is a 22-row spec sheet (ctx, ent $/M, sal $, ★, 7 colours) where 4 of 7 model rows need an OpenRouter key; "automático" means two different things; counts disagree (9 vs 14). /ajustes has 14 expert settings. /modo has 6 modes with multi-line shell fine print. About 45 technical terms on the screens a new user meets. Kilo's data warning appears in 4 places. The footer changes shape during use. /conectar lists 16 providers; /uso lists 14 "sin clave" ones.
- **What works and stays:** the trust card, the welcome screen (12 rows), Esc closing pickers, a lean turn, the permission cards.

## Goals

1. **One model does everything by default.** With "Equipo de modelos" off (the default):
   - no fallback chain, no escalation, no loop advisor from another model, no automatic subtasks on another model;
   - `ask_advisor`, `run_subtask` (including a `model` argument from the AI) and `/plan-uso`'s planner use the chosen model, or are not offered when they only make sense with a second model (builder's call per tool, documented);
   - every role resolves to the chosen model, so /roles, the header and the footer all name it;
   - the arena is unchanged (lanes are several models on purpose; the judge's `auto` stays), and so are the gateway aliases external tools call (`freevibe/agent`, `freevibe/coder`…).
2. **When the one model fails, say so and offer a choice — never switch silently.** On a 429/5xx/timeout/empty answer the existing retry/countdown stays; when it gives up, a card says, in plain words, that this model is busy or failed and offers: wait and retry, pick another model (opens /modelo), and use a local model when one is usable. Picking another model there changes the session model (it is the user's choice, not a silent switch).
3. **A new /modelo that a non-technical user understands at a glance.**
   - Page 1, in this order, each row one line in plain words: the current model (marked "actual"), up to 3 recent models, "Gratis y listos" (ready free models), "En tu ordenador" (local models, see goal 4), then "Más modelos…" (search over everything, paid ones included) and "Conectar otro proveedor…".
   - No ctx / $/M / ★ columns on page 1. A model is "gratis", "de pago" (with one short price hint) or "local". Models the user cannot use without a key are not on page 1; they live in "Más modelos…" marked "necesita clave".
   - The search page keeps the full detail (prices, context, score) for those who want it, fixes the count mismatch, and its empty-result hint mentions /conectar and local models.
   - "Automático" routes (`freevibe/agent`, `-fast`, `-reasoning`, `-private`, `-local`) only appear when "Equipo de modelos" is on, because they are multi-model by design. "Solo local" is never offered when no local model is usable.
   - Choosing saves the default for this project as today (`projectModels`); the confirmation line, footer, header and /roles update at once.
4. **Every local model is visible, and the unusable ones say why.**
   - Ollama: list every installed model (`/api/tags`, plus `/api/show` for capabilities and context), with its full name (no colon stripping). Usable models are selectable; models without tool support or bigger than this computer's memory are shown dimmed with the reason in words ("no sabe usar herramientas", "no cabe en la memoria: 39,5 GB y tu Mac tiene 24 GB") and cannot be picked. Ollama being ready no longer depends on `config.localModel`; picking a local model sets it.
   - Custom local servers (LM Studio, llama-server, any OpenAI-compatible local URL): treated as OpenAI-compatible, not as Ollama. Their models come from `/v1/models`; no `/api/show` call. Tool support cannot be read, so they are selectable with a one-line note that the model must support tools.
   - A typed `/modelo ollama/<name>` or `/modelo <custom>/<name>` works or says why it cannot.
   - The English error "Choose a local Ollama model with tool support." gets a Spanish/English pair and names the model.
   - /local keeps working as a shortcut to the "En tu ordenador" section.
5. **A calmer terminal.**
   - **Help and palette:** `/ayuda` and the "/" palette show about 12 basic commands. Proposed set (builder confirms names against the code): /modelo, /conectar, /modo, /nuevo, /reanudar, /deshacer, /ajustes, /uso, /privacidad, /idioma, /ayuda, /salir. Every other command still works when typed and is listed in `/ayuda todo`, grouped. The "Empezar" group is about getting started, not money.
   - **Model-related commands fold under /modelo:** /roles, /plan-uso, /esfuerzo, /advisor, /subtareas and /pensar move to an "Avanzado" part of /modelo (shown with "Equipo de modelos" on). Typed, they keep working.
   - **/modo:** page 1 shows 3 modes in one plain line each — Preguntar, Editar sin preguntar (today's auto-edit), Solo planear. Auto, Permisos completos and Aceptar todo move to "Más modos…" with their existing danger cards unchanged. The shell fine print moves to `/ayuda modo`. Shift+Tab cycles only the 3 basic modes.
   - **/ajustes:** 5 basics (Modelo, Modo, Idioma, Colores, Tope de gasto) and "Avanzado…" with the rest, where "Equipo de modelos" lives (off by default). The file path line goes.
   - **Warnings once:** the Kilo data warning shows on the trust card and on the first turn of a session that uses a provider that may keep data; not on every turn, not as a permanent footer token; always in /privacidad. The "Más seguro: /sandbox" launch line becomes plain words and shows once per session, before the first command approval.
   - **Footer:** stable `modo · modelo · /ayuda`; "Esc parar" only during a turn; memory shown in words only when it runs low; no provider ids like "kilo".
   - **Jargon:** replace or hide, on the screens a new user meets, terms like tokens, ctx, $/M, ruta, gateway, prompts, extended thinking, trial, pet., esf., "memoria 0% de 200k" (Spanish first, English kept consistent).
   - **/conectar:** 3 recommended free providers and "Ver todos…". **/uso:** only providers that are ready.
6. **Web parity where it is the same feature.** The web app's model choice follows the same single-model default, the same "Equipo de modelos" setting and the same local-model listing (same backend). The web layout is not redesigned in this release.

## Non-goals

- Removing any working feature. Hidden ≠ removed: every command, role and route stays reachable.
- Changing the arena, the judge, the gateway aliases, providers or prices.
- Running inference on the owner's Ollama in tests (it saturates the Mac). Tests use fake local servers.
- A web redesign.

## Anti-goals (a failure even if it works)

- The chosen model is silently replaced by another one while "Equipo de modelos" is off.
- A local model the user has installed is missing from /modelo without a reason.
- An existing user who customised their team (saved `roleModels`, `tierPreference` other than balanced, advisor or subtasks settings) loses it after updating. Migration: if any of those is customised, "Equipo de modelos" starts on for them, and the change is noted once.
- Screens contradicting each other about which model or mode is active.

## Constraints

- TypeScript strict, zod at boundaries, tests first (red then green), es/en copy for everything user-facing, decisions logged in `docs/decisions.md`.
- Gate: `pnpm build` (dist committed, `dist/cli.js` 100755), `pnpm check`, `pnpm e2e`, `node tests/e2e/pty-entry.mjs`, plus a real PTY walkthrough in Spanish at 100x30 and 120x40 with screenshots, and the same counts as the recon (commands shown, rows on /modelo page 1, terms) to show the improvement.
- Scratch `FREEVIBE_HOME`/`FREEVIBE_ARENA_DIR`/`TMPDIR`; never the real `~/.freevibe`, never port 4141; PTY drivers set `HISTFILE=/dev/null`. $0: Kilo's free models only.
- README.md/README.es.md come from the README kit (`freevibe-launch/readme-kit`); pt/fr/it by hand. They must describe one model by default and the new /modelo.
- The branch already holds the unreleased "Aceptar todo" mode (feat/v0.4 up to b077a847); /modo changes keep it working with its danger card.

## Approaches considered

- **A. Two releases** — models first, interface cleanup second. Lower risk per release; the owner's first complaint is fixed sooner. Not chosen.
- **B. Everything in one release (chosen by the owner).** One coherent change: the user meets the simpler terminal and the one-model behaviour at the same time. Costs: a large change touching most screens, a heavier review and gate. Mitigation: build in slices with tests per slice and one integrated PTY walkthrough at the end.
- **C. Models only.** Fixes the picker and local models but leaves the crowded interface, which was half the request. Not chosen.

## Decided by the owner

- One model for everything is the default; the team is an opt-in advanced setting.
- Approach B: one release.

## My calls (owner can override)

- Name of the setting: "Equipo de modelos" / "Model team", in /ajustes → Avanzado and in /modelo → Avanzado.
- Failure behaviour in single mode: a card with wait / another model / local, never an automatic switch.
- Routes ("Automático"…) only with the team on.
- The ~12 basic commands listed above; 3 basic modes; 5 basic settings.
- Kilo data warning: trust card + first turn per session + /privacidad.
- Migration keeps customised teams on.
- Release as v0.6.0.
- **The starting model when nobody picked one** (builder check, Q1): with the team off, a session never runs on a route. The first launch in a folder takes the best ready free model (the same ranking `startCoder()` uses today), saves it as that project's model (`projectModels`) and says so in the welcome box ("Usando X · cámbialo con /modelo"), so it does not change from launch to launch. Provider-side routers (`kilo/kilo-auto/free`, `openrouter/free`, anything `isRouterId` matches) are never the default and never on page 1 with the team off; they stay findable in "Más modelos…". When live discovery fails, the default is the first fixed (non-router) free model from the catalog; `DEFAULT_MODEL = "freevibe/agent"` is used only with the team on.
- **Saved routes after the update and /privado** (Q2): a saved route in `projectModels` (`freevibe/agent`, `-fast`, `-reasoning`, `-local`, `-private`) counts as a customised setup, so the migration turns the team on for that user, as for saved roles. `/privado` keeps its privacy promise: it stays a route (local plus cloud providers that do not keep data) and is the one allowed multi-model exception with the team off; the screens call it "Privado" and never name a single model for it. `/local` picks a concrete local model (the "En tu ordenador" section) instead of the `freevibe/agent-local` route. The web follows the same rules.
- **Headless `freevibe -p`** (Q3): it follows the same setting. With the team off and the model failing after its retries, it stops with a plain message naming the model and how to change it (`--model`, /modelo) and exits 1, like any failed run today; nothing waits for a card. `--help` and the headless JSON fixture say so.
- **Choosing another model from the failure card** (Q4): it behaves like /modelo — it becomes this project's model, and the card says so in one line ("Se queda como modelo de este proyecto; vuelve con /modelo"). One rule, so the footer, /modelo "actual" and the next launch always agree.

## Left to the builder

- Module structure, the exact copy (Spanish first), the picker's row layout within the rules above, how each multi-model tool behaves in single mode (unavailable vs uses the same model), how local-model discovery is cached and timed out, and the exact list of jargon replacements — each recorded in `docs/decisions.md`.
