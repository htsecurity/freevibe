# Start vibecoding for free, from zero

> Español: [guia-principiantes.md](guia-principiantes.md)

Vibecoding means building software by telling an AI what you want and checking what it does. This guide takes you from an empty computer to your first project, with no payment and no card.

## 1. What you need

- A computer with macOS, Windows or Linux. 8 GB of RAM is enough for cloud AI; to run AI on your own computer, more memory is better (16 GB or more).
- **Node.js 22 or newer**: download the LTS version from <https://nodejs.org> and install it like any app.
- A terminal: *Terminal* on macOS, *PowerShell* on Windows.

Check that Node is installed:

```bash
node --version
```

## 2. Start freevibe

```bash
npx freevibe
```

The first time, it explains what it does. Then:

```bash
npx freevibe setup
```

The wizard helps you:

1. Pick a local model if you have [Ollama](https://ollama.com/download) (optional).
2. Get free keys from the providers, one at a time. It opens the right page, checks the key and stores it on your computer (`~/.freevibe/keys.env`, readable only by you).

You need no key to start: Kilo's free models work without an account (200 requests per hour per connection). Each key you add gives you more free usage: the gateway moves to the next provider when one runs out, and in the app the key gives you more free models to pick from in `/model`.

Start the gateway and open the dashboard:

```bash
npx freevibe start --open
```

The dashboard (<http://127.0.0.1:4141/>) shows which providers are ready and lets you try models in the playground.

> Tip: install it to type just `freevibe`: `npm install -g freevibe`. If your terminal then says `command not found`, run `npx freevibe doctor`: it tells you the line to paste. If it says `permission denied` (for example after an older install from GitHub), run `npm install -g freevibe` once more.

## 3. Pick where you code

| If you prefer… | Use | How |
| --- | --- | --- |
| A visual editor | VS Code with the Kilo Code extension | `freevibe ide` |
| The terminal | OpenCode, Pi, Crush, Aider… | `freevibe configure <tool>` |
| Any other OpenAI-compatible app | base URL and local key | `freevibe token` |

`freevibe configure` on its own lists the tools, which ones you have installed and what it will do for each. It always shows the change before writing it and keeps a backup of the original file.

As the model, use one of these names:

- `freevibe/coder`: everyday work (writing and fixing code).
- `freevibe/reasoning`: hard problems, planning, debugging.
- `freevibe/fast`: quick answers.
- `freevibe/local`: only your computer, private and unlimited.

## 4. Your first project

```bash
mkdir my-first-app
cd my-first-app
git init
```

1. Create an `AGENTS.md` file with the project rules (see the template in [best-practices.md](best-practices.md)). Almost every agent reads it.
2. Ask for small, concrete things: "Create a web page with a contact form that validates the email", not "make me a website".
3. Review what changes and save each working step with `git commit`. If the AI breaks something, go back with `git checkout .`.
4. Ask it to add tests and run them before saying it is done.

## 5. When something does not work

| What you see | What to do |
| --- | --- |
| "Every free provider … is at its limit right now" or error 429 | You used up the free quota of the providers you have. Wait the time shown, or add another key with `freevibe setup`. |
| Error 401 in your tool | The tool is not using the local key. Run `freevibe configure <tool>` again, or copy the key from `freevibe token`. |
| The tool cannot connect | Is the gateway running? `freevibe status`; if not, `freevibe start`. |
| A key stops working | `freevibe test` checks all of them; `freevibe keys add <provider>` replaces one. |
| The local model forgets what you told it | Ollama silently cuts the context: raise `OLLAMA_CONTEXT_LENGTH` (see [best-practices.md](best-practices.md)). |
| Not sure about your computer | `freevibe doctor` checks Node, git, Ollama, memory and permissions. |

## 6. Privacy, seriously

- Some free plans use your prompts to train their models (Google AI Studio, NVIDIA, Kilo's and Requesty's free models, among others). The [catalog](catalog.md) says so provider by provider.
- Never paste passwords, keys or customer data into an AI chat.
- For private code, use `freevibe/local` (nothing leaves your computer) or providers that do not train on your data, such as Cloudflare.
- After three sessions that finish without an error, I ask once for a GitHub star. That note stays in `~/.freevibe/star-prompt.json` on your computer and I send nothing. `FREEVIBE_NO_STAR_PROMPT=1` turns it off. It also stays quiet in CI.

## 7. Ship your app for free

The [catalog](catalog.md) also lists free hosting, databases, sign-in and email, with each one's traps (for example, plans that start charging on their own past a limit).

Free plans change often. `freevibe update` downloads the latest catalog.
