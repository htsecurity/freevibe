/**
 * Price tiers shared by the model picker and the context window (A3 item 5). A paid model whose output
 * costs more than this per 1M tokens is a flagship ("premium"): the picker labels it so, and a session
 * sizes its window by cost (session-window.ts premiumWindow) instead of the paid token cap.
 */
export const FLAGSHIP_OUTPUT_PER_1M = 3;

/** Paid, with a known output price above the flagship threshold. No price data → not premium. */
export function isPremiumPrice(price: { readonly isFree: boolean; readonly outputPer1M?: number }): boolean {
  return !price.isFree && price.outputPer1M !== undefined && price.outputPer1M > FLAGSHIP_OUTPUT_PER_1M;
}
