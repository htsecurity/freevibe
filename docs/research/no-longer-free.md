# No longer free (or no longer usable)

Things that beginner guides from 2025 still recommend, but that freevibe leaves out of its catalog because there is no real $0 path for coding today, or because the project is discontinued. Checked on 2026-12-03 and 2026-12-04. One line each: name, what changed, date when known, source.

## AI model APIs

- **GitHub Models**: fully retired, including the playground, model catalog, inference API and BYOK. 2026-07-30. https://docs.github.com/en/github-models
- **Mistral La Plateforme (API, Codestral)**: the free API tier closed; Free-mode keys get HTTP 402 (code 2314) until you prepay or subscribe. Free mode now only covers Vibe and Studio. November 2026. https://docs.mistral.ai/deployment/ai-studio/tier
- **Cerebras Inference**: no permanent free tier; the $5 trial credit lasts 30 days and needs a verified payment method. Date not confirmed. https://inference-docs.cerebras.ai/support/rate-limits
- **Hugging Face Inference Providers**: free accounts get no monthly credits; you have to buy credits. 2026 (exact date not confirmed). https://huggingface.co/docs/inference-providers/pricing
- **Together AI**: no free trial; a $15 minimum credit purchase is required before you can create API keys. Date not confirmed. https://docs.together.ai/docs/billing
- **DeepSeek API**: pay-as-you-go only, with no documented free allowance (cheap, but not free). Date not confirmed. https://api-docs.deepseek.com/quick_start/pricing
- **Moonshot AI (Kimi API)**: a minimum $1 recharge is required to start using the API. Date not confirmed. https://platform.moonshot.ai/docs/pricing/limits
- **Chutes**: no free tier; you have to top up. Date not confirmed. https://chutes.ai/pricing
- **Fireworks AI**: no permanent free tier; accounts without a payment method or credits are limited to 10 requests/minute. Signup credit reportedly dropped around 2026-10-22 (third-party). https://docs.fireworks.ai/guides/quotas_usage/account-quotas
- **Ollama Cloud**: every cloud-model token is billed ("Pay as you go, $0" only means no subscription). Running models locally with Ollama stays free. The last cloud model labelled free reportedly went paid on 2026-11-21 (third-party report). https://ollama.com/pricing
- **OVHcloud AI Endpoints (anonymous access)**: the docs promise 2 requests/minute per IP without a key, but on 2026-12-04 the live endpoint answered `x-ratelimit-limit-year: 1`, i.e. one request per model per year per IP. Keyed access needs a payment method. https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-capabilities.md

## Coding agents, editors and extensions

- **Gemini CLI**: no free tier for individuals; "Login with Google" free access moved to Antigravity CLI (which is in the catalog). 2026-06-18. https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/
- **Gemini Code Assist for individuals (IDE extensions)**: stopped serving the free individual, AI Pro and AI Ultra tiers. 2026-06-18. https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals
- **Qwen Code free Qwen OAuth tier**: cut to 100 requests/day on 2026-04-13, then closed on 2026-04-15. The CLI itself is still free with your own endpoint and stays in the catalog. https://github.com/QwenLM/qwen-code/issues/3203
- **Roo Code**: shut down; the repository is archived (last release v3.54.0) and the team moved to Roomote. Use Cline or Kilo Code instead. 2026-05-15. https://github.com/RooCodeInc/Roo-Code
- **Void editor**: deprecated; the repository is archived and gets no security updates. 2026-06-02. https://github.com/voideditor/void
- **PearAI**: left out as likely abandoned; its website answered HTTP 402 on 2026-12-03 and the organisation's repositories have had no activity since June 2026. https://github.com/trypear/pearai-app

## App builders

- **Firebase Studio**: new signups and workspaces disabled on 2026-06-22; the service shuts down on 2027-03-22. https://firebase.google.com/docs/studio/get-started
- **Replit (Agent)**: the free Starter plan is closed to new users, who get a 3-day Core trial instead. November 2026. https://docs.replit.com/billing/plans/starter-plan.md
- **Anything (formerly Create.xyz)**: building an app requires a paid plan. Date not confirmed. https://www.createanything.com/docs/account/subscriptions.md

## Hosting

- **Koyeb**: the free Starter plan is being removed for new users, who must start on Pro; Koyeb is joining Mistral AI. 2026-02-17. https://www.koyeb.com/blog/koyeb-is-joining-mistral-ai-to-build-the-future-of-ai-infrastructure
- **Deno Deploy**: the free tier still runs, but the service is being shut down (Deno is joining Cloudflare), so don't start new projects there. Announced 2026-10-09; sunset in April 2027. https://deno.com/blog/cloudflare
- **Hugging Face Spaces (Gradio and Docker)**: creating Spaces that run on compute now needs a paid plan; only static Spaces (and up to 2 ZeroGPU Gradio Spaces) stay free. Date not confirmed. https://huggingface.co/docs/hub/spaces-overview
