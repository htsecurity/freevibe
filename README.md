<p align="right"><b>English</b> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.es.md">Español</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.pt.md">Português</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.fr.md">Français</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.it.md">Italiano</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-dark.svg">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-light.svg" width="100%" alt="freevibe">
  </picture>
</p>

<h3 align="center">Open a folder. Tell your agent what to build.</h3>
<p align="center">Work with Claude Code, Codex, Gemini through Google Antigravity or Grok Build. See which files change, check the tests and decide what to keep.</p>

<p align="center">
  <strong><a href="https://htsecurity.github.io/freevibe/en.html#descarga">Download for Mac or Windows</a></strong> · <a href="https://htsecurity.github.io/freevibe/en.html#historia">Watch FreeVibe in action</a> · <a href="https://htsecurity.github.io/freevibe/en.html#demo">Try the booking demo</a> · <a href="https://htsecurity.github.io/freevibe/guide.html">Desktop guide</a> · <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.7.2">v0.7.2</a>
</p>

<p align="center"><a href="https://htsecurity.github.io/freevibe/en.html#chat"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/chat-071.png" width="100%" alt="FreeVibe reads the project, shows a failed test and edits a file. The editor offers Send now and Queue."></a><br>
<sub><a href="https://htsecurity.github.io/freevibe/en.html#chat">Watch a task unfold</a> · Demo with a simulated client · 17 seconds · In Spanish</sub></p>

<p align="center"><a href="#install">Install</a> | <a href="#quick-start">Quick start</a> | <a href="#watch-the-tutorial">Video</a> | <a href="#whats-new-in-v06">What's new</a> | <a href="#see-it">Screenshots</a>&nbsp;|&#8288;&nbsp;<a href="#faq">FAQ</a></p>

## FreeVibe 0.7.2 · Desktop

**Arena** · Compare two to six models and vote before you see their names. Use **Premium** for high-end API models. Under **My accounts**, choose models available in your signed-in Claude Code and Codex clients with local tools enabled. You can mix both sources. Check plan usage and API charges before starting.

For a first project, open <b>Templates without an account</b> and try a booking page offline. For your own project, choose a folder you trust and connect an agent. Supported subscriptions use your plan quota. APIs may charge separately.

**What changed** · Paste screenshots, mention a project file with <code>@</code> and follow real activity in the chat. Switch to <b>Simple</b> in Settings → General. On compatible Grok Build sessions, <b>Send now</b> can update the running task. Enter queues the next message.

