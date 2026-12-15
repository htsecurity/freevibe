/** This module is used both in the editor and in the downloaded app. Keep it self-contained. */
export type AppKind = "plans" | "split" | "timer" | "booking";
export type Skin = "berry" | "mint" | "sun";
export type MiniSpec = {
  v: 1;
  lang: "es" | "en";
  kind: AppKind;
  title: string;
  skin: Skin;
} & (
  | { kind: "plans"; items: string[] }
  | { kind: "split"; cents: number; people: number }
  | { kind: "timer"; minutes: number }
  | { kind: "booking"; slots: string[]; busy: string[] }
);

export function readMoney(value: string): number | undefined {
  const match = /^([0-9]{1,5})(?:[,.]([0-9]{1,2}))?$/u.exec(value.trim());
  if (!match) return;
  const amount = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return amount > 0 ? amount : undefined;
}

export function bills(cents: number, people: number): number[] {
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 9_999_999 ||
      !Number.isSafeInteger(people) || people < 2 || people > 50) return [];
  const low = Math.floor(cents / people);
  return Array.from({length:people},(_,i) => low + Number(i < cents % people));
}

/** The wheel starts at twelve o'clock. Add four complete revolutions, then land on a sector's center. */
export function turn(angle: number, index: number, count: number): number {
  return 1440 + angle + ((360 - index * (360 / count) - angle % 360 + 360) % 360);
}
