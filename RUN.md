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
