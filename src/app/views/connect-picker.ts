import type { Provider } from "../../catalog/schema.js";
import type { TargetContext } from "../../gateway/targets.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { hasKey, isReady } from "../../providers/readiness.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { label, type ViewContext } from "./format.js";

/** One key for free models and every paid model with its price: the first row of the picker. */
export const RECOMMENDED_PROVIDER = "openrouter";
/** /conectar page 1 (Task 9): three free providers worth connecting first; the full list is behind «Ver todos…». */
export const RECOMMENDED_CONNECT: readonly string[] = ["openrouter", "gemini", "groq"];
/** Page 1's last row: today's full list. */
export const ALL_PROVIDERS = "__all__";
/** Paid providers shown first, cheapest first; the rest follow by catalog rank. */
const PAID_FIRST: readonly string[] = ["deepseek", "anthropic", "openai"];
export const CUSTOM_API = "custom";
const NAME_COLUMN = 21;
const TIER_COLUMN = 12;

export type ConnectTier = "free" | "free-paid" | "paid" | "local";
export type ConnectStatus = "ready" | "keyless" | "needs-key" | "local-ready" | "local-setup";

/**
 * What a key gives you. Providers whose live list mixes free and priced models (the OpenRouter
 * format, filtered to `:free` today) also sell the paid ones with the same key.
 */
export function connectTier(provider: Pick<Provider, "kind" | "tier" | "freeFilter">): ConnectTier {
  if (provider.kind === "local" || provider.tier === "local") return "local";
  if (provider.tier === "paid") return "paid";
  if (provider.tier === "hybrid" || provider.freeFilter === "openrouter-free") return "free-paid";
  return "free";
}

export function connectStatus(provider: Provider, ctx: TargetContext): ConnectStatus {
  if (provider.kind === "local") return isReady(provider, ctx) ? "local-ready" : "local-setup";
  if (hasKey(provider, ctx) || (isReady(provider, ctx) && provider.keyEnv === undefined)) return "ready";
  if (provider.keyOptional) return "keyless";
  return "needs-key";
}

function byRank(a: Provider, b: Provider): number {
  return a.rank - b.rank;
}

function paidOrder(a: Provider, b: Provider): number {
  const rank = (provider: Provider): number => {
    const index = PAID_FIRST.indexOf(provider.id);
    return index < 0 ? PAID_FIRST.length : index;
  };
  return rank(a) - rank(b) || byRank(a, b);
}

/** Recommended first, then free tiers, paid APIs, local runtimes. Every provider stays listed. */
export function connectOrder(providers: readonly Provider[]): Provider[] {
  const recommended = providers.filter((provider) => provider.id === RECOMMENDED_PROVIDER);
  const rest = providers.filter((provider) => provider.id !== RECOMMENDED_PROVIDER);
  const cloud = rest.filter((provider) => provider.kind === "cloud");
  const free = cloud.filter((provider) => provider.tier === "free").sort(byRank);
  const paid = cloud.filter((provider) => provider.tier !== "free").sort(paidOrder);
  const local = rest.filter((provider) => provider.kind === "local").sort(byRank);
  return [...recommended, ...free, ...paid, ...local];
}

function padded(text: SafeText, width: number): SafeText {
  return joinSafe([text, spaces(Math.max(1, width - textWidth(text)))]);
}

function tierTag(tier: ConnectTier, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  switch (tier) {
    case "free": return style.green(ui({ en: "free", es: "gratis" }));
    case "free-paid": return style.cyan(ui({ en: "free+paid", es: "gratis+pago" }));
    case "paid": return style.yellow(ui({ en: "paid", es: "pago" }));
    case "local": return style.green(ui({ en: "local", es: "local" }));
  }
}

function statusTag(status: ConnectStatus, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  switch (status) {
    case "ready": return style.green(ui({ en: "✓ ready", es: "✓ lista" }));
    case "keyless": return style.green(ui({ en: "✓ works without a key", es: "✓ funciona sin clave" }));
    case "needs-key": return style.dim(ui({ en: "add key", es: "añadir clave" }));
    case "local-ready": return style.green(ui({ en: "✓ model chosen", es: "✓ modelo elegido" }));
    case "local-setup": return style.dim(ui({ en: "set up", es: "configurar" }));
  }
}

