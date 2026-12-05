> Español: [README.es.md](README.es.md)

# freevibe

**Every free AI for coding, in one program.**

> **v0.1.0 preview.** The terminal agent and editor gateway are available. Isolated copies, change review and unattended jobs are still in development. In this preview, approved terminal commands run on your computer.

[View the dashboard screenshot](assets/freevibe-dashboard.png)

Google, Groq, NVIDIA, OpenRouter and other companies give away AI for coding for free. But each one lives on its own website, with its own account, its own limits and its own app. freevibe puts all of them in one program. Open it in your project folder and ask for what you want. It writes and fixes the code with whichever free AI is available, and moves to the next one when a free limit runs out. It always shows you which AI is answering and how much free use you have left, where the provider publishes a number.

```text
 you ─► freevibe ─► Gemini · Groq · NVIDIA · Kilo · OpenRouter
                    Cloudflare · Z.ai · Cohere · Requesty
                    Ollama (your computer)
```

- **No account needed to start.** Kilo's free models answer from the first minute.
- **More AIs, more free use.** Add free keys for Gemini, Groq, NVIDIA and others. freevibe opens the right page and checks each key, about 2 minutes each.
- **10 AI sources in one place:** Google Gemini, NVIDIA, Groq, Kilo, OpenRouter, Cloudflare, Z.ai, Cohere, Requesty and Ollama on your own computer.
- **Never stuck on a limit.** When one AI runs out or fails, the next one answers, and your work carries on.
- **Usage you can read.** For every AI: ready or resting, how much you have used, the official limit and when it resets.
- **Asks before it acts.** Nothing changes a file or runs a command that could change anything without your OK. Your keys and `.env` files are never sent to an AI.
- **Private when you need it.** Work only with the AI on your own computer: nothing leaves it.
- **Also in your editor.** The same free AIs work in VS Code, OpenCode, Codex, Cline, Continue, Aider and any app that speaks the OpenAI API, set up with one command.

## Get started

