import type { Localized } from "../../catalog/schema.js";
import { clineSteps } from "../targets/cline.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, type PlanContext } from "../types.js";

export const EXTENSION_KEYS = ["kilo", "cline", "continue"] as const;
export type ExtensionKey = (typeof EXTENSION_KEYS)[number];

export interface ExtensionSpec {
  key: ExtensionKey;
  name: string;
  /** Same id on the VS Marketplace and Open VSX (checked against both on 2026-12-04). */
  id: string;
  maintained: boolean;
  steps: (ctx: Pick<PlanContext, "baseUrl" | "token" | "alias">) => Localized[];
}

function kiloSteps(ctx: Pick<PlanContext, "baseUrl" | "token" | "alias">): Localized[] {
  return [
    {
      en: 'Open Kilo Code → Settings → Providers → Custom provider → Provider API "OpenAI Compatible".',
      es: 'Abre Kilo Code → Settings → Providers → Custom provider → Provider API "OpenAI Compatible".',
    },
    { en: `Base URL: ${ctx.baseUrl}`, es: `Base URL: ${ctx.baseUrl}` },
    { en: `API key: ${ctx.token}`, es: `API key: ${ctx.token}` },
    { en: `Model: ${ctx.alias} (or press "Fetch models")`, es: `Modelo: ${ctx.alias} (o pulsa "Fetch models")` },
    { en: `Context window: ${CONTEXT_WINDOW} · Max output: ${MAX_OUTPUT_TOKENS}`, es: `Ventana de contexto: ${CONTEXT_WINDOW} · Salida máxima: ${MAX_OUTPUT_TOKENS}` },
  ];
}

function continueSteps(): Localized[] {
  return [
    {
      en: "Run: freevibe configure continue   (writes ~/.continue/config.yaml with the freevibe models)",
      es: "Ejecuta: freevibe configure continue   (escribe ~/.continue/config.yaml con los modelos de freevibe)",
    },
    { en: 'Then pick "freevibe coder" in the Continue panel.', es: 'Después elige "freevibe coder" en el panel de Continue.' },
  ];
}

export const EXTENSIONS: Readonly<Record<ExtensionKey, ExtensionSpec>> = {
  kilo: { key: "kilo", name: "Kilo Code", id: "kilocode.kilo-code", maintained: true, steps: kiloSteps },
  cline: { key: "cline", name: "Cline", id: "saoudrizwan.claude-dev", maintained: true, steps: clineSteps },
  continue: { key: "continue", name: "Continue", id: "continue.continue", maintained: false, steps: continueSteps },
};

export function isExtensionKey(value: string): value is ExtensionKey {
  return (EXTENSION_KEYS as readonly string[]).includes(value);
}
