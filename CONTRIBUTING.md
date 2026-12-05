# Contributing

Free tiers change every month. The most useful contribution is keeping the
catalog honest.

## Update a free tier

1. Edit the right file in [`catalog/`](catalog): `providers.json` (APIs),
   `tools.json` (agents, IDEs, app builders), `services.json` (hosting, databases)
   or `local-models.json`.
2. Every number needs an official source in `sources` and today's date in
   `verifiedAt`. If you cannot find an official page, say so in the text and set
   `confidence` to `low`.
3. Write both `en` and `es` text.
4. Run `pnpm check` (it validates the whole catalog) and `pnpm run docs` to
   regenerate the tables in `docs/`.

## Code

```bash
pnpm install
pnpm check      # typecheck, lint, tests
pnpm build      # compiles to dist/ (committed, so installs from GitHub need no build)
```

Keep runtime dependencies at two (`zod`, `yaml`). Never weaken the gateway's
loopback, Host, Origin or token checks. Commit messages follow
[Conventional Commits](https://www.conventionalcommits.org).