You need [Node.js 22 or newer](https://nodejs.org).

Open a terminal in your project folder and type:

```bash
npx github:htsecurity/freevibe
```

This opens the app. The first time, it asks whether it may work in this folder. Then write what you want in your own words, for example "add a contact form". Kilo answers with no account and no key. Kilo's free models may keep and use what you send, so do not use them with private data.

To get more free AIs, type `/keys` inside the app. For full privacy, install [Ollama](https://ollama.com), type `/local` to choose a model on your computer, then type `/model` and pick "local only": nothing leaves your computer.

To type just `freevibe` in any folder, install it once:

```bash
npm install -g github:htsecurity/freevibe
```

```bash
freevibe
```

## Inside the app

Commands start with `/`. The main ones:

| Command | What it does |
| --- | --- |
| `/keys` | Add free keys for more AIs: it opens the right page and checks each key |
| `/usage` | For every AI: ready or resting, how much you have used, the official limit and when it resets |
| `/model` | Choose the AI: automatic (recommended), fast, reasoning, private (your computer first; then only a cloud AI that does not train on your data), local only, or one model you pick |
| `/local` | Choose which model on your computer (Ollama) freevibe can use. For local only, pick it in `/model` |
| `/tools` | Browse the catalog of free tools and services |
| `/configure` | Set up another coding tool or editor to use the same free AIs |
| `/help` | Every command, with what it does |
| `/exit` | Close the app |

The Spanish names work too, for example `/claves` or `/uso`.

## Use the same free AIs in your editor

freevibe can also run in the background as a local gateway: one address on your computer that any app that speaks the OpenAI API can use, with the same free AIs and the same switching when a limit runs out. Start it, then let freevibe set up your tool:

```bash
freevibe start
```

```bash
freevibe configure
```

Without installing, put `npx github:htsecurity/freevibe` in place of `freevibe`. `start --open` also opens a dashboard in your browser. `configure` lists the tools it can set up; `configure <tool>` writes that tool's settings (with a preview and a backup) or shows you the exact steps. `freevibe ide` installs a free AI extension (Kilo Code, Cline or Continue) in VS Code, VSCodium and other VS Code-based editors. To add free keys without the app: `freevibe setup`.

Step by step, from zero: [Start vibecoding for free](docs/beginners-guide.md) ([en español](docs/guia-principiantes.md)) walks through this editor setup.

### Settings for any other app

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:4141/v1` |
| API key | your local key: `freevibe token` |
| Model | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` or `freevibe/local` |

| Model | For | Tries, in order |
| --- | --- | --- |
| `freevibe/coder` | everyday coding, agents | Gemini, Kimi and GLM on NVIDIA, gpt-oss on Groq, Nemotron on OpenRouter, Kilo, Cloudflare, Z.ai, Cohere, Requesty… then your local model |
| `freevibe/fast` | quick answers, autocomplete | small fast models on Groq, Gemini Flash-Lite, Gemma, Cloudflare… |
| `freevibe/reasoning` | planning, hard bugs | Nemotron Ultra, Gemini, Kimi, gpt-oss-120b… |
| `freevibe/local` | private code, offline | only your Ollama model |

You can also call one model directly with `<provider>/<model>`, for example `groq/openai/gpt-oss-120b`. The full chains are in the [catalog](docs/catalog.md#model-aliases).

### Tools it sets up

`freevibe configure` supports OpenCode, Kilo CLI, GitHub Copilot CLI, Pi, Qwen Code, Crush, Aider, goose, Zed, Hermes Agent, Continue, Mistral Vibe, OpenAI Codex CLI, VS Code with Copilot, and Cline. Any other app that speaks the OpenAI API works with the settings above.

<!-- tools-table -->

Claude Code, Grok Build (formerly Cursor), Devin Desktop (formerly Windsurf), Kiro and Antigravity cannot point their built-in agent at a custom OpenAI-compatible endpoint. In the VS Code-based ones you can still install a free extension with `freevibe ide`.

### How it decides

1. It resolves the model name to a chain of candidates (see above), skipping providers with no key or that you turned off.
2. It skips candidates that are resting after a recent failure.
3. It sends the request. On a rate limit, a quota error, a dead key, a timeout, a dropped connection or an error hidden inside a 200, it benches that model (or the whole provider, when the limit is shared or the provider is unreachable), using the provider's own reset time when it sends one, and tries the next.
4. It only falls back before the first byte reaches your tool, so a streamed answer never mixes two models. Every response says who answered in the `x-freevibe-provider` and `x-freevibe-model` headers.
5. If every candidate is at its limit, your tool gets a normal 429 with `Retry-After`.

## Commands

| Command | What it does |
| --- | --- |
| `freevibe` | Opens the app in the current folder, in a terminal window (see [Get started](#get-started)) |
| `freevibe setup` | Guided setup: local model and free keys, one provider at a time |
| `freevibe start` / `stop` | Run the gateway in the background / stop it |
| `freevibe serve` | Run the gateway in this terminal, with a live request log |
| `freevibe status` | Which providers are ready, resting after a limit, or missing a key, and today's usage |
| `freevibe configure [tool]` | Write the config of a coding agent or editor (`--print` to only show it) |
| `freevibe ide` | Install a free AI extension in VS Code, VSCodium and other VS Code-based editors |
| `freevibe keys` | List, add (`keys add <provider>`) or remove (`keys remove <provider>`) keys |
| `freevibe test` | Check every saved key (`--chat` also sends a tiny message) |
| `freevibe models` | Free models you can use now, per provider |
| `freevibe tools` | Browse the catalog of free tools and services |
| `freevibe doctor` | Check Node, git, Ollama, memory and file permissions; recommend a local model |
| `freevibe token` | Print the base URL and local key for any OpenAI-compatible tool |
| `freevibe update` | Download the latest catalog of free plans |

Every command speaks English and Spanish (`--lang en|es`, or `FREEVIBE_LANG`).

## Privacy and security

- The gateway listens on `127.0.0.1` only. It checks the `Host` header (against DNS rebinding) and the `Origin` header, and requires the local key on every API call.
- Provider keys live in `~/.freevibe/keys.env` (folder 0700, file 0600). Environment variables with the same names override it. Keys are removed from every error message.
- One official key per provider. freevibe does not rotate multiple accounts or reuse other apps' logins: that breaks the providers' terms and puts your accounts at risk.
- Some free tiers use your prompts for training (for example Google AI Studio and NVIDIA). The [catalog](docs/catalog.md) says which, per provider. Keep private code on `freevibe/local`.

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Free plans change

Free tiers in 2026 move fast: GitHub Models, Mistral, Cerebras, Hugging Face, Together, DeepSeek and others stopped being usable for free, and OVHcloud's keyless access now allows one request per model per year. Every provider, limit and model in [`catalog/`](catalog/) was checked against official pages, with the date (`verifiedAt`) and sources. No made-up numbers: where a provider publishes none, we say so. `freevibe update` downloads the latest version, and [docs/research/no-longer-free.md](docs/research/no-longer-free.md) lists what dropped out.

## More

- [Catalog: providers, tools, services, local models](docs/catalog.md) ([español](docs/catalogo.md))
- [Best practices for vibecoding with free models](docs/best-practices.md) ([español](docs/buenas-practicas.md))
- [Run and develop freevibe](RUN.md) · [Contributing](CONTRIBUTING.md) · [Design decisions](docs/decisions.md)

## License

MIT © htsecurity
