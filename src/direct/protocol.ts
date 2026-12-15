/** Numeric, aggregate-only analytics shared with the web client. */
export type Source="codex"|"claude"|"agy"|"grok"|"opencode"|"muse"|"gateway";
export type Period=1|7|30;
export interface Totals {
  input:number;output:number;cached:number;usd:number;reports:number;priced:number;
  tokens:number[];cost:number[];
  /** A client completed a turn without publishing a token count. Excluded from token and price sums. */
  unmetered?:number;
  /** A subset of the totals, never added again. */
  guardian?: {reports:number;tokens:number;priced:number;usd:number};
}
export interface Activity {
  now:number;days:Period;partial:boolean;data:Record<Source,Totals>;
}
