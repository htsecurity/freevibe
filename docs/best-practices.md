# Best practices for vibecoding with free AI

> Español: [buenas-practicas.md](buenas-practicas.md)

Free and local models work well when you make their job easy. These practices come from the agents' own official docs (Cline, OpenCode, Aider, Continue, Ollama, AGENTS.md) and from what we tested with freevibe.

## 1. A short `AGENTS.md` at the project root

Codex, OpenCode, Kilo Code, Cline, Zed, GitHub Copilot and many more read it (<https://agents.md>). For small models, shorter and more concrete is better:

```markdown
# AGENTS.md

## Commands
- Install: pnpm install
- Run: pnpm dev  (http://localhost:3000)
- Check: pnpm check  (types, lint and tests)

## Project
- Next.js + TypeScript. Pages in app/, components in components/, logic in lib/.

## Rules
- One small change at a time.
- Never edit .env or commit keys or passwords.
- Run pnpm check before saying you are done.
- If you do not know something, ask instead of making it up.

## Done means
- pnpm check passes and the feature was actually tried.
```

## 2. Small tasks, plan first

- Ask for a plan with `freevibe/reasoning` and carry it out step by step with `freevibe/coder`. Many agents let you use one model to plan and another to act (Cline calls it *Plan/Act*).
- One request, one goal. "Add email validation to the form" works; "improve the website" does not.
- If the agent goes in circles, stop, summarise the problem yourself and start a new conversation: long context confuses small models.

## 3. Git is your undo button

- `git init` before you start and `git commit` every time something works.
- Review the diff before accepting big changes.
- Aider commits automatically; with other agents, commit yourself.

## 4. Tests as the definition of done

Ask the agent to write a test for everything it fixes and to run it. A free model that can check its own work makes far fewer mistakes.

## 5. Save free quota

- Every agent step (reading a file, running a command) is one request. One task can take 20 or more.
- Use `freevibe/fast` or your local model for quick questions and autocomplete, and keep the big models for the hard parts.
- Add several free keys: freevibe's gateway moves to the next provider when one runs out, so every key adds up.
- `freevibe status` shows which providers are resting and how much you used today.

## 6. Local models (Ollama): raise the context

Ollama's default context is small and it **silently cuts** whatever does not fit. Agents send long instructions, so raise it:

- **macOS (app):** `launchctl setenv OLLAMA_CONTEXT_LENGTH 32768`, then restart Ollama.
- **Linux (systemd):** `systemctl edit ollama.service`, add `Environment="OLLAMA_CONTEXT_LENGTH=32768"` under `[Service]` and restart the service.
- **Any system:** a `Modelfile` with `FROM <model>` and `PARAMETER num_ctx 32768`, then `ollama create <model>-agent -f Modelfile`.

Use 32768 with 16 GB of memory and 65536 with 32 GB or more. `ollama ps` should show *100% GPU*; if it does not, the model is too big for your machine. `freevibe doctor` recommends one for your memory.

## 7. Security and privacy

- Keys go in `.env` (with `.env` in `.gitignore`), never in code.
- Do not paste passwords, keys or personal data into the chat.
- Some free plans train on your prompts: the [catalog](catalog.md) says which. For private code use `freevibe/local`.
- Do not run commands the AI suggests without reading them, especially ones that delete files or use `sudo`.
- Do not share freevibe's local key: it only works on your computer, but it gives access to your free quotas.

## 8. When the model cannot use tools

If an agent says the model "does not support tools" or it never edits files:

- Use `freevibe/coder`: its first candidates support tool calling.
- Try an agent that edits through text instead of tools, such as Aider: it copes better with weaker models.
- In Cline, turn on *Use Compact Prompt* for local models.
