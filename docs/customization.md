# Make freevibe yours

Everything you can change in freevibe, in one page: what it does, the command that changes it, and the file where it is saved. [Versión en español](personalizacion.md).

You never have to edit a file by hand. `/settings` (also `/config`) shows every preference with its current value. The files are described here for when you want to copy your setup to another computer or see what is saved.

## Your own commands

Save a prompt you use often as a Markdown file, and it becomes a command in the terminal app.

1. Create the folder `~/.freevibe/commands/`.
2. Add a file named after the command, for example `explain.md`:

   ```markdown
   ---
   description: Explain a file step by step
   ---
   Explain $ARGUMENTS as if it were my first day programming. Go step by step.
   ```

3. In freevibe type `/explain src/app.js`. freevibe sends the text of the file as your message, with `$ARGUMENTS` replaced by what you typed after the name.

Good to know:

- The name is the file name: lowercase letters, numbers and hyphens, 32 characters at most (`fix-tests.md` becomes `/fix-tests`).
- The description is optional. Use the `description:` line shown above, or start the file with a heading (`# Explain a file`). It shows next to the command when you type `/`.
- A file without `$ARGUMENTS` gets what you typed added at the end.
- A command only ever sends a message to the AI. It cannot run a terminal command or another `/command`, and it never runs by itself.
- Your commands cannot replace a built-in one. A file named `help.md` is ignored.
- Each file can be up to 8 KB, and up to 50 files load per folder.

### Commands that come with a project

A project can bring its own commands in `<project>/.freevibe/commands/`. They work the same way, with extra care because someone else may have written them (for example in a repository you downloaded):

- They load only in a folder you have told freevibe to trust.
- The palette marks them as "Project file", and yours as "Yours".
- The first time you use one in a session, freevibe shows you the full text and asks before sending it.
- If you have a command with the same name, yours wins.

## Your rules for every project

Write how you like freevibe to work in `~/.freevibe/AGENTS.md`, in plain words:

```markdown
- Always answer in English and explain each step: I am new to programming.
- Ask before installing anything.
```

freevibe reads this file at the start of every session, in every project, before the project's own `AGENTS.md` (which `/init` writes for you). Keep it short: freevibe reads up to 4 KB of it, and less with AI models that have a small memory. Do not write keys or passwords in it. The AI cannot change this file; only you can.

## Preferences

Saved in `~/.freevibe/app.json`. Change them with the command; the key is what you will see in the file.

| What | Command | Key in app.json | Values |
| --- | --- | --- | --- |
| Permission mode at start | `/settings mode`, `--mode` | `mode` | `ask`, `auto-edit`, `auto`, `plan` |
| Model team | `/settings team on`, `/settings team off` | `modelTeam` | `false` (default), `true` |
| Reasoning effort | `/effort` | `effort` | `low`, `medium`, `high`, `max` |
| Steps the AI may take per task | `/settings steps` | `stepCap` | 1 to 200 |
| Spend cap | `/maxcost 5` | `budgetUsd` | US dollars |
| Cost of one premium request | `/settings cost` | `maxStepUsd` | 0.05 to 20 |
| Advisor model on or off | `/advisor on`, `/advisor off` | `autoAdvisor` | `true`, `false` |
| Subtasks on or off | `/subtasks on`, `/subtasks off` | `autoSubtasks` | `true`, `false` |
| Sandbox network | `/sandbox net offline` | `sandboxNetwork` | `online`, `offline` |
| Models per role | `/roles` | `roleModels` | a model per role |
| Free first or best quality | `/plan-uso` | `tierPreference` | `balanced`, `free-first`, `best-quality` |
| Interface | `/settings ui`, `--plain` | `ui` | `auto`, `rich`, `plain` |
| Local model thinking | `/think` | `thinking` | `true`, `false` |
| Local model context | `/settings context` | `localNumCtx` | tokens |
| Shell for commands | `/settings shell` | `shell` | a full path |

With the model team off (the default), one model does everything: the one you pick in `/model`. If it fails, freevibe asks you what to do instead of switching. The advisor, subtasks, models per role and the free-first or best-quality strategy are saved but only apply with the model team on (`/settings` → Advanced or `/model` → Advanced). If you had customised any of them, or saved an automatic route, before this version, the model team starts on for you and freevibe says so once.

Full permissions and Accept all are never saved: you turn them on for one session with `/mode` → More modes… (`/mode accept-all`, or start with `freevibe --accept-all`). Accept all runs every command without asking except the red ones (rm -rf, git push, publish, sudo, protected files…), on your computer only.

If you edit `app.json` by hand and freevibe does not understand a value, it tells you the file, the setting and the value. For harmless settings it uses the default and carries on. For settings that involve money or safety (spend caps, sandbox network, which models are used) it stops and asks you to fix the line, so it never guesses.

## Gateway settings

Saved in `~/.freevibe/config.json`. Most people never open it.

| What | Key | Default |
| --- | --- | --- |
| Port of the local gateway and web app | `port` | 4141 (1024 to 65535) |
| Language | `lang` | your system's (`es` or `en`); change it with `/lang` |
| Tries per request before giving up | `maxAttempts` | 5 (1 to 10) |
| Local Ollama model | `localModel` | chosen by `freevibe setup` |
| Your own APIs | `customProviders` | add them with `/connect` |
| Providers you turned off | `disabledProviders` | none |
| The local token | `token` | created for you; do not share it |

A file with only the setting you care about is fine. To change the port:

```json
{ "port": 4312 }
```

freevibe adds the rest (including the token) the next time it starts. If a name is misspelled, `freevibe doctor` and the app tell you, with the closest real name, and keep your line in the file.

## For one run only

| What | Flag | Environment variable |
| --- | --- | --- |
| Language | `--lang es` or `--lang en` | `FREEVIBE_LANG=es` |
| Model | `--model NAME` | |
| Permission mode | `--mode ask`, `auto-edit`, `auto` or `plan` | |
| Simple interface | `--plain` | `FREEVIBE_TUI=plain` |
| No colours | | `NO_COLOR=1` |
| Plain characters only | | `FREEVIBE_ASCII=1` |
| Keep freevibe's files elsewhere | | `FREEVIBE_HOME=/some/folder` |
| Skip the one-time GitHub star note | | `FREEVIBE_NO_STAR_PROMPT=1` |

## Not there yet

Hooks, MCP servers, skills and key bindings do not exist in freevibe yet. Typing `/hooks`, `/mcp` or `/memory` tells you what comes closest today. Colour themes do exist: `/theme` picks `auto`, `dark`, `light`, `high-contrast` or `none`, from the next time you open freevibe (see the [accessibility guide](accessibility.md)).
