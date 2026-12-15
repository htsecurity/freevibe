# Security

freevibe holds your free API keys and runs a local gateway that can spend their
quotas, so it is built to stay on your machine.

## What freevibe does to protect you

- **Keys stay local.** They are stored in `~/.freevibe/keys.env` with
  permissions `0600` (folder `0700`). Environment variables override the file.
  Keys are never printed in full, never written to logs and are redacted from
  any provider error passed back to your tools.
- **Loopback only.** The gateway listens on `127.0.0.1` and refuses any other
  bind address.
- **No drive-by access.** Requests whose `Host` header is not a loopback name
  are rejected (DNS rebinding). Browser requests from other websites are
  rejected by `Origin`. There is no wildcard CORS.
- **Local token.** `/v1` and `/api` need a random token created on first run.
  Tools get it from `freevibe configure` or `freevibe token`.
- **Your files first.** `freevibe configure` backs up any config file before it
  changes it, and `--print` shows the change without writing anything.
- **One key per provider.** freevibe never rotates several accounts on the same
  provider and never reuses login tokens from other CLIs. Doing that breaks
  provider terms and can get your account banned.
- **Guardian reviews.** The default plan check requires the selected tool's first-party sign-in at startup and again before each automated review. An explicit opt-out allows the CLI's separate billing configuration. One-off opinions and proposals use a fresh, default-on check at approval. Both plans must pass before either side of a comparison receives the file. The tool can still apply plan limits and overage settings.
- **My accounts.** Direct chat launches the installed, unmodified Codex or Claude Code CLI in an empty temporary folder. Freevibe checks the login method with the tool, never reads its credential store and has no fallback provider for this chat. The selected tool handles sign-in and may send the message to its service. Plan limits and any extra usage settings still apply.
- **The star invitation stays local.** After the first successful interactive use, the web app and terminal share a single flag in `~/.freevibe/star-prompt.json`. There is no analytics event or automatic browser launch. Set `FREEVIBE_NO_STAR_PROMPT=1` to opt out. CI, piped commands, help and headless tasks do not show it.

## Plan usage in the local web app

The **Usage** page requests numeric windows through Codex App Server after a ChatGPT login check. It never submits a turn for this purpose. Claude's optional status line command is shown on request, runs only in the terminal session you launch and persists only numeric usage and reset fields. The browser does not receive authentication output. Stored Claude readings describe the last linked session in this Freevibe profile and can become outdated after a change of account.

Counters in `usage/direct-*.jsonl` contain a tool name, time, counts, an optional USD reference value and a flag for Guardian reviews or proposal comparisons. The usage views aggregate reports locally and do not read external conversation histories. The example uses simulated data. See [the Spanish guide](docs/cuentas.md) for the calculation and scope.

## Reporting a vulnerability

Please open a [private security advisory](https://github.com/htsecurity/freevibe/security/advisories/new)
instead of a public issue. Include the version (`freevibe --version`), your OS
and the steps to reproduce. You will get an answer within a few days.
