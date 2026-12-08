<p align="right"><b>English</b> | <a href="README.es.md">Español</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/hero-dark.png">
    <img src="docs/media/v0.2/hero-light.png" width="100%" alt="The freevibe logo next to its mascot, a capybara in a purple suit checking a gold watch">
  </picture>
</p>

<h3 align="center">A terminal coding agent, like Claude Code, on free AI — no account, no key, no card.</h3>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/htsecurity/freevibe?style=flat-square&labelColor=3f0043&color=7a2fd1"></a>
  <a href="https://github.com/htsecurity/freevibe"><img alt="GitHub stars" src="https://img.shields.io/github/stars/htsecurity/freevibe?style=flat-square&logo=github&label=stars&labelColor=3f0043&color=7a2fd1"></a>
  <a href="https://github.com/htsecurity/freevibe/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/htsecurity/freevibe?include_prereleases&style=flat-square&label=release&labelColor=3f0043&color=7a2fd1"></a>
  <a href="https://www.npmjs.com/package/freevibe"><img alt="npm version" src="https://img.shields.io/npm/v/freevibe?style=flat-square&label=npm&labelColor=3f0043&color=7a2fd1"></a>
  <br>
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2022-7a2fd1?style=flat-square&labelColor=3f0043">
  <a href="https://youtu.be/KeApv_OvuEQ"><img alt="Video tutorial on YouTube (3:58)" src="https://img.shields.io/badge/tutorial-3%3A58-7a2fd1?style=flat-square&labelColor=3f0043&logo=youtube&logoColor=white"></a>
</p>

<p align="center"><a href="#what-you-get">What you get</a> · <a href="#quick-start">Quick start</a> · <a href="#watch-the-tutorial">Video</a> · <a href="#see-it">Screenshots</a> · <a href="#support-the-project">Support</a></p>

```bash
npx freevibe
```

