# freevibe catalog: every free AI for coding

> Generated from `catalog/*.json` by `pnpm run docs`. Do not edit by hand. Checked against official pages on 2026-12-04. Versión en español: [catalogo.md](catalogo.md)

## Free AI providers in the gateway

The gateway rotates across these. Add a key with `freevibe keys add <id>`; providers marked “no key” work from the first minute.

| Provider | What you get | Limits | Card | Phone | Trains on your data | Get a key |
| --- | --- | --- | --- | --- | --- | --- |
| **Google AI Studio (Gemini)** `gemini` | Google AI Studio uses an API key. Selected models have a free tier. Prices depend on the billing plan for your project. | Google no longer publishes fixed free limits: you see yours per model in AI Studio (aistudio.google.com/rate-limit). Limits are per Google Cloud project (a second key in the same project adds nothing) and reset at midnight Pacific time. Each model has its own daily count, so freevibe rotates across them. The top Flash models give few requests per day; Flash-Lite and Gemma give many more. | no | unknown | yes. Official: on the free tier Google uses your prompts and answers to improve its products. Do not send secrets or private code. | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| **NVIDIA NIM** `nvidia` | Big open models (Kimi, GLM, Mistral Large, Nemotron) for free with an NVIDIA developer account. | NVIDIA does not publish fixed numbers: the rate depends on the model and current load, and your account page on build.nvidia.com shows yours. It is meant for prototyping and testing, and endpoints are retired with little notice, so freevibe checks the live model list. | no | unknown | yes. NVIDIA's trial terms: trial use only, do not send personal or confidential data, and usage is logged to improve NVIDIA products. | [build.nvidia.com](https://build.nvidia.com) |
| **Groq** `groq` | Very fast open models (gpt-oss, Qwen) with a free account. | For gpt-oss-120b, gpt-oss-20b and Qwen3.8 27B, each model: 30 requests and 8,000 tokens per minute, 1,000 requests and 200,000 tokens per day, shared by your whole Groq organisation. Other Groq models have other limits. Read from an archived copy of the official page; your console shows your exact limits. Long agent prompts can hit the tokens-per-minute limit; freevibe then moves to the next provider. | no | unknown | unknown. Not confirmed on Groq's site. Third-party summaries say Groq does not train on your data. | [console.groq.com/keys](https://console.groq.com/keys) |
| **Kilo** `kilo` | Free models through Kilo's gateway. Works even without an account, so freevibe can answer from minute one. | Official: 200 requests per hour per IP without an account (shared with everyone behind the same network). Signed-in free use is rate limited, with no published number. | no | unknown | yes. The free models run on third-party providers that may log your prompts and use them to improve their services. Not for private code. | no key · [kilo.ai/docs/gateway/quickstart](https://kilo.ai/docs/gateway/quickstart) |
| **OpenRouter** `openrouter` | One key for a rotating list of free models (IDs ending in :free). | Official: 20 requests per minute, and 50 requests per day across all free models, or 1,000 per day once you have bought at least 10 credits in total. Days are counted in UTC. | no | no | you can opt out. Each underlying provider has its own data policy; free-model providers may log prompts. Your OpenRouter privacy settings let you block providers that train on data. | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) |
| **Cloudflare Workers AI** `cloudflare` | A free daily budget on Cloudflare's models, with no training on your data. | Official: 10,000 Neurons per day, reset at 00:00 UTC. Neurons are a compute budget, not a request count, so long prompts use more. The newest Kimi, GLM-5 and DeepSeek models are paid only. On the Workers Paid plan extra use is billed, so stay on Workers Free if you want $0. | no | unknown | no. Official: zero data retention for standard inference, and your content is not used to train models. | [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) |
| **Z.ai (GLM)** `zai` | GLM-4.7-Flash, Z.ai's free coding model with a 200K context. | Official: GLM-4.7-Flash, GLM-4.5-Flash and GLM-4.6V-Flash are free. Rate limits only appear in the Z.ai console; expect very few requests at the same time. Use a standard API key, not a Coding Plan key. The exact model ID is not in the public docs: check it with freevibe models. | unknown | unknown | unknown. Not checked. Assume your prompts may be stored. | [z.ai/manage-apikey/apikey-list](https://z.ai/manage-apikey/apikey-list) |
| **Cohere (trial)** `cohere` | Trial key with Cohere's coding model North Mini Code. A small monthly budget, good as a last fallback. | Official: trial keys get 1,000 calls per month in total and 20 requests per minute per chat model. Trial keys are for evaluation, not production. | no | unknown | unknown. Not checked. Assume your prompts may be stored. | [dashboard.cohere.com/api-keys](https://dashboard.cohere.com/api-keys) |
| **Requesty** `requesty` | A router with a few free models and a daily cap. | Official: new organisations get 200 requests per day and 20 per minute across all free models. | unknown | unknown | yes. Its model list marks the free NVIDIA models as using your data for training and retaining it. | [app.requesty.ai](https://app.requesty.ai) |
| **Anthropic (Claude)** `anthropic` | Claude Opus, Sonnet and Haiku directly via Anthropic API. Ideal for top-tier coding and Haiku as fast advisor. | Pay-as-you-go API credits. Haiku is ultra-fast and low-cost for advisors and subtasks; Sonnet and Opus handle complex engineering. | yes | no | no. Commercial API terms: Anthropic does not train on API prompts or code by default. | [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys) |
| **OpenAI** `openai` | OpenAI GPT-5.2, GPT-5 Mini and o-series reasoning models. | Pay-as-you-go API credits. GPT-5 Mini works great for subtasks and advisors. | yes | unknown | no. OpenAI API does not train on API traffic by default. | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| **DeepSeek** `deepseek` | DeepSeek V3 and R1 direct API: ultra-low-cost coding and reasoning. | Very inexpensive pay-as-you-go API credits. | yes | unknown | unknown. Check DeepSeek's API privacy policy before sending sensitive code. | [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) |
| **xAI (Grok)** `xai` | Grok 4.7 via the xAI API. Uses a separate API key and credits from your Grok Build sign-in. | Pay-as-you-go API credits on console.x.ai. | yes | unknown | no. Commercial API tier. | [console.x.ai](https://console.x.ai) |
| **Mistral** `mistral` | Devstral, Mistral Large and Codestral from Mistral AI. | Free Experiment tier (phone verification) or paid API. | no | yes | you can opt out. Free Experiment tier logs prompts unless you upgrade. | [console.mistral.ai/api-keys](https://console.mistral.ai/api-keys) |
| **Ollama (local)** `ollama` | Models on your own computer. Unlimited, and model calls never leave it. | No limits: it runs on your machine. Speed and quality depend on your RAM and GPU. | no | no | no. Your prompts and code stay on your computer. | [local](https://ollama.com/download) |

## Model aliases

Use these names as the model in any tool. The gateway tries each candidate in order and skips the ones without a key or resting after a limit.

- **`freevibe/coder`**: Best free coding models first, then the next free provider when one runs out. Use this for agents and chat.
  `gemini/gemini-4-hydrogen` → `nvidia/moonshotai/kimi-k3.1-pro` → `nvidia/z-ai/glm-5.3-flash` → `gemini/gemini-3.8-flash` → `groq/openai/gpt-oss-120b` → `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` → `kilo/kilo-auto/free` → `kilo/nvidia/nemotron-3-ultra-550b-a55b:free` → `cloudflare/@cf/zai-org/glm-4.7-flash` → `zai/glm-4.7-flash` → `cohere/north-mini-code-1.0` → `requesty/nvidia/nemotron-3-ultra-550b-a55b` → `gemini/gemini-3.6-flash` → `groq/qwen/qwen3.8-27b` → `ollama (your local model)`
- **`freevibe/fast`**: Quick answers and autocomplete: small, fast free models.
  `groq/openai/gpt-oss-20b` → `groq/qwen/qwen3.8-27b` → `gemini/gemini-3.5-flash-lite` → `gemini/gemini-3.1-flash-lite` → `gemini/gemma-4-26b-a4b-it` → `cloudflare/@cf/openai/gpt-oss-20b` → `nvidia/minimaxai/minimax-m3.1-flash` → `openrouter/google/gemma-4-26b-a4b-it:free` → `kilo/kilo-auto/free` → `ollama (your local model)`
- **`freevibe/reasoning`**: Hard problems, planning and debugging: big models that think before answering. Slower.
  `nvidia/nvidia/nemotron-3-ultra-550b-a55b` → `gemini/gemini-4-hydrogen` → `nvidia/moonshotai/kimi-k3.1-pro` → `groq/openai/gpt-oss-120b` → `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` → `kilo/nvidia/nemotron-3-ultra-550b-a55b:free` → `kilo/kilo-auto/free` → `cloudflare/@cf/openai/gpt-oss-120b` → `ollama (your local model)`
- **`freevibe/local`**: Only your own computer (Ollama). Model calls stay on it, with no limits.
  `ollama (your local model)`

## Free coding tools

“Uses freevibe” means the tool accepts a custom OpenAI-compatible endpoint. `freevibe configure <id>` writes its config for you.

### Coding agents for the terminal

| Tool | Free | Uses freevibe | Open source | Set up | Notes |
| --- | --- | --- | --- | --- | --- |
| [OpenCode](https://opencode.ai/docs/) | Free, open-source terminal agent (also a desktop app). Works with any OpenAI-compatible endpoint. OpenCode Console adds rotating, limited-time free models that only work inside OpenCode. | yes | yes | `freevibe configure opencode` | Version 2 changed the config format (providers/package/settings instead of provider/npm/options). Set real context limits on custom models: otherwise OpenCode assumes 200K tokens and compacts too late. |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-llm-models) | Terminal agent included in every Copilot plan, Copilot Free too. With your own provider (BYOK) it needs no GitHub account at all, so it can run entirely on a free gateway. | yes | no | `freevibe configure copilot-cli` | Keys in providers.json are stored as plain text and $VARIABLES are not expanded. Run it with COPILOT_OFFLINE=true to skip GitHub sign-in and telemetry. Models must support tool calling and streaming. |
| [Pi coding agent](https://pi.dev) | Free, open-source terminal coding agent with first-class support for custom OpenAI-compatible endpoints (models.json). No quota of its own. | yes | yes | `freevibe configure pi` | Needs Node 22.19+. Unset limits default to 128,000 context and 16,384 output tokens, so set real values for small free models. Always set an apiKey, even a dummy one, or the model stays hidden. The old @mariozechner package is stale. |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | The CLI is free, open source and works with any OpenAI-compatible endpoint. Its own free Qwen OAuth tier closed in April 2026: signing in with a Qwen account now needs a paid subscription. | yes | yes | `freevibe configure qwen-code` | Needs Node 22+. It relies on tool calling, so use tool-capable models with 64K+ context. Keys in the env block of settings.json are stored as plain text. |
| [Crush](https://crush.charm.land) | Free, open-source terminal agent from Charm with no hosted quota of its own: bring any OpenAI-compatible endpoint. Charm's own Hyper provider is paid. | yes | yes | `freevibe configure crush` | The config is now a shell script (crushrc) that runs with your permissions, project configs included: never use one you don't trust. JSON config is deprecated. Use provider type 'completions' for OpenAI-compatible APIs. |
| [Aider](https://aider.chat) | Free, open-source terminal pair programmer that commits to git for you. No quota of its own: works with any OpenAI-compatible endpoint or local models. | yes | yes | `freevibe configure aider` | It edits through text diffs, not tool calls, so it copes best with weak free models. Model names need the openai/ prefix. Development has slowed: the last GitHub release was in August 2025 and the last PyPI patch in February 2026. |
| [goose](https://goose-docs.ai) | Free, open-source agent (CLI and desktop app) with no hosted quota. Works with any OpenAI-compatible endpoint. | yes | yes | `freevibe configure goose` | In a custom provider, base_url is the full chat-completions URL (.../v1/chat/completions). API keys written in config.yaml are ignored: use environment variables or the keychain. On Windows, install with the download_cli.ps1 script. |
| [Hermes Agent](https://hermes-agent.nousresearch.com/docs/) | Free, open-source (MIT) general-purpose agent with a terminal UI and subagents. Works with any OpenAI-compatible endpoint; the Nous Portal subscription is optional. | yes | yes | `freevibe configure hermes` | More of a general agent (messaging, scheduling) than a pure coding agent. Set context_length explicitly, or it trusts whatever /v1/models reports. It has no output-token cap for custom endpoints. |
| [Mistral Vibe CLI](https://docs.mistral.ai/vibe/code/cli/) | Free, open-source CLI that works offline or with any compatible endpoint. Mistral's Free plan also includes limited Vibe coding sessions (no numbers published). | yes | yes | `freevibe configure mistral-vibe` | Needs Python 3.12+. Telemetry is on by default (enable_telemetry = false turns it off). Streamed replies must report token usage, so the endpoint has to send the final usage chunk. |
| [OpenAI Codex CLI](https://developers.openai.com/codex/cli) | Free and open source with your own model provider. With a ChatGPT account, Free and Go only include Codex in the desktop app (subject to rollout); the CLI starts at Plus. | yes | yes | `freevibe configure codex` | Custom providers must use the Responses API (/v1/responses); chat-completions-only endpoints don't work. The freevibe gateway serves it: freevibe configure codex writes a separate profile without touching ~/.codex/config.toml. Start it with codex --profile freevibe. |
| [Claude Code](https://code.claude.com/docs/en/llm-gateway) | No free plan: it needs a paid Claude plan or API credits. The only $0 path is local models through Ollama's Anthropic-compatible API (ollama launch claude). | no | no |  | It cannot use OpenAI-compatible gateways such as freevibe: it only speaks Anthropic's Messages API, and Anthropic doesn't support routing it to non-Claude models. Setting only ANTHROPIC_BASE_URL keeps a saved claude.ai login, and its billing, active. |
| [Google Antigravity CLI](https://antigravity.google/product/antigravity-cli) | Free with a personal Google account: a weekly agent quota (no numbers published) with Gemini 4 Hydrogen. It took over Gemini CLI's free tier in June 2026. | no | no | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | No custom endpoints in the CLI, so freevibe cannot power it (only the Python SDK can use a local OpenAI-compatible server). Google Workspace accounts get no consumer plan. Limits depend on capacity and may change. |

### Editors and IDEs

| Tool | Free | Uses freevibe | Open source | Set up | Notes |
| --- | --- | --- | --- | --- | --- |
| [VS Code + GitHub Copilot Free](https://code.visualstudio.com/) | VS Code is free. Copilot Free adds 2,000 code completions a month plus an unpublished allowance of AI credits for chat and agents, with no card. Its 'Custom Endpoint' (BYOK) lets chat and agents use your own or local models. | yes | no | `freevibe configure vscode-copilot` | Inline completions and semantic search still need a GitHub account. BYOK without sign-in uses the Local harness, removed by February 2027; the Copilot harness needs the experimental chat.agentHost.byokModels.enabled. Models need toolCalling: true for agents. |
| [VSCodium](https://vscodium.com/) | Free, MIT-licensed build of VS Code with telemetry turned off. It has no AI of its own: add agents such as Cline or Kilo Code from the Open VSX registry. | no | yes |  | No GitHub Copilot (it isn't on Open VSX), and VS Code's Copilot and BYOK steps may not carry over. Continue, a well-known Open VSX option, is no longer maintained. |
| [Zed](https://zed.dev/) | The editor is free and open source, with unlimited use through your own API keys, OpenAI-compatible endpoints or external agents. Zed-hosted models and Zed edit predictions need a paid plan. | yes | yes | `freevibe configure zed` | On the free plan no AI works until you add a key or endpoint. Zed sends max_completion_tokens unless max_tokens_parameter is true. Keep keys in the keychain or an environment variable, never in settings.json. |
| [Google Antigravity](https://antigravity.google/) | Free for personal Google accounts: the Antigravity app, CLI and IDE extensions with a weekly agent quota (no numbers published) and unlimited Tab completions. | no | no |  | No bring-your-own-key or custom endpoint in the app, CLI or extensions, so freevibe cannot power it. The quota depends on available capacity and isn't published. |
| [Kiro](https://kiro.dev/) | Free plan: 50 credits a month (no rollover) with open-weight models and Claude Sonnet 4.5, no AWS account needed. Covers the Kiro IDE and the Kiro CLI. | no | no |  | No custom endpoint, so freevibe cannot power its agent; inside the IDE you can add Cline or Kilo Code from Open VSX instead. Its terms forbid routing a Kiro plan through third-party harnesses. Upgrading needs a card. |
| [Devin Desktop (formerly Windsurf)](https://devin.ai/pricing) | Free plan: a light daily and weekly agent quota (numbers not published), limited models, and unlimited Tab completions and inline edits. | no | no |  | No custom endpoint on self-serve plans, so freevibe cannot power its agent; it is a VS Code fork, so you can add Cline or Kilo Code instead. Free plans can't buy extra usage: when the quota runs out, you wait for the reset. |
| [Grok Build (formerly Cursor)](https://cursor.com/) | Free plan with limited agent and chat requests (numbers not published) and no third-party models. Cursor is now sold as Grok Build inside The X Subscription. | no | no |  | Own API keys are only documented for Premium plans and up, and every request goes through Grok Build's servers, so a local gateway can't work. Guides about Cursor's free Hobby plan or overriding the base URL are out of date. |
| [Trae](https://www.trae.ai/) | Free plan: Auto mode only, with limited agent usage (no number published) and 5,000 autocompletions a month. Custom models in OpenAI Chat Completions format can be added with your own key. | yes | no |  | The docs don't say whether custom models work on the Free plan, or whether Trae checks the address from your computer (needed for a localhost gateway): test it first. The Responses API is not supported. |
| [Qoder](https://qoder.com/) | Free plan with a 2-week Pro trial (300 credits), limited completions and basic models, plus bring-your-own-key: custom OpenAI-compatible providers don't use Qoder credits. | yes | no |  | It isn't documented whether requests to a localhost address leave from your computer, so test a local gateway first. Repo Wiki always spends Qoder credits. Image and video generation don't work with your own models. |
| [Eclipse Theia IDE](https://theia-ide.org/) | Fully open-source desktop IDE from the Eclipse Foundation with built-in AI agents. No account or subscription: bring any OpenAI-compatible endpoint, with streaming and tool calls. | yes | yes |  | Assign a model to each agent in the AI Configuration view. If the endpoint rejects the 'developer' role, set developerMessageSettings to 'system'. API keys are stored in clear text in the settings. |
| [Visual Studio Community](https://visualstudio.microsoft.com/vs/community/) | Free Windows IDE for .NET and C++. Works with GitHub Copilot Free, and its Bring Your Own Model preview can use a custom OpenAI endpoint, even without signing in to GitHub. | yes | no |  | Early preview with no field-by-field docs, so test the custom endpoint before relying on it. It needs a recent 2026 update. Some agent features may be missing for some models. |

### Editor extensions

| Tool | Free | Uses freevibe | Open source | Set up | Notes |
| --- | --- | --- | --- | --- | --- |
| [Kilo Code](https://kilo.ai/docs) | Free, open-source agent for VS Code, JetBrains and the terminal. Works with any OpenAI-compatible endpoint or local models, and its 'Auto Free' model (kilo-auto/free) routes to free models through the Kilo Gateway. | yes | yes | `freevibe configure kilo` | Always set context and output limits on custom models: without them compaction is off. Autocomplete and background tasks spend credits unless you switch them to free or your own models. Kilo was acquired by Anaconda. |
| [Cline](https://cline.bot) | Free, open-source agent for VS Code, JetBrains and the terminal, with your own key or local models. A free Cline account also gets rotating, limited-time free models (quota not published). | yes | yes | `freevibe configure cline` | Its system prompt is large, so models with 32K context or less struggle; set the Context Window in Model Configuration. For local models turn on 'Use Compact Prompt'. Free promo usage may be used to improve models, so never send secrets. |
| [Continue](https://github.com/continuedev/continue) | Open-source extension for VS Code and JetBrains, plus the cn CLI. Free with any OpenAI-compatible endpoint or local models. | yes | yes | `freevibe configure continue` | Unmaintained since its final 2.x release in June 2026 (the repository is read-only): expect no fixes. Declare capabilities: [tool_use] on custom models or Agent mode won't offer tools. config.json is deprecated in favour of config.yaml. |
| [llama.vscode](https://github.com/ggml-org/llama.vscode) | Free, MIT-licensed VS Code extension from the llama.cpp team: local fill-in-the-middle autocomplete, chat and an agent. The maintained choice for local autocomplete now that Continue is unmaintained. | yes | yes |  | Autocomplete needs a FIM-capable model, not an ordinary chat model. Presets download model weights the first time. Turn off other completion providers (Copilot, Continue) to avoid conflicts. On Linux you install llama.cpp yourself. |
| [JetBrains AI Assistant](https://www.jetbrains.com/ai/) | AI Assistant in JetBrains IDEs accepts any OpenAI-compatible endpoint (bring your own key) without spending JetBrains credits. The AI Free tier adds 3 credits every 30 days in eligible IDEs. | yes | no |  | AI Free isn't available in Community editions, Android Studio or IDE trials. Turn on 'Tool calling' for the provider and assign the model in Models Assignment, or it only shows in AI Chat. Agents can't use the Ollama or LM Studio providers. |

### App builders in the browser

| Tool | Free | Uses freevibe | Open source | Set up | Notes |
| --- | --- | --- | --- | --- | --- |
| [bolt.new](https://bolt.new/) | Free forever, no card: 1M tokens a month with a 300K daily limit (about 3 prompts a day), plus website hosting with Bolt branding. | no | no |  | Tokens are spent reading your whole project, so bigger apps burn the allowance fast. The newest models and MCP connectors are paid-only. To use your own models, try bolt.diy. |
| [Lovable](https://lovable.dev/pricing) | Free plan: 5 build credits a day (up to 30 a month) plus 20 Cloud credits a month. | no | no |  | About 30 small edits a month: in Lovable's own examples a change costs 0.5 to 1.7 credits, and Plan Mode 1 credit per message. Daily credits expire at the end of each day. You can't use your own models for building. |
| [v0 by Vercel](https://v0.app/) | Free plan: 7 messages a day, deploys to Vercel and GitHub sync. New users also get $5 of one-time credits. | no | no |  | Credits are metered by tokens, so big projects use many input tokens per message. You can't use your own models. |
| [Google AI Studio (Build mode)](https://aistudio.google.com/) | Build full-stack web apps and native Android apps from a prompt. Your Gemini API key is set up for you; your apps' calls use that key's limits, which are free if the key is on the free tier. | no | no |  | Apps you share spend your own API quota. The free quota for Build mode itself isn't published. Paid models or deploying to Cloud Run can cost money. |
| [Same.new](https://docs.same.new) | Free plan with 500,000 tokens a month (no rollover). Only 6% of input tokens count, plus all output tokens. | no | no |  | Output-heavy generation drains the allowance fastest. The live pricing page couldn't be checked (it sits behind bot protection), so confirm it in a browser before relying on it. |
| [Dyad](https://www.dyad.sh/) | Free, open-source desktop app builder in the style of Lovable or Bolt that runs on your computer. Bring any OpenAI-compatible endpoint or local models; the only limits are your provider's. | yes | yes |  | Needs Node.js installed. Fill in Max Output Tokens and Context Window for custom models: the defaults may be too small. Weak free models tend to produce broken apps. Code under src/pro/ has a different license. |
| [bolt.diy](https://github.com/stackblitz-labs/bolt.diy) | MIT-licensed, self-hosted version of bolt.new. It runs on your computer and works with 22+ providers, including local models and any OpenAI-compatible endpoint. | yes | yes | `git clone https://github.com/stackblitz-labs/bolt.diy.git && cd bolt.diy && pnpm install && pnpm run dev` | Needs Node.js 22.12+ and pnpm. Use 127.0.0.1 instead of localhost in the base URL (IPv6 issues) and include /v1. Models found through /models are capped at 8,000 output tokens unless you list them in OPENAI_LIKE_API_MODELS. |

### Run models locally

| Tool | Free | Uses freevibe | Open source | Set up | Notes |
| --- | --- | --- | --- | --- | --- |
| [Ollama](https://ollama.com/download) | Free, MIT-licensed runtime for open-weight models on your own computer, with no usage limits. Serves an OpenAI-compatible API at http://localhost:11434/v1. | no | yes |  | The default context is small (4K below 24 GB of VRAM) and longer prompts are cut silently, which breaks tool calls: raise it with OLLAMA_CONTEXT_LENGTH or a Modelfile. Ollama Cloud models (tags ending in cloud) are paid. |
| [LM Studio](https://lmstudio.ai) | Free desktop app for home and work that runs GGUF models (and MLX models on Apple Silicon). Serves OpenAI-compatible endpoints, Responses included, at http://localhost:1234/v1. | no | no |  | Closed source; its terms forbid offering it as a service. The context length is fixed when a model loads (lms load --context-length). For agents pick models with the hammer (native tool use) badge. Bionic is a separate app whose cloud models are paid. |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | MIT-licensed inference engine. 'llama serve' starts an OpenAI-compatible server (chat, Responses and Anthropic-style endpoints) with a built-in web chat. | no | yes | `brew install llama.cpp` | The default port is now 9931, not 8080. Set -c (context size): the default loads the full context and can run out of memory. Never expose --tools or --agent on an untrusted network: they give file and shell access. Windows: winget install llama.cpp. |
| [Jan](https://jan.ai) | Free, open-source (Apache-2.0) desktop app that runs local models and has a built-in OpenAI-compatible server at http://127.0.0.1:1337/v1. | no | yes |  | The server won't start until a local model is downloaded. Intel Macs can no longer load local models. Port 1337 clashes with Atomic Chat. If you open it to the network (0.0.0.0), set an API key. |

## Free services to ship your app

### Hosting

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) | Free static hosting from public repos: sites up to 1 GB, with a soft limit of 100 GB of bandwidth a month. | no | Static sites only. Not allowed as free hosting for an online business, shop or SaaS, and it must not handle passwords or card numbers. |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby) | $0 plan with 100 GB of fast data transfer, 1M function invocations, 1M CDN requests and 4 active CPU-hours a month. | unknown | Personal, non-commercial use only: client work or a paid SaaS needs Pro. A feature over its limit stops for up to 30 days. By default Vercel may use Hobby content to train AI models (you can opt out). Cron jobs run at most once a day. |
| [Netlify Free](https://www.netlify.com/pricing/) | 300 credits a month with a hard cap: it never bills, projects pause instead. A production deploy costs 15 credits, so about 20 deploys a month if nothing else is used. | unknown | If one project goes over the limits, every project on the account pauses until the next cycle. Don't auto-deploy every commit. New projects stay private until you publish them. Netlify may suspend free sites at any time. |
| [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/) | 100,000 Worker requests a day with 10 ms of CPU each. Static asset requests are free and unlimited, and so is egress. No card required. | no | 10 ms of CPU per request is tight for server-rendered apps. Past 100,000 requests a day Workers fail until 00:00 UTC, though static files keep loading. Node.js APIs are only partly supported. For new projects prefer Workers over Pages. |
| [Render](https://render.com/docs/free) | Free web services (512 MB, 0.1 CPU) with 750 instance-hours a month, free static sites and one free 1 GB Postgres database. No card needed. | no | Services sleep after 15 idle minutes and take about a minute to wake. Using up the 750 hours (or the bandwidth, without a card) suspends all free services for the month. Local files are lost on restart. The free Postgres is deleted after 30 days (plus 14 days' grace). |
| [Railway Free](https://docs.railway.com/pricing/free-plan) | Free plan with $5 of usage every month and no card: 1 project with up to 3 services that sleep when idle. New accounts start with a 30-day trial. | no | A service only sleeps when it has no outbound traffic, so a bot holding a connection stays awake and burns the $5. When the $5 runs out, services stop until the next cycle. No custom domains or cron jobs on Free. |
| [Fly.io Free](https://fly.io/docs/about/free-plan/) | With a card: $5 of usage every month for up to 3 Machines. Without a card: a one-time $1 credit that lasts 7 days. | yes | Biggest trap: once the $5 is used up, the account moves to pay-as-you-go automatically and the whole month is billed from the first cent, with no hard cap. Fly emails you when $1 is left. |
| [AWS Amplify Basic](https://aws.amazon.com/amplify/pricing/) | $0 plan with hosting, serverless Postgres and auth: up to 25 apps, 5 vCPU-hours, 100 GB of transfer and 1M requests a month. Resources pause instead of billing. | unknown | Other AWS services your app calls are billed separately. When compute pauses, server-rendered pages and database queries fail. An AWS account usually asks for a payment method at signup. |
| [Coolify (self-hosted)](https://coolify.io/docs/get-started/introduction) | Open-source, self-hosted platform in the style of Heroku or Vercel: deploy many apps and databases with git push and HTTPS on your own server, such as a free Oracle VM. | no | You run the server: updates, security patches and backups are on you. It needs 2 cores and 2 GB of RAM, so it doesn't fit Google's free e2-micro. Open ports 80 and 443 in both the cloud and the server firewall. |

### Databases

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [Supabase Free](https://supabase.com/pricing) | Postgres, auth, storage, realtime and edge functions: 2 active projects, a 500 MB database, 50,000 monthly active users and 1 GB of file storage. | unknown | Projects pause after a week without activity. No backups, so run pg_dump yourself. The built-in email sender allows 2 emails an hour, which breaks signups: set up custom SMTP. Enable RLS on every table. |
| [Neon Free](https://neon.com/pricing) | Serverless Postgres with no card and no time limit: 100 projects, 100 CU-hours per project a month, 1 GB per project, and it scales to zero after 5 idle minutes. | no | 100 CU-hours isn't enough for an always-on database: compute is suspended until next month. The first query after 5 idle minutes waits for a cold start. Data is never deleted for inactivity. |
| [Prisma Postgres Free](https://www.prisma.io/pricing) | Managed Postgres with no card and no cold starts: 200,000 operations a month and 2 GB shared by up to 50 databases. | no | At 200,000 operations the databases stop accepting queries until next month (after a one-time 24-hour grace period); no data is lost. No backups on Free. |
| [Turso Free](https://turso.tech/pricing) | SQLite in the cloud with no card: 100 databases, 5 GB of storage, 500M rows read and 10M rows written a month. | no | SQLite dialect, not Postgres. Queries without an index burn through rows read. Supabase is buying Turso, so the product may change, although existing users are told nothing changes. |
| [Cloudflare D1](https://developers.cloudflare.com/d1/platform/pricing/) | Serverless SQLite: 5M rows read and 100,000 rows written a day, 5 GB of storage, and 10 databases of up to 500 MB each. | no | Past a daily limit, queries fail until 00:00 UTC. Queries without an index count every scanned row. Only reachable from Workers or the HTTP API, not over a normal database connection. |
| [Cloudflare Workers KV](https://developers.cloudflare.com/kv/platform/pricing/) | Key-value store with 100,000 reads and 1,000 writes a day and 1 GB of storage. | no | 1,000 writes a day is very low: use it for settings and cache, not as your main database. It is eventually consistent and allows 1 write per second per key. |
| [Firebase Spark](https://firebase.google.com/pricing) | No payment method needed: Firestore (1 GiB, 50,000 reads and 20,000 writes a day), Auth (50,000 monthly users), Hosting (10 GB) and Realtime Database (1 GB). | no | File uploads (Cloud Storage) and Cloud Functions need the Blaze plan, which needs a card and bills per use: set a budget alert. Quotas are daily, so one bad loop can use up a day's reads. |
| [Appwrite Cloud Free](https://appwrite.io/pricing) | Auth, database, storage, functions and messaging in one: 2 projects, 75,000 monthly users, 5 GB of bandwidth and 2 GB of storage. | unknown | Free projects pause after a week without activity. At a limit the project freezes until the next cycle. Only 1 database, 1 bucket and 2 functions per project, and no custom SMTP. |
| [Convex Free](https://www.convex.dev/pricing) | Reactive TypeScript backend with hard caps: 1M function calls, a 0.5 GB database, 1 GB of files and 1 GB of egress a month. | unknown | Hard caps: past the limits, new writes may fail. The 0.5 GB includes indexes. The API is Convex's own, though an open-source self-hosted backend exists. |
| [MongoDB Atlas Free cluster](https://www.mongodb.com/pricing) | Free-forever shared cluster: 512 MB of storage, 100 operations a second and 500 connections. | unknown | Meant for learning. It pauses automatically after 30 days with no connections, so export data you care about. Bursty apps hit the 100 operations a second throttle. |
| [Upstash Redis Free](https://upstash.com/pricing/redis) | Serverless Redis over HTTP: 1 database with 256 MB, 500,000 commands a month and 10 GB of bandwidth. | no | Adding a card upgrades the database to pay-as-you-go. It is archived after 30+ days of inactivity (after warning emails). Polling loops use up the 500,000 commands quickly. |
| [PocketBase (self-hosted)](https://pocketbase.io/docs/) | Open-source backend in a single file (SQLite, auth, file storage, realtime and an admin panel). Free: you only pay for wherever you run it. | no | Not recommended for critical production before v1.0. Releases moved off GitHub to pocketbase.io. Don't host it where the disk is wiped (Render free, Railway without a volume). Backups are your job. |

### Sign-in

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [Clerk Hobby](https://clerk.com/pricing) | No card required: unlimited apps, 50,000 monthly retained users per app, ready-made sign-in pages and a custom domain. | no | Production needs a domain you own, and social login there needs your own OAuth credentials. No multi-factor authentication on the free plan. Never expose CLERK_SECRET_KEY in browser code. |
| [WorkOS AuthKit](https://workos.com/pricing) | AuthKit user management (social login, multi-factor authentication, roles) is free up to 1 million users. | unknown | Enterprise SSO and Directory Sync are paid per connection. The pricing page doesn't list every Free-tier restriction, so check the dashboard. |

### File storage

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/) | S3-compatible storage: 10 GB-month, 1M Class A and 10M Class B operations a month, and free egress (Standard class only). | unknown | It may ask for a payment method before your first bucket; once a card is on file, usage past the free tier is billed. Never choose Infrequent Access on the free tier: it isn't included. |

### Email

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [Resend Free](https://resend.com/pricing) | Transactional email API: 100 emails a day and 3,000 a month, with 3 verified domains. | unknown | Over quota you get HTTP 429 and the email is neither queued nor retried. Inbound emails and every recipient count towards the quota. Real sending needs a domain you control. |

### Servers and compute

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [Google Cloud Free Tier](https://cloud.google.com/free/docs/free-cloud-features) | Always free: one e2-micro VM in a US region with 30 GB of disk, plus Cloud Run with 2M requests a month. New accounts also get a $300 trial for 90 days. | yes | Signup needs a card. Anything outside the free limits is billed: another region, a premium disk, an unused static IP. Set a budget alert. The e2-micro has only 1 GB of RAM. |
| [Oracle Cloud Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | Always-free VMs: Arm A1 with 2 OCPUs and 12 GB of RAM in total, 2 small AMD VMs, 200 GB of block storage and 20 GB of object storage. | yes | A card is needed to verify your identity. Idle instances (CPU, network and memory under 20% for 7 days) can be reclaimed, and accounts idle for 30+ days may be suspended. 'Out of capacity' errors are common in busy regions. |

### Developer tools

| Service | Free | Card | Watch out |
| --- | --- | --- | --- |
| [GitHub Free](https://github.com/pricing) | Unlimited public and private repos. Private repos get 2,000 CI/CD minutes a month (shown as $12 of Actions compute) and a shared 500 MB for artifacts and packages. Standard runners are free in public repos. | no | Windows and macOS runners use up the minutes faster. Usage is billed to the repo owner, not to whoever started the run. |
| [GitHub Codespaces](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-codespaces/about-billing-for-github-codespaces) | Personal accounts get 120 core-hours and 15 GB-month of storage a month: 60 real hours on a 2-core machine. The spend limit starts at $0, so no card is needed. | no | A 4-core machine burns the quota twice as fast. Stopped codespaces still count towards storage. Repos owned by an organization get no free quota. |
| [Sentry Developer](https://sentry.io/pricing/) | Free plan for one developer: 5,000 errors, 5 GB of logs and 50 session replays a month, plus 1 uptime and 1 cron monitor. | unknown | One user only. A noisy loop can use up the 5,000 errors. Strip personal data before sending events. |
| [is-a.dev](https://github.com/is-a-dev/register) | Free *.is-a.dev subdomain for developers, requested with a pull request on GitHub. Hosts such as Vercel, Netlify or Cloudflare also give you a free subdomain. | no | The project rejects requests written with AI and pull requests that skip its docs. Community subdomains can be revoked or flagged as spam; for a real business a cheap paid domain avoids that. |

## Models for your own computer (Ollama)

Unlimited and private. Pick by the memory your computer has; `freevibe doctor` recommends one.

| Model | Memory | Download | Tool calling | Best for |
| --- | --- | --- | --- | --- |
| **Ornith 9B** `ornith:9b` | 8 GB | 5.6 GB | poor | 8 GB computers: built for agentic coding, but small models lose the thread in long tool chains. Good for explanations and small edits; keep the context at 8-16K. |
| **Qwen3.5 4B** `qwen3.5:4b` | 8 GB | 4 GB | poor | 8 GB computers: quick answers, explanations and small edits. Too small for long agent tasks. |
| **Qwen3.5 9B** `qwen3.5:9b` | 16 GB | 7.6 GB | poor | 16 GB computers: everyday coding help with a 32K context. Under 10B parameters, so expect it to lose the thread in long agent runs. |
| **MiMo-V2.6 9B** `mimo-v2.6:9b` | 16 GB | 8.7 GB | poor | 16 GB computers: MIT-licensed coding model from Xiaomi, an alternative to Qwen3.5 9B at a 32K context. Small, so keep tasks short. |
| **Gemma 4 12B** `gemma4:12b` | 16 GB | 8 GB | unknown | 16 GB computers: chat, explanations and small edits, with image input. In a competitor's test the bigger Gemma 4 31B scored near zero on an agent benchmark, so treat it as a chat and small-edit model. |
| **gpt-oss 20B** `gpt-oss:20b` | 16 GB | 14 GB | unknown | 16 GB computers if it fits (it is a tight fit): OpenAI's open-weight model for reasoning and coding. |
| **Qwen3.8 27B** `qwen3.8:27b` | 32 GB | 18 GB | good | 32 GB computers or a 24 GB GPU: the default pick for coding agents, with tool calling well supported across runtimes and agents. |
| **Qwen3-Coder 30B** `qwen3-coder:30b` | 32 GB | 19 GB | ok | 32 GB computers: fast coding model (30B MoE, 3.3B active, no thinking mode). Kilo Code recommends it but warns it sometimes fails to call tools. |
| **Qwen3.6 35B-A3B** `qwen3.6:35b-a3b` | 32 GB | 23 GB | unknown | 32 GB computers: a mixture-of-experts alternative to Qwen3.8 27B for coding agents. |
| **Devstral Small 2 24B** `devstral-small-2:24b` | 32 GB | 15 GB | unknown | 32 GB computers: Mistral's Apache-2.0 coding-agent model with a very long context. On 16 GB it only fits with a small context. |
| **Qwen3-Coder-Next 80B** `qwen3-coder-next` | 64 GB | 52 GB | unknown | 64 GB+ computers: the largest local coder in this list (80B MoE, 3B active, no thinking mode) for long agent sessions. |

## Sources

- Google AI Studio (Gemini): <https://ai.google.dev/gemini-api/docs/pricing> · <https://ai.google.dev/gemini-api/docs/rate-limits> · <https://ai.google.dev/gemini-api/docs/openai> · <https://ai.google.dev/gemma/docs/core/gemma_on_gemini_api>
- NVIDIA NIM: <https://integrate.api.nvidia.com/v1/models> · <https://forums.developer.nvidia.com/t/nvidia-nim-faq/300317> · <https://forums.developer.nvidia.com/t/api-rate-limit-increase-is-not-granted-by-requesting-it-here/368420> · <https://kilo.ai/docs/gateway/models-and-providers>
- Groq: <https://console.groq.com/docs/rate-limits> · <https://benchlm.ai/md/free-tier/groq.md> · <https://www.developersdigest.tech/models/free-api/groq> · <https://web.archive.org/web/20261202103021/https://console.groq.com/docs/rate-limits>
- Kilo: <https://kilo.ai/docs/gateway/models-and-providers> · <https://kilo.ai/docs/gateway/authentication> · <https://kilo.ai/docs/gateway/quickstart> · <https://ai-gateway.kilo.ai/api/v1/models>
- OpenRouter: <https://openrouter.ai/docs/api/reference/limits> · <https://openrouter.ai/api/v1/models> · <https://openrouter.ai/docs/guides/privacy/logging>
- Cloudflare Workers AI: <https://developers.cloudflare.com/workers-ai/platform/pricing/> · <https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/> · <https://developers.cloudflare.com/workers-ai/platform/data-usage/> · <https://developers.cloudflare.com/api/resources/ai/subresources/models/methods/list/>
- Z.ai (GLM): <https://docs.z.ai/guides/overview/pricing> · <https://docs.z.ai/guides/llm/glm-4.7> · <https://docs.z.ai/llms.txt>
- Cohere (trial): <https://docs.cohere.com/docs/rate-limits> · <https://docs.cohere.com/docs/models.md> · <https://docs.cohere.com/docs/compatibility-api.md>
- Requesty: <https://docs.requesty.ai/features/free-models.md> · <https://router.requesty.ai/v1/models>
- Anthropic (Claude): <https://docs.anthropic.com/en/api/messages> · <https://docs.anthropic.com/en/docs/about-claude/models>
- OpenAI: <https://platform.openai.com/docs/models> · <https://platform.openai.com/docs/api-reference>
- DeepSeek: <https://api-docs.deepseek.com>
- xAI (Grok): <https://docs.grok.com/developers/models/grok-4.7>
- Mistral: <https://docs.mistral.ai>
- Ollama (local): <https://docs.ollama.com> · <https://ollama.com/pricing>
- OpenCode: <https://opencode.ai/docs/> · <https://opencode.ai/docs/providers/> · <https://opencode.ai/docs/models/> · <https://opencode.ai/docs/migrate-v1/> · <https://github.com/anomalyco/opencode>
- GitHub Copilot CLI: <https://docs.github.com/en/copilot/concepts/models/bring-your-own-key> · <https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-llm-models> · <https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli> · <https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli>
- Pi coding agent: <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md> · <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models-configuration.md> · <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/quickstart.md> · <https://pi.dev>
- Qwen Code: <https://raw.githubusercontent.com/QwenLM/qwen-code/main/README.md> · <https://raw.githubusercontent.com/QwenLM/qwen-code/main/docs/users/configuration/auth.md> · <https://github.com/QwenLM/qwen-code/issues/3203>
- Crush: <https://raw.githubusercontent.com/charmbracelet/crush/main/README.md> · <https://crush.charm.land/configuration/index> · <https://crush.charm.land/providers/custom>
- Aider: <https://aider.chat/docs/llms/openai-compat.html> · <https://aider.chat/docs/config/aider_conf.html> · <https://aider.chat/docs/install.html> · <https://github.com/Aider-AI/aider> · <https://pypi.org/project/aider-chat/>
- goose: <https://goose-docs.ai/docs/getting-started/providers> · <https://goose-docs.ai/docs/getting-started/installation> · <https://github.com/aaif-goose/goose>
- Hermes Agent: <https://github.com/NousResearch/hermes-agent> · <https://hermes-agent.nousresearch.com/docs/integrations/providers>
- Mistral Vibe CLI: <https://docs.mistral.ai/vibe/code/cli/> · <https://docs.mistral.ai/vibe/code/cli/offline-models> · <https://docs.mistral.ai/vibe/code/cli/configuration-reference> · <https://mistral.ai/pricing> · <https://github.com/mistralai/mistral-vibe>
- OpenAI Codex CLI: <https://developers.openai.com/codex/config-reference> · <https://developers.openai.com/codex/config-advanced.md> · <https://developers.openai.com/codex/pricing.md> · <https://developers.openai.com/codex/cli.md> · <https://github.com/openai/codex>
- Claude Code: <https://code.claude.com/docs/en/llm-gateway.md> · <https://code.claude.com/docs/en/llm-gateway-protocol.md> · <https://docs.ollama.com/integrations/claude-code.md>
- Google Antigravity CLI: <https://antigravity.google/pricing> · <https://antigravity.google/docs/plans> · <https://antigravity.google/docs/getting-started.md> · <https://antigravity.google/docs/sdk/local-models>
- VS Code + GitHub Copilot Free: <https://code.visualstudio.com/docs/agent-customization/model-providers.md> · <https://code.visualstudio.com/docs/agents/run/agent-harnesses.md> · <https://code.visualstudio.com/docs/agent-customization/language-models.md> · <https://docs.github.com/en/copilot/get-started/plans> · <https://docs.github.com/en/copilot/concepts/billing/usage-based-billing-for-individuals>
- VSCodium: <https://vscodium.com/> · <https://github.com/VSCodium/vscodium/blob/master/docs/extensions.md> · <https://github.com/VSCodium/vscodium/releases>
- Zed: <https://zed.dev/pricing> · <https://zed.dev/docs/ai/plans-and-usage> · <https://zed.dev/docs/ai/use-api-access.md>
- Google Antigravity: <https://antigravity.google/pricing> · <https://antigravity.google/docs/plans> · <https://antigravity.google/docs/sdk/local-models>
- Kiro: <https://kiro.dev/pricing/> · <https://kiro.dev/faq/> · <https://kiro.dev/cli/> · <https://kiro.dev/docs/models.md>
- Devin Desktop (formerly Windsurf): <https://devin.ai/pricing> · <https://docs.devin.ai/desktop/accounts/quota.md> · <https://docs.devin.ai/desktop/devin-desktop-faq.md>
- Grok Build (formerly Cursor): <https://cursor.com/pricing> · <https://grok.com/pricing> · <https://docs.grok.com/build/agents-window/help/models-and-usage/api-keys.md> · <https://docs.grok.com/build/agents-window/models-and-pricing.md>
- Trae: <https://www.trae.ai/pricing> · <https://docs.trae.ai/ide/models>
- Qoder: <https://docs.qoder.com/account/pricing.md> · <https://docs.qoder.com/qoder/custom-models.md>
- Eclipse Theia IDE: <https://theia-ide.org/docs/user_ai/> · <https://github.com/eclipse-theia/theia/releases>
- Visual Studio Community: <https://devblogs.microsoft.com/visualstudio/visual-studio-september-update-power-your-workflow-with-your-model>
- Kilo Code: <https://kilo.ai/docs/providers/openai-compatible> · <https://kilo.ai/docs/code-with-ai/agents/custom-models> · <https://kilo.ai/docs/code-with-ai/platforms/cli> · <https://kilo.ai/docs/getting-started/using-kilo-for-free> · <https://github.com/Kilo-Org/kilocode>
- Cline: <https://docs.cline.bot/provider-config/openai-compatible.md> · <https://docs.cline.bot/getting-started/free-models.md> · <https://docs.cline.bot/cli/cli-reference.md> · <https://docs.cline.bot/running-models-locally/overview>
- Continue: <https://github.com/continuedev/continue> · <https://github.com/continuedev/continue/releases> · <https://docs.continue.dev/reference> · <https://docs.continue.dev/cli/quickstart>
- llama.vscode: <https://github.com/ggml-org/llama.vscode> · <https://raw.githubusercontent.com/ggml-org/llama.vscode/master/README.md> · <https://raw.githubusercontent.com/ggml-org/llama.vscode/master/package.json>
- JetBrains AI Assistant: <https://www.jetbrains.com/help/ai-assistant/licensing-and-subscriptions.html> · <https://www.jetbrains.com/help/ai-assistant/use-custom-models.html>
- bolt.new: <https://bolt.new/pricing>
- Lovable: <https://lovable.dev/pricing>
- v0 by Vercel: <https://v0.app/pricing>
- Google AI Studio (Build mode): <https://ai.google.dev/gemini-api/docs/aistudio-build-mode>
- Same.new: <https://docs.same.new/usage/pricing.md> · <https://docs.same.new/usage/tokens.md>
- Dyad: <https://www.dyad.sh/> · <https://www.dyad.sh/docs/guides/ai-models/custom-models> · <https://github.com/dyad-sh/dyad> · <https://github.com/dyad-sh/dyad/blob/main/LICENSE>
- bolt.diy: <https://github.com/stackblitz-labs/bolt.diy> · <https://github.com/stackblitz-labs/bolt.diy/blob/main/.env.example> · <https://github.com/stackblitz-labs/bolt.diy/blob/main/app/lib/modules/llm/providers/openai-like.ts>
- Ollama: <https://docs.ollama.com/context-length> · <https://docs.ollama.com/faq.md> · <https://docs.ollama.com/api/openai-compatibility.md> · <https://ollama.com/pricing>
- LM Studio: <https://lmstudio.ai/docs/developer/openai-compat> · <https://lmstudio.ai/docs/developer/openai-compat/tools> · <https://lmstudio.ai/docs/cli/local-models/load> · <https://lmstudio.ai/blog/free-for-work> · <https://lmstudio.ai/app-terms>
- llama.cpp: <https://github.com/ggml-org/llama.cpp/blob/master/README.md> · <https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md> · <https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md> · <https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md>
- Jan: <https://www.jan.ai/docs/desktop/api-server> · <https://github.com/janhq/jan> · <https://raw.githubusercontent.com/janhq/jan/main/LICENSE>
- GitHub Free: <https://github.com/pricing> · <https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions>
- GitHub Codespaces: <https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-codespaces/about-billing-for-github-codespaces> · <https://github.com/pricing>
- GitHub Pages: <https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits>
- Vercel Hobby: <https://vercel.com/docs/plans/hobby> · <https://vercel.com/docs/limits> · <https://vercel.com/docs/cron-jobs/usage-and-pricing> · <https://vercel.com/legal/terms>
- Netlify Free: <https://www.netlify.com/pricing/> · <https://www.netlify.com/pdf/self-serve-subscription-agreement.pdf>
- Cloudflare Workers: <https://developers.cloudflare.com/workers/platform/limits/> · <https://developers.cloudflare.com/workers/platform/pricing/> · <https://developers.cloudflare.com/pages/platform/limits/>
- Render: <https://render.com/docs/free> · <https://render.com/pricing>
- Railway Free: <https://docs.railway.com/pricing/free-plan> · <https://railway.com/pricing>
- Fly.io Free: <https://fly.io/docs/about/free-plan/> · <https://fly.io/docs/about/pricing/>
- AWS Amplify Basic: <https://aws.amazon.com/amplify/pricing/>
- Coolify (self-hosted): <https://coolify.io/docs/get-started/introduction> · <https://coolify.io/docs/get-started/installation> · <https://github.com/coollabsio/coolify>
- Supabase Free: <https://supabase.com/pricing> · <https://supabase.com/docs/guides/auth/rate-limits>
- Neon Free: <https://neon.com/pricing> · <https://neon.com/docs/introduction/plans>
- Prisma Postgres Free: <https://www.prisma.io/pricing> · <https://www.prisma.io/docs/postgres/getting-started.md>
- Turso Free: <https://turso.tech/pricing> · <https://supabase.com/blog/supabase-is-acquiring-turso>
- Cloudflare D1: <https://developers.cloudflare.com/d1/platform/pricing/> · <https://developers.cloudflare.com/d1/platform/limits/>
- Cloudflare Workers KV: <https://developers.cloudflare.com/kv/platform/pricing/> · <https://developers.cloudflare.com/kv/platform/limits/>
- Firebase Spark: <https://firebase.google.com/pricing>
- Appwrite Cloud Free: <https://appwrite.io/pricing> · <https://appwrite.io/docs/advanced/billing/free> · <https://appwrite.io/changelog/entry/2026-01-08>
- Convex Free: <https://www.convex.dev/pricing> · <https://docs.convex.dev/production/state/limits>
- MongoDB Atlas Free cluster: <https://www.mongodb.com/pricing> · <https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/>
- Upstash Redis Free: <https://upstash.com/pricing/redis> · <https://upstash.com/docs/redis/help/faq>
- PocketBase (self-hosted): <https://pocketbase.io/docs/> · <https://github.com/pocketbase/pocketbase/releases/tag/v0.40.6>
- Clerk Hobby: <https://clerk.com/pricing> · <https://clerk.com/docs/guides/development/deployment/production>
- WorkOS AuthKit: <https://workos.com/pricing> · <https://workos.com/docs/authkit/nextjs>
- Cloudflare R2: <https://developers.cloudflare.com/r2/pricing/> · <https://www.cloudflare.com/developer-platform/products/r2/>
- Resend Free: <https://resend.com/pricing> · <https://resend.com/docs/knowledge-base/account-quotas-and-limits>
- Google Cloud Free Tier: <https://cloud.google.com/free/docs/free-cloud-features>
- Oracle Cloud Always Free: <https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm> · <https://www.oracle.com/cloud/free/faq/>
- Sentry Developer: <https://sentry.io/pricing/>
- is-a.dev: <https://github.com/is-a-dev/register> · <https://docs.is-a.dev/>
- Ornith 9B: <https://ollama.com/library/ornith/tags> · <https://ollama.com/library/ornith>
- Qwen3.5 4B: <https://ollama.com/library/qwen3.5/tags>
- Qwen3.5 9B: <https://ollama.com/library/qwen3.5/tags>
- MiMo-V2.6 9B: <https://ollama.com/library/mimo-v2.6/tags> · <https://ollama.com/library/mimo-v2.6>
- Gemma 4 12B: <https://ollama.com/library/gemma4/tags> · <https://thinkingmachines.ai/model-card/inkling-2-mini/>
- gpt-oss 20B: <https://ollama.com/library/gpt-oss/tags>
- Qwen3.8 27B: <https://ollama.com/library/qwen3.8/tags> · <https://huggingface.co/Qwen/Qwen3.8-27B> · <https://andrew.ooo/answers/best-local-coding-model-for-32gb-mac-or-gpu-2026/> · <https://haimaker.ai/blog/best-ollama-models-for-coding-agents>
- Qwen3-Coder 30B: <https://ollama.com/library/qwen3-coder/tags> · <https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct> · <https://kilo.ai/docs/ai-providers/ollama>
- Qwen3.6 35B-A3B: <https://ollama.com/library/qwen3.6/tags>
- Devstral Small 2 24B: <https://ollama.com/library/devstral-small-2/tags>
- Qwen3-Coder-Next 80B: <https://ollama.com/library/qwen3-coder-next/tags> · <https://ollama.com/library/qwen3-coder-next>
