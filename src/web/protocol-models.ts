/**
 * S7's wire types (web spec §2.6 ModelList, §8): shared by the server (model-list.ts) and the browser
 * client, so it holds types only and imports nothing.
 */

export type RecommendationGroupWire = "free" | "cheap" | "premium";
export type PrivacyClassWire = "yes" | "no" | "opt-out" | "unknown" | "local" | "leaves-machine";

export interface ModelRowWire {
  readonly ref: string;
  readonly name: string;
  readonly provider: string;
  readonly vendor: string;
  readonly free: boolean;
  readonly inPer1M: number;
  readonly outPer1M: number;
  readonly priceGuessed?: true;
  readonly priceUnknown?: true;
  readonly context?: number;
  /** Measured coding score (the ★), absent when nothing measured it. */
  readonly score?: number;
  readonly top: boolean;
  readonly isNew: boolean;
  readonly expiresSoon: boolean;
  readonly superseded: boolean;
  readonly tools: boolean;
  readonly reasoning: boolean;
  readonly chinese: boolean;
  readonly keyState: "key" | "keyless" | "local";
  readonly group: RecommendationGroupWire;
  readonly privacy?: PrivacyClassWire;
}

export interface RouteRowWire {
  readonly ref: string;
  readonly enabled: boolean;
}

export interface ModelListWire {
  readonly recommended: readonly { readonly group: RecommendationGroupWire; readonly model: ModelRowWire }[];
  readonly routes: readonly RouteRowWire[];
  readonly models: readonly ModelRowWire[];
  readonly connectOffers: readonly ModelRowWire[];
  readonly total: number;
  /** The session's model, when a project was named. */
  readonly current?: string;
}
