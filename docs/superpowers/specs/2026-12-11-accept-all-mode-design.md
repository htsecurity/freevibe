# Accept all mode («Aceptar todo») — design

Approved by the owner on 2026-12-11 (the four picks below are theirs).

## Intent

Full permissions runs unasked only what its closed grammar accepts; everything else still asks. The owner
wants a mode that accepts everything instead of asking, in the spirit of Claude Code's
`--dangerously-skip-permissions`, while a few hard limits stay.

## Approaches considered

1. **A sixth mode `accept-all` (picked).** The mode is the one value the footer, the web wire, the audit
   log, the sandbox switch, session reopen and subtasks already read. Risk: every `=== "full"` check fails
   open for a new value (SavedMode `Exclude`, `hostModeAfterSandbox`, `openingModeFor`, the web consent
   check, the audit filter, the footer colour). Each gets a failing test first.
2. An `acceptAll` flag inside Full. Fail-closed lifecycle for free, but a second switch to carry through
   state, wire and audit, and it can outlive a mode change.

## Decisions

- **New mode** `accept-all`: es «Aceptar todo», en «Accept all». One step above Full.
- **Session only.** Never saved, not in the Shift+Tab cycle (from it Shift+Tab goes to Ask), not accepted
  by `--mode`; a new or resumed session opens in Ask. The saved-mode list is explicit, not an `Exclude`.
- **Host only.** Its rule lives in the host branch of the policy; the sandbox policy is untouched (no
  mode reaches the sandbox's auto-run, as `policy.ts` documents). `/modo aceptar-todo` in a sandbox session
  is refused with one line (grade auto already runs everything; supervised asks because the VM may see
  the home folder). Entering the sandbox from Accept all opens the sandbox session in Ask (in a sandbox Ask
  and Auto-edit behave alike: edits in the copy unasked, commands by the sandbox's grade); leaving goes to
  Ask.
- **What runs unasked on the host:** every command that asks today for being other, amber or compound
  (installs, network, git commit, `python -c`, scripts, paths outside the project), `web_fetch` to any
  public host, file edits (as in Full).
- **Still asks (classifier speed bumps):** every **red** command, wildcards included (`rm -rf`, `git push`,
  git that discards work, publish, sudo, mkfs, `chmod -R`, `curl | sh`, protected paths such as `.env`,
  `~/.ssh`, `~/.freevibe`, unquoted wildcards, computed commands), and commands with invisible characters.
- **Amended after review (2026-12-11, owner's design kept):** red was not enough to keep the card's
  promise, so Accept all also asks when (a) the command runs text the classifier never read as commands:
  text fed to a shell (`echo … | bash`, `bash <<< …`, `bash <(curl …)`, `source <(…)`), a computed name
  (`$(echo git) push`), git's own config or the environment (`git -c core.sshCommand=…`), a tool that runs
  shell text (`awk 'system(…)'`, `osascript -e`); (b) the shell is not one the classifier reads (zsh, fish,
  PowerShell, or a mismatch: as Full, C-BYP-1). A script interpreter's own code (`python3 -c`, `node -e`,
  `cat x.py | python3`) still runs, like a script file. The red list gained the forms it missed: more
  publish verbs (`cargo publish`, `gem push`, `docker push`, `gh release create`…), `git send-pack`,
  `subtree push`, `update-ref -d`, `reflog expire`, `worktree remove --force`, `diskutil erase*`, `pkexec`,
  osascript with administrator privileges, keychain dumps, a computed command name, and a download plus
  something that runs code in the same command in any order. A computed argument (`rm $FLAGS x`,
  `docker $(echo push)`, `git commit -m "$(cat <<EOF …)"`) is unread too, `$HOME` and `$PWD` included,
  unless the tool takes only files (cp, ls, mkdir…); the model is told to write arguments out. Publish verbs count anywhere after the tool (an option's value
  cannot hide them), and Maven goals that deploy, release, publish or push count by any name. Known limits, said on the card: a git alias
  set up first and used later, or a download run in a later step, cannot be told apart by any per-command
  check.
- **Hard limits (in the tools, unchanged):** file tools never leave the project nor touch secrets
  (confine.ts, deny.ts); `web_fetch` never reaches private or local addresses; paid models keep their
  consent and `/maxcost`; plan refuses; a lost sandbox refuses; command output is redacted.
- **Honesty:** the card says this is a speed bump, not a barrier: a script the AI writes and runs can do
  anything the user's account can; the sandbox isolates.
- **Activation:** `/modo aceptar-todo` (aliases `todo`, `accept-all`, `all`, `bypass`), the sixth `/modo`
  picker entry in red; `freevibe --accept-all` (alias `--aceptar-todo`) for the interactive app only,
  which shows the confirmation card at start (Cancel preselected; Cancel keeps the opening mode), refused
  with `-p`, `--sandbox` and `--mode`; the web Modo menu's sixth entry, always answered with
  `consent/accept-all` on the host. A confirmation is needed on the host every time (even from Full); none
  in chat-only, where no command runs.
- **Warnings:** footer `Aceptar todo` / `Accept all` in the danger colour (Full is amber); the card
  (danger tone): what runs, what still asks, what never happens, not a barrier, how to go back; `/ayuda`
  and the picker detail; the web audit log records it like Full and Auto.

## Builder's calls

- Subtasks inherit the mode (as with Full).
- No step-cap extension on the host (as Auto and Full, decision of 2026-12-07).
- A plain project task run in Accept all counts as approved for the dirty-workspace notice, as in Full.
- Prompt kind `consent/accept-all`, refusal code `host-only`.