function providerOption(provider: Provider, ctx: TargetContext, view: ViewContext): ChoiceOption<string> {
  const tier = tierTag(connectTier(provider), view);
  const status = statusTag(connectStatus(provider, ctx), view);
  if (provider.id === RECOMMENDED_PROVIDER) {
    const head = view.theme.style.accent(uiFormat(
      { en: "Recommended · {p} — 1 key: free and paid models with prices", es: "Recomendado · {p} — 1 clave: modelos gratis y de pago con precio" },
      { p: label(provider.name, 30) },
    ));
    return { label: head, value: provider.id, detail: joinSafe([tier, spaces(2), status]) };
  }
  // Two cells narrower than the column, so a cut name ("…") still leaves a gap.
  const name = label(provider.name, NAME_COLUMN - 2);
  return { label: joinSafe([padded(name, NAME_COLUMN), padded(tier, TIER_COLUMN), status]), value: provider.id };
}

/** The /conectar rows, in connectOrder, with the custom API last. */
export function connectPickerOptions(ctx: TargetContext, view: ViewContext): ChoiceOption<string>[] {
  const rows = connectOrder(ctx.catalog.providers).map((provider) => providerOption(provider, ctx, view));
  const custom = joinSafe([
    view.theme.style.accent(padded(ui({ en: "+ Custom API", es: "+ API personalizada" }), NAME_COLUMN)),
    view.theme.style.dim(ui({ en: "any OpenAI- or Anthropic-compatible URL", es: "cualquier URL compatible con OpenAI o Anthropic" })),
  ]);
  return [...rows, { label: custom, value: CUSTOM_API }];
}

const PAGE_COPY = {
  title: { en: "Connect a provider", es: "Conectar un proveedor" },
  all: { en: "See all…", es: "Ver todos…" },
  hint: { en: "↑↓ Enter · Esc close", es: "↑↓ Enter · Esc cerrar" },
  free: { en: "free", es: "gratis" },
  freePaid: { en: "free and paid", es: "gratis y de pago" },
  needsKey: { en: "needs a key", es: "necesita clave" },
} as const;

/** A page-1 row in plain words: «Groq · gratis · necesita clave». */
function recommendedOption(provider: Provider, view: ViewContext): ChoiceOption<string> {
  const { style } = view.theme;
  const tier = connectTier(provider) === "free-paid" ? ui(PAGE_COPY.freePaid) : ui(PAGE_COPY.free);
  const sep = style.dim(ui({ en: " · ", es: " · " }));
  return { label: joinSafe([label(provider.name, NAME_COLUMN * 2), sep, style.green(tier), sep, style.dim(ui(PAGE_COPY.needsKey))]), value: provider.id };
}

/**
 * /conectar page 1: the RECOMMENDED_CONNECT providers not connected yet, in that order, then «Ver todos…»;
 * undefined when all of them are connected (the caller opens the full list). No Cancel row: Esc closes it.
 */
export function recommendedConnectPrompt(ctx: TargetContext, view: ViewContext): ChoicePrompt<string | undefined> | undefined {
  const providers = RECOMMENDED_CONNECT
    .map((id) => ctx.catalog.providers.find((provider) => provider.id === id))
    .filter((provider): provider is Provider => provider !== undefined && connectStatus(provider, ctx) === "needs-key");
  if (providers.length === 0) return undefined;
  return {
    title: ui(PAGE_COPY.title),
    body: [],
    options: [...providers.map((provider) => recommendedOption(provider, view)), { label: ui(PAGE_COPY.all), value: ALL_PROVIDERS }],
    initialIndex: 0,
    cancelValue: undefined,
    tone: "normal",
    hint: ui(PAGE_COPY.hint),
  };
}

/** "No conozco «x». Proveedores: openrouter, gemini, …" for /conectar <unknown>. */
export function unknownProviderText(id: string, providers: readonly Provider[]): SafeText {
  const ids = [...connectOrder(providers).map((provider) => provider.id), CUSTOM_API].join(", ");
  return uiFormat(
    { en: "Unknown provider “{id}”. Choose one of: {ids}", es: "No conozco el proveedor «{id}». Elige uno de: {ids}" },
    { id: label(id, 40), ids: label(ids, 400) },
  );
}