**[macOS · Apple Silicon](https://htsecurity.github.io/freevibe/en.html#mac)** &nbsp; · &nbsp; **[Windows · x64](https://htsecurity.github.io/freevibe/en.html#win)** &nbsp; · &nbsp; [SHA-256](https://htsecurity.github.io/freevibe/SHA256SUMS)

The Apple Silicon DMG is ad hoc signed and not notarized. The Windows x64 installer is unsigned. If your system blocks either download, keep its protections on.

<p align="center">⭐ <a href="https://github.com/htsecurity/freevibe">Star freevibe on GitHub</a> if you like it</p>

## Install

**Command line · Node.js 22+**

Install the same release directly from GitHub. The desktop app needs none of these commands.

```bash
npm install -g https://github.com/htsecurity/freevibe/releases/download/v0.7.2/freevibe-0.7.2.tgz
```

> Other CLI installation options use the version published on npm, which may be older.

**macOS and Linux:** paste one line. It needs no Node.js, no `sudo` and no password.

```bash
curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
```

**Windows, or you already have [Node.js 22 or newer](https://nodejs.org):**

```bash
npm install -g freevibe
```

Then open a new terminal and type `freevibe`. To try it without installing, run `npx freevibe`.

<details>
<summary>Never used a terminal?</summary>

1. On a Mac, press Cmd+Space, type `Terminal` and press Enter. A window opens where you can type.
2. Copy the first line above (the one that starts with `curl`), paste it into that window and press Enter.
3. Wait until it says freevibe is installed. Open a new Terminal window, type `freevibe` and press Enter.

If you start it with `npx freevibe` instead, npm may ask `Ok to proceed? (y)` the first time. Type `y` and press Enter.

</details>

<details>
<summary>What the installer does, how to update and how to uninstall</summary>

- **What it does.** Everything goes into the `.freevibe` folder in your home folder. If your computer has no Node.js 22 or newer, the installer downloads the official one from nodejs.org (about 50 MB, checksum verified) for freevibe only. A Node.js of your own is never changed.
- **Update.** Run the same line again, or `npm install -g freevibe` again if you installed it with npm. freevibe tells you when a newer version is out and which of the two to use. It never updates itself. Running the line again also updates freevibe's own Node.js when it is older; if the download fails, the old one stays and keeps working.
- **Uninstall after the installer.** Delete `~/.freevibe/bin`, `~/.freevibe/pkg` and `~/.freevibe/runtime`, then delete the `# freevibe` line and the line under it in your shell's startup file (for example `~/.zshrc`).
- **Uninstall after npm.** Run `npm uninstall -g freevibe`.
- Your settings and keys are the other files in `~/.freevibe`. Delete that folder too only if you want them gone.

</details>

<p align="center">
  <a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg" width="100%" alt="Terminal recording: freevibe opens with its pixel capybara, is asked to fix a wrong invoice total, reads the code, runs the failing tests, asks before changing one line, and the tests pass, all on a free model"></a>
  <br><sub>A real session on a free Kilo model, with no account. Pauses shortened ×8. Tap to open full size.</sub>
</p>

> [!NOTE]
> **v0.6 preview.** Commands you approve run on your computer unless you use the sandbox (Apple silicon Mac with Colima).

## What's new in v0.6

- **One model for everything, by default.** The first time you open a folder, freevibe takes the best free model that is ready, uses it for all the work and says which on the welcome screen. `/model` changes it, and the one you pick stays as that project's model.
- **A new `/model`.** One screen, one plain line per model: your current one, recent ones, *Free and ready* and *On your computer*, then *More models…* (every model, with live prices), *Connect another provider…* and *Advanced…*. Each model says "free", "paid" or "local", once.
- **Your local models, and why one cannot be used.** `/model` lists every Ollama model by its full name, and the ones that cannot use tools or do not fit in memory say why. LM Studio, llama-server or any OpenAI-compatible local server shows up in the same list.
- **It asks before it changes the model.** When the model is still busy or failing after its retries, a card lets you retry, pick another model or use one on your computer. It never switches by itself. With `-p` it names the model, says how to change it and exits 1.
- **Three basic modes.** `/mode` shows *Ask*, *Edit without asking* and *Plan only*, and Shift+Tab cycles those three. *Auto*, *Full permissions* and the new *Accept all* are under *More modes…*; the last two ask you to confirm first.
- **New *Accept all* mode.** On your computer and for this session only, the AI runs any command that is not red (installs, network, `git commit`, scripts) without asking. It still asks for red ones such as `rm -rf`, `git push` or `sudo`, and paid models still ask first. Turn it on with `/mode accept-all` or `freevibe --accept-all`, always after a red warning card. It is a speed bump, not a barrier: to really isolate the AI, use the sandbox.
- **Twelve basic commands and a calmer screen.** The `/` palette and `/help` show twelve; every other command still works when typed and is listed in `/help all`. `/settings` opens on five basics, and the status line always reads `mode · model · /help`.
- **Model team, if you want it.** Roles, the automatic routes and switching to the next model when one runs out are still there: turn on **Model team** in `/settings` → Advanced. If you had customised your team, it stays on after the update and freevibe says so once.
- **The web app keeps up**, with the same one-model default, the same Model team setting and the same list of local models.

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases">Release notes for every version</a></p>

<details>
<summary>New in v0.5</summary>

- **The same task, several models.** `freevibe arena "task"` gives one task to up to 6 models at once. Each one works in its own copy of your folder in `~/freevibe-arena`, so your project never changes. Without `--models` it picks up to 3 from different providers, free ones first, and at least 2 when 2 free ones can race.
- **Each model's cost, live.** A board shows what each one spends, its tokens and what it is doing. Paid models ask before they start, and `--max-cost` (default $1) caps the whole race.
- **Results side by side.** The ranking puts the ones that finished first, then the ones that pass your `--check` command, then the cheapest and the fastest. `freevibe arena open <run> [lane]` previews what each one built in your browser, read-only and isolated.
- **An AI judge.** `freevibe arena judge <run> [model]`, or `--judge auto` on a race, reads each result's code without knowing which model wrote it, picks the best, says why, and says what each other one gets wrong. It has its own cost cap: `--max-cost` (default $0.25; `--judge-max-cost` on a race).
- **Your vote and your history.** `freevibe arena vote <run> <lane>` picks the winner, and `freevibe arena history` shows past races and your leaderboard per model. The judge's pick is kept apart from your votes.
- **An Arena page in the web app**, with the same live race, the results, a preview of each site, the judge and the history.

</details>

<details>
<summary>New in v0.4</summary>

- **Install with one line.** A new [installer](#install) for macOS and Linux that needs no Node.js. On a Node.js that is too old, freevibe now says so in plain words and shows the line to paste.
- **Start with the task.** `freevibe "add a contact form"` opens the app and starts on it. In a script, `freevibe -p "task" --trust` also works in a folder freevibe has never opened.
- **Themes, and a real plain mode.** `/theme` switches between dark, light, high contrast and no colours. `freevibe --plain` is made for screen readers: nothing is redrawn and menus are numbered lists. See the [accessibility guide](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md).
- **Your own commands and rules.** A Markdown file in `~/.freevibe/commands/` becomes a slash command of yours, and `~/.freevibe/AGENTS.md` holds your rules for every project. See [Make freevibe yours](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md).
- **`/settings` shows what is set.** Every preference comes with its current value.
- **Menus that fit small terminals.** A menu taller than your window scrolls and tells you how many rows are hidden.
- **Helpers in `-p` too.** With Model team and `/advisor` and `/subtasks` switched on, a `-p` run can use them (not with `--max-requests`, so that cap counts every request). A session that only used free models shows $0.00 in `/stats`.
- **One language per screen.** English screens show English command names and Spanish screens show Spanish ones. The old names still work. `freevibe help <command>` explains each option with examples.
- **A more accessible web app.** Screen readers hear "Working" and "Finished" once instead of a timer, boxes and buttons have borders you can see, and Settings fits a 320 px phone.
- **A notice when a new version is out.** freevibe tells you and shows the command to update. For this it asks `registry.npmjs.org` which version is the latest, at most once a day, and sends nothing about you. Turn it off with `FREEVIBE_NO_UPDATE_CHECK=1`.

</details>

<details>
<summary>New in v0.3</summary>

<table>
<tr>
<td valign="top" width="50%"><b>The agent in your browser</b><br><code>freevibe web</code> opens a local app: your projects, the same approval cards, and Mode, Effort, Model and where it runs, always in view. It fits a phone screen too.</td>
<td valign="top" width="50%"><b>Review the sandbox before it lands</b><br>See what changed in the isolated copy, file by file, before it goes into your project. Files a git hook or a config can run come flagged and unticked.</td>
</tr>
<tr>
<td valign="top"><b>Type just <code>freevibe</code></b><br>Install it with <code>npm install -g freevibe</code>. If your terminal then says <i>command not found</i>, <code>npx freevibe doctor</code> gives you the exact line to paste.</td>
<td valign="top"><b>Your keys stay yours</b><br>The web app listens only on this computer (127.0.0.1 and ::1) and keeps your keys on your computer. A key split by invisible characters or glued to another is hidden whole in command output.</td>
</tr>
</table>

</details>

<details>
<summary>New in v0.2</summary>

<table>
<tr>
<td valign="top" width="50%"><b>A real coding agent</b><br>It reads your project, edits files and runs commands, each behind an approval card. Permission modes, from <i>plan only</i> to <i>full permissions</i>.</td>
<td valign="top" width="50%"><b>Every model, with today's prices</b><br><code>/model</code> shows your model first, then the free ones that already work and the ones on your computer; <i>More models…</i> has them all, with live prices. <code>/plan</code> picks one per role within your budget and turns on Model team.</td>
</tr>
<tr>
<td valign="top"><b>Premium models for less</b><br>Prompt caching, a context window sized by cost, and a pause every $5 unless you set <code>/maxcost</code>.</td>
<td valign="top"><b>Safe by default</b><br><code>web_fetch</code> asks per site, git asks first even in Full mode, and <code>/sandbox</code> runs the agent in a VM away from your files.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Full release notes</a></p>

</details>

## Why freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Free from the first minute</b><br>Kilo's free models answer with no account and no key.</td>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>One model, and you decide</b><br>One model does everything. If it runs out, freevibe tells you and you choose: wait, another model or one on your computer.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Asks before it acts</b><br>File edits and commands wait for your OK unless you choose a faster mode.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Spending you can cap</b><br><code>/maxcost 20</code> stops before $20. Free models never count.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Private when you need it</b><br>Keep model calls on your computer with Ollama.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>Also in your editor</b><br>One local address for VS Code, Cline, Continue, Aider, OpenCode and more.</td>
</tr>
</table>

### On your own, or with freevibe

| | On your own | With freevibe |
| --- | --- | --- |
| Accounts | A website and an app per provider | One program. `/connect` gives you the link to each key page and checks the key |
| A free limit runs out | You switch by hand | It tells you and you pick another model; with Model team the next one answers |
| Which AI answered | Depends on the app | Shown on every answer |
| Spending | One dashboard per provider | `/maxcost` cap and `/stats` per model |
| Private code | Up to you | `/local` with Ollama |
| Your editor | Configure each tool | `freevibe configure` |


## Watch the tutorial

<a href="https://youtu.be/vQvg_Nw3i9c">
  <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/arena-card-en.webp" width="100%" alt="YouTube thumbnail of the freevibe arena ad (1:19): four AIs, one task, who wins? Opens the video on YouTube.">
</a>

<sub>The freevibe arena ad, 1:19, sound on: four AI models get the same task, you watch what each one costs as it works, and an AI judge reads the code and picks the best. Full-quality MP4 on the <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.5.0">v0.5.0&nbsp;release&nbsp;page</a> · <a href="https://youtu.be/Yo1Mlb0lBrk">Spanish&nbsp;version</a> · <a href="https://youtu.be/1zPMbdu6cRk">v0.3&nbsp;promo</a></sub>

https://github.com/user-attachments/assets/823e9dc4-e649-4e4f-8a15-68e099f1527d

<sub>This clip runs 1:00, sound on.</sub>

<a href="https://youtu.be/KeApv_OvuEQ">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-dark-en.png">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-light-en.png" width="100%" alt="YouTube thumbnail of the full freevibe tutorial (3:58, 7 chapters, English voice-over). Opens the video on YouTube.">
  </picture>
</a>

<sub>Chapters: <a href="https://youtu.be/KeApv_OvuEQ?t=15">0:15&nbsp;Install</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=43">0:43&nbsp;Your&nbsp;first&nbsp;app</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=102">1:42&nbsp;Pick&nbsp;your&nbsp;AI</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=141">2:21&nbsp;Work&nbsp;safely</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=167">2:47&nbsp;Cost</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=182">3:02&nbsp;In&nbsp;the&nbsp;browser</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=208">3:28&nbsp;In&nbsp;your&nbsp;editor</a> · <a href="https://youtu.be/wOt-kT0huo8">Spanish&nbsp;version</a> · MP4 on the <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">v0.2.0&nbsp;release&nbsp;page</a></sub>

<sub>Real example: <a href="https://youtu.be/6awlkdtrnnU">installing AbueloOS by asking freevibe</a>, in Spanish, made with freevibe 0.3.0 · <a href="https://youtube.com/shorts/R6EomOn8PAM">Short</a> · <a href="https://github.com/htsecurity/movil-abuelos#instalar-abueloos-gratis-pidi%C3%A9ndoselo-a-una-ia">step-by-step guide</a></sub>

## Quick start

[Install freevibe](#install) first. It takes one line.

New to the terminal? The [4-minute tutorial](#watch-the-tutorial) shows each step, from install to your first app.

1. Open a terminal in your project folder and run:
   ```bash
   freevibe
   ```
2. The first time, pick your language and let freevibe work in this folder.
3. Type what you want in your own words, for example `add a contact form`. You can also give the task when you start it: `freevibe "add a contact form"`.
4. For more free AIs, type `/connect`. freevibe gives you the link to the key page, checks the key you paste and saves it.

Free models can answer in a few seconds or take a minute or two when they are busy (one answer took 112 seconds in my tests). Press Esc to stop, or type `/model` to pick another one.

> [!WARNING]
> Kilo's free models may keep and use what you send. For private code, see [Privacy and the sandbox](#privacy-and-the-sandbox).

### If something goes wrong

`npx freevibe` runs freevibe without installing it, so after it `freevibe` on its own is not a command yet. [Install it](#install) once and it is.

- `command not found: npx` (or `npm`)? Your computer has no Node.js. Use the one-line installer: it brings its own.
- It says <i>freevibe needs Node.js 22 or newer</i>? Paste the installer line it shows. freevibe gets its own copy and your Node.js stays as it is.
- `command not found` when you type `freevibe` right after installing? Open a new terminal window. If it still fails, run `~/.freevibe/bin/freevibe doctor` (after the installer) or `npx freevibe doctor` (after npm): it gives you the exact line to paste for your terminal.
- `permission denied` when you type `freevibe`, or you installed it before with `npm install -g github:…`? Run `npm install -g freevibe` once more.
- `EACCES` (permission denied) while installing with npm? Don't use `sudo`. Use the one-line installer, which installs into your home folder, or follow npm's guide to [install global packages in your home folder](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

<details>
<summary>Keep model calls on your computer (Ollama)</summary>

Install [Ollama](https://ollama.com) and open `/model`: **On your computer** lists all your models, and the ones freevibe cannot use say why (for example "cannot use tools" or "does not fit in memory"). `/local` goes straight to that list. Pick one, then `/privacy` → **Use Ollama only**. Web search and web pages still use the internet.

LM Studio, llama-server or any OpenAI-compatible local server connects with `/connect` → See all… → Custom API → Local server, and its models show up in the same list.

</details>

## Web app

The same agent in your browser: your projects, the approval cards, and Mode, Effort, Model and where it runs, always in view. It listens only on this computer (127.0.0.1 and ::1), and your keys stay on your computer.

```bash
npx freevibe web
```

**One AI writes. Another reviews while you work.**

Run `node bin/freevibe.cjs web` and open **Guardian**. Try the offline walkthrough, compare two patches blind, or watch the folder your agent edits. Local checks need no API key. See how a single missing equals sign changes shipping on a €50 order.

Choose **Connect two agents** to keep coding in Codex while Claude Code reviews saved edits, or swap roles. You authorize 1, 3 or 5 review attempts over 30 minutes. **Team** brings together live projects, alerts, inline notes and side-by-side proposals. Use **Git worktrees** to find the folder your agent actually edits. Automatic reviews share edited lines and paths. Comparing live proposals shares a selected file with both tools after a separate confirmation. CLI usage may cost money. See `docs/guardian.md` in the repository for the workflow and limits in Spanish.

**My accounts.** Use your ChatGPT sign-in in Codex or your Claude sign-in in Claude Code. Chat, generate an HTML app or ask the other agent to review a response. In a project, you can share one selected file and download a patch checked by Guardian. This direct chat uses your plan’s quota. API logins are blocked and requests never fall back to OpenRouter.

**Usage.** Compare session and weekly allowances, see reset times and check tokens and estimated costs for replies recorded by Freevibe. A dash means no value was reported. Try the interactive example without connecting an account. See `docs/cuentas.md` for details.

**Build a free app.** In this build, choose **Create app**, pick a plan wheel, a bill splitter or a focus timer, and try it as you edit. Download an offline HTML file. Use **Open my HTML** to edit the settings again. This step uses local templates and needs no API key.


<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" width="100%" alt="The freevibe web app: a project open, with its mode, model, effort and where it runs shown above the task box"></a></p>

## See it

<table>
<tr><th width="50%">Start</th><th width="50%">Pick your model on one screen</th></tr>
<tr><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg" alt="The welcome card with the pixel capybara, the folder, the free model and the mode"></a></td><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg" alt="The /model picker: the current model, the free models that are ready, More models… and Connect another provider…"></a></td></tr>
<tr><th>Is this session isolated? <code>/security</code></th><th>The web app</th></tr>
<tr><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg" alt="The /security card: host mode, what can leave the computer, and how to use the sandbox"></a></td><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" alt="The freevibe web app with a project open"></a></td></tr>
</table>

## Free models, and what happens when one runs out

freevibe starts on the best free model that is ready and uses it for everything: the welcome says which, and `/model` changes it. If it hits its limit or fails, freevibe retries and, if it still gets no answer, tells you on a card: retry, pick another model or use one on your computer. It never switches models without asking. The one you pick stays as this project's model.

If you would rather it switched by itself, turn on **Model team** in `/settings` → Advanced (or `/settings team on`). Then each role can use another model, and when one rests after its limit, the next one in line answers; freevibe asks before it switches to a paid model.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-light.png" width="640" alt="With Model team, a staircase of free models: the first one is resting after a rate limit, so the next one answers and the reply says which provider it was"></picture></p>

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

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Editors and coding agents connect to one local address, 127.0.0.1:4141, which routes each request to free AI providers or your local Ollama"></picture></p>

freevibe can also run in the background as a local gateway: one address on your computer for any app that speaks the OpenAI API, with the same free AIs and the same switching when a limit runs out.

```bash
freevibe start
freevibe configure
```

`freevibe configure` sets up 15 tools: OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline and Continue. `freevibe web` opens the web app in your browser.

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
| `freevibe/local` | Only your own computer (Ollama). Model calls stay on it, with no limits. | Ollama |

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

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-dark-en.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-light-en.png" width="640" alt="What stays on your computer, what runs in the sandbox VM, and which cloud AIs may train on what you send"></picture></p>

<sub>Dots: filled = trains on what you send, half = you can opt out, ring = does not train, ? = not confirmed.</sub>

- `.env` files, keys and `.git` are protected from the file tools. **A command you approve runs with your account and is not isolated**: use the sandbox for that.
- Keys live in `~/.freevibe/keys.env` (0600). The gateway listens only on this computer (`127.0.0.1` and `::1`).
- `/privacy` shows what each provider does with your data and how to opt out.
- After your first successful interactive use, Freevibe asks once for a GitHub star. The browser and terminal share a local flag in `~/.freevibe/star-prompt.json`. No analytics are sent. Disable the invitation with `FREEVIBE_NO_STAR_PROMPT=1`. Help, CI, pipes and `-p` stay quiet.

```bash
freevibe -p "Fix the build error and verify the result" --sandbox
```

> [!TIP]
> `/sandbox diff` shows what changed in the copy. `/sandbox apply` brings it back to your project.

## Know what you spend

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg" width="100%" alt="The usage plan card with one model per role and its expected cost, above the /stats budget bar and per-model breakdown"></a></p>

`/plan all afternoon, best results, under $20` picks a model for each role and, when you apply it, sets the cap and turns on Model team. `/maxcost 20` is a hard cap. `/stats` shows cost, tokens and speed per model.

## Commands

<details><summary>Inside the app (Spanish and English names both work)</summary>

| English | Spanish | What it does |
| --- | --- | --- |
| `/connect` | `/conectar` | Connect an AI provider: free, paid or your own server |
| `/model` | `/modelo` | Choose which AI answers: free, paid or on your computer |
| `/plan` | `/plan-uso` | Custom AI plan for your style & budget (e.g. /plan best quality < $20) |
| `/roles` | `/roles` | Assign models by role (architect, coder, advisor, subtasks) |
| `/maxcost` | `/presupuesto` | Spending limit in dollars: paid AI stops when it is reached |
| `/stats` | `/estadisticas` | What this session has used: cost, tokens, speed and savings |
| `/usage` | `/uso` | Quotas, limits & reset times per provider |
| `/mode` | `/modo` | Permission mode: Ask, Edit without asking or Plan only (Shift+Tab); the rest under More modes… |
| `/continue` | `/continuar` | Continue the last session of this project |
| `/undo` | `/deshacer` | Restore files edited in the last turn |
| `/security` | `/seguridad` | Is this session isolated? What can leave the computer |
| `/privacy` | `/privacidad` | What each provider does with your data, and how to opt out |
| `/local` | `/local` | Use a private Ollama model on your computer |
| `/sandbox` | `/sandbox` | Run the AI in a safe box: it works on a copy, away from your files |
| `/theme` | `/tema` | Colours: dark, light, high contrast or none |
| `/settings` | `/ajustes` | Model, mode, language, colours, spend cap and Advanced |
| `/help` | `/ayuda` | Show commands (/help <cmd> for details) |

Type `/` to see the basic ones, and `/help all` for the full list. Press Enter to queue a message while the AI answers, Esc to interrupt.

</details>

<details><summary>From your shell</summary>

| Command | What it does |
| --- | --- |
| `freevibe app` | Open the terminal app |
| `freevibe setup` | Set up free AI providers step by step |
| `freevibe connect` | Connect any AI API (Anthropic, OpenAI, Gemini, Groq, custom...) |
| `freevibe web` | Open the web panel in your browser |
| `freevibe guardian` | Flag unexpected changes in the current folder as you work |
| `freevibe guardian --diff` | Check a patch on standard input without running its code |
| `freevibe challenge FV-001` | Read an Arena challenge without starting a model |
| `freevibe arena` | Race several AI models on the same task and compare cost and results live |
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
| `freevibe update` | Download the latest free-tier catalog (the list of free models, not the app) |

`freevibe` alone opens the app, and `freevibe "task"` opens it and starts on that task. `-c` continues the last session and `-p "task"` runs one task without the interface. The first time you use `-p` in a folder, add `--trust`: it is the same as answering yes to the trust question in the app. `freevibe help <command>` explains each option and gives examples. Every command speaks English and Spanish (`--lang en|es`). For `freevibe web`, `--lang` also opens the panel in that language, for that launch only; the language saved in the panel (Settings, General, Language) does not change.

`freevibe arena "task"` gives the same task to several models at once (up to 6 with `--models`). Without `--models`, the arena picks up to 3 models from different providers, free ones first, and at least 2 when 2 free ones can race (two free ones from the same provider if only one is ready, e.g. Kilo's free models with no keys; it never adds a paid model to reach 2, and never picks a local model). If only one model can race, it races that one and tells you how to add more (`freevibe setup` or `--models`). Each one works in its own copy of the folder in `~/freevibe-arena`, so your project is never changed. In a terminal, a folder freevibe has never opened gets one question first: trust it and start (No by default)? The arena only reads it. In a pipe, in CI or with `--json` there is no question: add `--trust`. A live board shows each model's cost, tokens and what it is doing, and the results rank them: finished first, then a passed `--check` command, then the cheapest and the fastest. Paid models ask before they start, and `--max-cost` (default $1) caps the whole race; a request already under way still finishes. `freevibe arena vote` picks a winner for your leaderboard (`freevibe arena history`). `freevibe arena judge <run> [model]` asks an AI model which result is best, why, and what each other one gets wrong (`--judge auto` does it at the end of a race): it reads the code anonymously, not the rendered page, a paid judge asks first and `--max-cost` (default $0.25; `--judge-max-cost` on a race) caps it, and its pick is shown apart from your own votes. The web app has the same race on its Arena page.

</details>

## FAQ

<details><summary>Is it really free?</summary>

Kilo's free models answer with no account and no key. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai and Requesty give free keys, most without a card (see the table above). `/usage` shows each provider's limit and when it resets. Paid models are only used when you choose them, and `/maxcost` caps the spend.

</details>

<details><summary>What happens to my code?</summary>

It goes to the AI that answers. Some free tiers keep and use what you send (Gemini, NVIDIA, Kilo and Requesty say so); Cloudflare says it does not; OpenRouter lets you opt out. `/privacy` shows each one. `.env` files, keys and `.git` are protected from the file tools, but a command you approve is not isolated: use the sandbox. To keep model calls on your computer, use `/local` with Ollama.

</details>

<details><summary>Does it work on Windows and Linux?</summary>

macOS, Linux and Windows: yes. CI runs the full test suite on all three with Node 22 and 24 on every change, and current main passes. Windows support is the newest, so if something misbehaves there, please open an issue. The one-line installer is for macOS and Linux; on Windows, install with npm. The sandbox needs an Apple silicon Mac with Colima.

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

`freevibe stop` stops the background gateway. `npm uninstall -g freevibe` removes an npm install. If you used the one-line installer, delete `~/.freevibe/bin`, `~/.freevibe/pkg` and `~/.freevibe/runtime`, and the `# freevibe` line and the line under it in your shell's startup file (for example `~/.zshrc`). Your settings and keys live in `~/.freevibe`.

</details>

## More

[Catalog](https://github.com/htsecurity/freevibe/blob/main/docs/catalog.md) | [Best practices](https://github.com/htsecurity/freevibe/blob/main/docs/best-practices.md) | [Beginner's guide](https://github.com/htsecurity/freevibe/blob/main/docs/beginners-guide.md) | [Accessibility](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md) | [Make freevibe yours](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md) | [Run and develop](https://github.com/htsecurity/freevibe/blob/main/RUN.md) | [Contributing](https://github.com/htsecurity/freevibe/blob/main/CONTRIBUTING.md) | [Security](https://github.com/htsecurity/freevibe/blob/main/SECURITY.md)

## Support the project

freevibe is free and I build it on my own. If it saved you a subscription, [leave a star](https://github.com/htsecurity/freevibe) so more people find it. Bugs and ideas go to [Discussions](https://github.com/htsecurity/freevibe/discussions).

MIT © htsecurity