Needs [Node.js 22 or newer](https://nodejs.org). That opens the terminal app in the current folder. For the latest commit on main, run `npx github:htsecurity/freevibe`.

## What you get

- A terminal coding agent that reads your project, edits files, and runs commands. Edits and commands wait for your OK unless you pick a faster mode: five modes, from plan-only to full permissions.
- Free models first. Kilo answers with no key. When one free model hits its limit, the next one answers, and the reply says which.
- Paid models only when you choose them. `/maxcost` is a hard cap. Free models do not count toward it.
- One local address for your editor: `freevibe start`, then `freevibe configure`. `freevibe start --open` opens the local dashboard.
- Model calls can stay on your computer with Ollama (`/local`). `/sandbox` runs the agent in a VM (Apple silicon Mac with Colima).

<p align="center">
  <a href="docs/media/v0.2/demo-en.svg"><img src="docs/media/v0.2/demo-en.svg" width="100%" alt="Terminal recording: freevibe opens with its pixel capybara, is asked to fix a wrong invoice total, reads the code, runs the failing tests, asks before changing one line, and the tests pass, all on a free model"></a>
  <br><sub>A real session on a free Kilo model, with no account. Pauses shortened ×3. Tap to open full size.</sub>
</p>

> [!NOTE]
> **v0.2.0 preview.** Commands you approve run on your computer unless you use the sandbox (Apple silicon Mac with Colima).

## What's new in v0.2

<table>
<tr>
<td valign="top" width="50%"><b>A real coding agent</b><br>It reads your project, edits files and runs commands, each behind an approval card. Five modes, from <i>plan only</i> to <i>full permissions</i>.</td>
<td valign="top" width="50%"><b>Every model, with today's prices</b><br><code>/model</code> lists free, cheap and premium models with live prices. <code>/plan-uso</code> picks one per role within your budget.</td>
</tr>
<tr>
<td valign="top"><b>Premium models for less</b><br>Prompt caching, a context window sized by cost, and a pause every $5 unless you set <code>/maxcost</code>.</td>
<td valign="top"><b>Safe by default</b><br><code>web_fetch</code> asks per site, git asks first even in Full mode, and <code>/sandbox</code> runs the agent in a VM away from your files.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Full release notes</a></p>

## Why freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Free from the first minute</b><br>Kilo's free models answer with no account and no key.</td>
<td valign="top" width="50%"><img src="docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>Never stuck on a limit</b><br>When one free AI runs out, the next one answers, and you see which.</td>
</tr>
<tr>
<td valign="top"><img src="docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Asks before it acts</b><br>File edits and commands wait for your OK unless you choose a faster mode.</td>
<td valign="top"><img src="docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Spending you can cap</b><br><code>/maxcost 20</code> stops before $20. Free models never count.</td>
</tr>
<tr>
<td valign="top"><img src="docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Private when you need it</b><br>Keep model calls on your computer with Ollama.</td>
<td valign="top"><img src="docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>Also in your editor</b><br>One local address for VS Code, Cline, Continue, Aider, OpenCode and more.</td>
</tr>
</table>

### On your own, or with freevibe

| | On your own | With freevibe |
| --- | --- | --- |
| Accounts | A website and an app per provider | One program. `/connect` opens each key page and checks the key |
| A free limit runs out | You switch by hand | The next AI answers |
| Which AI answered | Depends on the app | Shown on every answer |
| Spending | One dashboard per provider | `/maxcost` cap and `/stats` per model |
| Private code | Up to you | `/local` with Ollama |
| Your editor | Configure each tool | `freevibe configure` |


## Watch the tutorial

https://github.com/user-attachments/assets/823e9dc4-e649-4e4f-8a15-68e099f1527d

<sub>This clip runs 1:00, sound on.</sub>

<a href="https://youtu.be/KeApv_OvuEQ">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/video/youtube-card-dark-en.png">
    <img src="docs/media/v0.2/video/youtube-card-light-en.png" width="100%" alt="YouTube thumbnail of the full freevibe tutorial (3:58, 7 chapters, English voice-over). Opens the video on YouTube.">
  </picture>
</a>

<sub>Chapters: <a href="https://youtu.be/KeApv_OvuEQ?t=15">0:15&nbsp;Install</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=43">0:43&nbsp;Your&nbsp;first&nbsp;app</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=102">1:42&nbsp;Pick&nbsp;your&nbsp;AI</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=141">2:21&nbsp;Work&nbsp;safely</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=167">2:47&nbsp;Cost</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=182">3:02&nbsp;In&nbsp;the&nbsp;browser</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=208">3:28&nbsp;In&nbsp;your&nbsp;editor</a> · <a href="https://youtu.be/wOt-kT0huo8">Spanish&nbsp;version</a> · MP4 on the <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">v0.2.0&nbsp;release&nbsp;page</a></sub>

## Quick start

You need [Node.js 22 or newer](https://nodejs.org).

New to the terminal? The [4-minute tutorial](#watch-the-tutorial) shows each step, from install to your first app.

1. Open a terminal in your project folder and run:
   ```bash
   npx freevibe
   ```
   For the latest commit on main, run `npx github:htsecurity/freevibe`.
2. The first time, pick your language and let freevibe work in this folder.
3. Type what you want in your own words, for example `add a contact form`.
4. For more free AIs, type `/connect`. freevibe opens the key page, checks the key and saves it.

> [!WARNING]
> Kilo's free models may keep and use what you send. For private code, see [Privacy and the sandbox](#privacy-and-the-sandbox).

<details>
<summary>Install it once and type just <code>freevibe</code></summary>

```bash
npm install -g freevibe
```

</details>

<details>
<summary>Keep model calls on your computer (Ollama)</summary>

Install [Ollama](https://ollama.com), type `/local` to pick a model, then `/privacy` → **Use Ollama only**. Web search and web pages still use the internet.

</details>

## See it

<table>
<tr><th width="50%">Start</th><th width="50%">Pick any model, with today's prices</th></tr>
<tr><td width="50%"><a href="docs/media/v0.2/term/welcome-en.svg"><img width="100%" src="docs/media/v0.2/term/welcome-en.svg" alt="The welcome card with the pixel capybara, the folder, the free model and the mode"></a></td><td width="50%"><a href="docs/media/v0.2/term/models-en.svg"><img width="100%" src="docs/media/v0.2/term/models-en.svg" alt="The /model picker with free, cheap and premium models, their prices and scores"></a></td></tr>
<tr><th>Is this session isolated? <code>/security</code></th><th>The web dashboard</th></tr>
<tr><td><a href="docs/media/v0.2/term/security-en.svg"><img width="100%" src="docs/media/v0.2/term/security-en.svg" alt="The /security card: host mode, what can leave the computer, and how to use the sandbox"></a></td><td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/web/chat-dark-en.webp"><img width="100%" src="docs/media/v0.2/web/chat-light-en.webp" alt="The local web dashboard answering a question and showing which provider answered"></picture></td></tr>
</table>

## Free models, and what happens when one runs out

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/diagram/fallback-dark.png"><img src="docs/media/v0.2/diagram/fallback-light.png" width="640" alt="A staircase of free models: the first one is resting after a rate limit, so the next one answers and the reply says which provider it was"></picture></p>

freevibe starts on free models and stays there unless you choose otherwise. When one hits its limit, it rests and the next one in line answers; freevibe asks before it switches to a paid model.

10 free sources, checked against each provider's official pages (verified 2026-12-04):

| Provider | Key | Card | Trains on what you send (free tier) |
| --- | --- | --- | --- |
| **Gemini** | [free key](https://aistudio.google.com/apikey) | no | yes |
| **NVIDIA** | [free key](https://build.nvidia.com) | no | yes |
| **Groq** | [free key](https://console.groq.com/keys) | no | unknown |
| **Kilo** | not needed | no | yes |
| **OpenRouter** | [free key](https://openrouter.ai/settings/keys) | no | you can opt out |
| **Cloudflare** | [free key](https://dash.cloudflare.com/profile/api-tokens) | no | no |
| **Z.ai** | [free key](https://z.ai/manage-apikey/apikey-list) | unknown | unknown |
| **Cohere** | [free key](https://dashboard.cohere.com/api-keys) | no | unknown |
| **Requesty** | [free key](https://app.requesty.ai) | unknown | yes |
| **Ollama** | on your computer | no | no |

With an [OpenRouter](https://openrouter.ai) key, one key also reaches paid models such as Claude, GPT and Gemini, with live prices. Any other OpenAI-compatible server connects with `/connect` → custom API.

## Use it from your editor

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/diagram/gateway-dark.png"><img src="docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Editors and coding agents connect to one local address, 127.0.0.1:4141, which routes each request to free AI providers or your local Ollama"></picture></p>

freevibe can also run in the background as a local gateway: one address on your computer for any app that speaks the OpenAI API, with the same free AIs and the same switching when a limit runs out.

```bash
freevibe start
freevibe configure
```

`freevibe configure` sets up 15 tools: OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline and Continue. `freevibe start --open` also opens the dashboard in your browser.

<details>
<summary>Settings for any other app</summary>

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:4141/v1` |
| API key | your local key: `freevibe token` |
| Model | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` or `freevibe/local` |

| Model | For | Tries, in order |
| --- | --- | --- |
| `freevibe/coder` | Best free coding models first, then the next free provider when one runs out. Use this for agents and chat. | Gemini, NVIDIA, Groq, OpenRouter, Kilo and more |
| `freevibe/fast` | Quick answers and autocomplete: small, fast free models. | Groq, Gemini, Cloudflare, NVIDIA, OpenRouter and more |
| `freevibe/reasoning` | Hard problems, planning and debugging: big models that think before answering. Slower. | NVIDIA, Gemini, Groq, OpenRouter, Kilo and more |
| `freevibe/local` | Only your own computer (Ollama). Private, offline and unlimited. | Ollama |

</details>

<details>
<summary>How it decides</summary>

1. It resolves the model name to a chain of candidates, skipping providers with no key or that you turned off.
2. It skips candidates that are resting after a recent failure.
3. On a rate limit, a quota error, a dead key, a timeout or a dropped connection, it benches that model (or the whole provider, when the limit is shared) and tries the next.
4. It only falls back before the first byte reaches your tool, so a streamed answer never mixes two models. Every response says who answered in the `x-freevibe-provider` and `x-freevibe-model` headers.
5. If every candidate is at its limit, your tool gets a normal 429 with `Retry-After`.

</details>

## Privacy and the sandbox

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/v0.2/diagram/privacy-dark-en.png"><img src="docs/media/v0.2/diagram/privacy-light-en.png" width="640" alt="What stays on your computer, what runs in the sandbox VM, and which cloud AIs may train on what you send"></picture></p>

<sub>Dots: filled = trains on what you send, half = you can opt out, ring = does not train, ? = not confirmed.</sub>

- `.env` files, keys and `.git` are protected from the file tools. **A command you approve runs with your account and is not isolated**: use the sandbox for that.
- Keys live in `~/.freevibe/keys.env` (0600). The gateway listens on `127.0.0.1` only.
- `/privacy` shows what each provider does with your data and how to opt out.

```bash
freevibe -p "Fix the build error and verify the result" --sandbox
```

> [!TIP]
> `/sandbox diff` shows what changed in the copy. `/sandbox apply` brings it back to your project.

## Know what you spend

<p align="center"><a href="docs/media/v0.2/cost-en.svg"><img src="docs/media/v0.2/cost-en.svg" width="100%" alt="The /plan-uso card with one model per role and its expected cost, above the /stats budget bar and per-model breakdown"></a></p>

`/plan-uso all afternoon, best results, under $20` picks a model for each role and sets the cap when you apply it. `/maxcost 20` is a hard cap. `/stats` shows cost, tokens and speed per model.

## Commands

<details><summary>Inside the app (Spanish and English names both work)</summary>

| English | Spanish | What it does |
| --- | --- | --- |
| `/connect` | `/conectar` | Connect any AI API (Anthropic, OpenAI, Gemini, Groq, custom...) |
| `/model` | `/modelo` | Switch the primary model or automatic route |
| `/plan-uso` | `/plan-uso` | Custom AI plan for your style & budget (e.g. /plan-uso best quality < $20) |
| `/roles` | `/roles` | Assign models by role (architect, coder, advisor, subtasks) |
| `/maxcost` | `/maxcost` | Hard USD ceiling for this session; requests stop at it |
| `/stats` | `/estadisticas` | Session stats: cost, budget bar, tokens, speed, savings & breakdown |
| `/usage` | `/uso` | Quotas, limits & reset times per provider |
| `/mode` | `/modo` | Permission mode: Ask, Auto-edit, Auto, Plan or Full permissions (⇧Tab) |
| `/continue` | `/continuar` | Continue the last session of this project |
| `/undo` | `/deshacer` | Restore files edited in the last turn |
| `/security` | `/seguridad` | Is this session isolated? What can leave the computer |
| `/privacy` | `/privacidad` | What each provider does with your data, and how to opt out |
| `/local` | `/local` | Use a private Ollama model on your computer |
| `/sandbox` | `/sandbox` | Persistent sandbox VM (enter, rerun, exec, net, diff, apply) |
| `/help` | `/ayuda` | Show commands (/help <cmd> for details) |

Type `/` to see them all, and `/help all` for the full list. Press Enter to queue a message while the AI answers, Esc to interrupt.

</details>

<details><summary>From your shell</summary>

| Command | What it does |
| --- | --- |
| `freevibe app` | Open the terminal app |
| `freevibe setup` | Set up free AI providers step by step |
| `freevibe connect` | Connect any built-in or custom OpenAI/Anthropic API |
| `freevibe start` | Start the gateway in the background |
| `freevibe stop` | Stop the background gateway |
| `freevibe status` | Show which free providers are ready and today's usage |
| `freevibe serve` | Run the local gateway in this terminal (Ctrl+C stops it) |
| `freevibe configure` | Write the config for an IDE or coding agent |
| `freevibe ide` | Set up VS Code or VSCodium with free AI |
| `freevibe keys` | List, add or remove provider keys |
| `freevibe test` | Check that every saved key works |
| `freevibe models` | List the free models you can use right now |
| `freevibe tools` | Browse the catalog of free tools |
| `freevibe doctor` | Check your computer is ready to vibecode |
| `freevibe token` | Print the base URL and API key for any OpenAI-compatible tool |
| `freevibe update` | Download the latest free-tier catalog |

`freevibe` alone opens the app; `-c` continues the last session and `-p "task"` runs one task without the interface. Every command speaks English and Spanish (`--lang en|es`).

</details>

## FAQ

<details><summary>Is it really free?</summary>

Kilo's free models answer with no account and no key. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai and Requesty give free keys, most without a card (see the table above). `/usage` shows each provider's limit and when it resets. Paid models are only used when you choose them, and `/maxcost` caps the spend.

</details>

<details><summary>What happens to my code?</summary>

It goes to the AI that answers. Some free tiers keep and use what you send (Gemini, NVIDIA, Kilo and Requesty say so); Cloudflare says it does not; OpenRouter lets you opt out. `/privacy` shows each one. `.env` files, keys and `.git` are protected from the file tools, but a command you approve is not isolated: use the sandbox. To keep model calls on your computer, use `/local` with Ollama.

</details>

<details><summary>Does it work on Windows and Linux?</summary>

macOS, Linux and Windows: yes. CI runs the full test suite on all three with Node 22 and 24 on every change, and current main passes. Windows support is the newest, so if something misbehaves there, please open an issue. The sandbox needs an Apple silicon Mac with Colima.

</details>

<details><summary>Can Claude Code or Cursor use it?</summary>

Claude Code, Grok Build (formerly Cursor), Devin Desktop (formerly Windsurf), Kiro and Antigravity cannot point their built-in agent at a custom OpenAI-compatible address. In the VS Code-based ones you can still install a free AI extension with `freevibe ide`.

</details>

<details><summary>Can I use my own API?</summary>

Type `/connect` and choose a custom API: enter any OpenAI- or Anthropic-compatible address.

</details>

<details><summary>Is freevibe part of Kilo, OpenRouter or Google?</summary>

No. freevibe is independent. It uses each provider's official API with one key per provider, and never rotates accounts or reuses other apps' logins.

</details>

<details><summary>How do I stop or remove it?</summary>

`freevibe stop` stops the background gateway. `npm uninstall -g freevibe` removes a global install. Your settings and keys live in `~/.freevibe`.

</details>

## Support the project

freevibe is free to run. If it helps you, [star the repo](https://github.com/htsecurity/freevibe) so other people can find it. Questions and ideas go in [Discussions](https://github.com/htsecurity/freevibe/discussions); I read them. I post updates on [X @htsecuritydev](https://x.com/htsecuritydev).

### Coming in v0.3

v0.3 brings the full web app: the same agent in your browser, with folders, modes, the model picker, providers and the sandbox. Until then, `freevibe start --open` opens the local dashboard shown above.

## More

[Catalog](docs/catalog.md) | [Best practices](docs/best-practices.md) | [Beginner's guide](docs/beginners-guide.md) | [Run and develop](RUN.md) | [Contributing](CONTRIBUTING.md) | [Security](SECURITY.md)

MIT © htsecurity

<p align="center"><img src="docs/media/v0.2/mascot-240.png" width="120" alt="The freevibe capybara in its purple suit, checking its gold watch"></p>
