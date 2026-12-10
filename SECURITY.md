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
- **The star note stays on your computer.** After three sessions of the app
  that end without an error, I ask once for a GitHub star. The counter and the
  shown flag live in `~/.freevibe/star-prompt.json`. I send nothing for that.
  `FREEVIBE_NO_STAR_PROMPT=1` turns it off, and it stays quiet in CI.

## Reporting a vulnerability

Please open a [private security advisory](https://github.com/htsecurity/freevibe/security/advisories/new)
instead of a public issue. Include the version (`freevibe --version`), your OS
and the steps to reproduce. You will get an answer within a few days.
