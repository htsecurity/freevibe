# Run freevibe

## First time

```bash
pnpm install
pnpm build
```

Node 22 or newer. No cloud keys are needed to try it: Kilo's free models answer without an account, and a local Ollama model is used when one is installed.

## Start

| What | Command | Where |
| --- | --- | --- |
| Terminal coding agent | `node dist/cli.js` | In a terminal, from your project folder |
| Gateway in this terminal | `node dist/cli.js serve` | API `http://127.0.0.1:4141/v1`, dashboard `http://127.0.0.1:4141/` |
| Gateway in the background | `node dist/cli.js start` | same URLs, log in `~/.freevibe/gateway.log` |
| Guided setup (keys, local model) | `node dist/cli.js setup` | interactive |
| Status | `node dist/cli.js status` | |

Use another port with `--port 4242`.

## Logins (dev only)

There are no user accounts. Tools authenticate to the local gateway with a random local token created on first run:

```bash
node dist/cli.js token
```

It prints the base URL and the `fv-local-…` key. It only works on this computer (the gateway listens on 127.0.0.1).

To keep a throwaway setup away from your real one, point `FREEVIBE_HOME` at a scratch folder:

```bash
FREEVIBE_HOME=/tmp/freevibe-dev node dist/cli.js serve --port 4199
```

## Checks

```bash
pnpm check        # typecheck + eslint + vitest
pnpm run docs     # regenerate docs/catalog.md and docs/catalogo.md from catalog/*.json
```

## Stop

`Ctrl+C` for `serve`, or:

```bash
node dist/cli.js stop
```

## Try the preview

```bash
npx github:htsecurity/freevibe
```

Install the released version from npm (what the app and the README tell users):

```bash
npm install -g freevibe
```

Or with the one-line installer (macOS and Linux, from v0.4; it needs no Node.js and installs into `~/.freevibe`, without sudo). It installs the version published on npm:

```bash
curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
```

To try `install.sh` against this checkout before a release, pack the build and point `FREEVIBE_PACKAGE` at the tarball (an absolute path to a `.tgz`), with a scratch `HOME` so your real `~/.freevibe` and startup file are not touched:

```bash
pnpm build
mkdir -p /tmp/fv-pack /tmp/fv-install-home
npm pack --pack-destination /tmp/fv-pack
HOME=/tmp/fv-install-home FREEVIBE_PACKAGE="$(ls /tmp/fv-pack/freevibe-*.tgz)" sh install.sh
/tmp/fv-install-home/.freevibe/bin/freevibe --version
```

With your own Node.js 22 or newer on PATH it downloads nothing. To see the path a computer without Node.js takes (it downloads Node.js from nodejs.org, about 50 MB), run the installer line as `env -i HOME=/tmp/fv-install-home PATH=/usr/bin:/bin FREEVIBE_PACKAGE=... sh install.sh`. `tests/install-sh.test.ts` covers the same flow inside `pnpm check`.

Releasing: after main is pushed, CI is green and the GitHub release exists, publish the same commit to npm (the owner signs in with their security key; the steps are in `docs/decisions.md`, 2026-12-10), then check that `npm view freevibe version` prints the new version. Until then `npm install -g freevibe` installs the previous release.

## Quick manual test (playground)

```bash
cd ~/proyectosfuturo/freevibe-playground
npm test                     # 4 tests, 2 fail (deliberate bug in src/math.js)
freevibe                     # this folder is already trusted
```

Inside the app, in order:

1. `/seguridad` — isolation card; on host it says "ninguno · modo host".
2. `/goal arregla el bug de average y que pasen los tests /maxcost 1` — works and stops before $1.
3. `/estadisticas` — cost, cache tokens, burn rate, per-model breakdown.
4. Ctrl+T (or `/pensamiento`) — the last thought, expanded.
5. `/model` — type `deepseek` or `gratis` to filter the live catalog with prices.
6. `/sandbox` → enter, then `/sandbox net online`, run `npm install` inside, `/sandbox diff`, `/sandbox apply`.
7. `/sandbox vm-stop` — stops the VM when done.

Warnings: in host mode any install, `git clone/push`, `curl` or web tool prints a yellow "sin sandbox" line before it runs.

## Web acceptance (manual, web spec §11 S9)

Zero cost, on this Mac. `pnpm parity:s9` lists each step until it has been run.

1. `node dist/cli.js start`, then `node dist/cli.js web`: the browser opens signed in.
2. Open a temp project with the native folder dialog; use the keyless free provider or a local Ollama.
3. Approve one file edit and one command; reload the page while a card is open (the card is still there).
4. Turn the sandbox on (real Colima), run `npm test` inside, look at the diff, apply, turn it off.
5. Run `node dist/cli.js` on the same project: it prints the "también está abierto" line, and the web refuses a second agent there.

Two-user test (F19), from a second macOS account:

1. While freevibe runs, bind `[::1]:4141` (`python3 -m http.server 4141 --bind ::1`): it is refused. Stop freevibe, bind it again, then `node dist/cli.js web` from the first account refuses to open the browser.
2. Bind `127.0.0.1:11434` with a fake Ollama: its model is not listed as local in the first account's model picker.
3. While freevibe is down, serve a page that registers a Service Worker on port 4141; start freevibe again and load the app once: the worker is gone after that navigation.
