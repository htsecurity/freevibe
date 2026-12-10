/**
 * How many single-character edits turn `a` into `b`: an insert, a delete, a replacement, or swapping two
 * neighbouring characters (so `modle` is one edit from `model`). Used for "did you mean" suggestions.
 */
export function editDistance(a: string, b: string): number {
  let beforePrevious: readonly number[] = [];
  let previous: readonly number[] = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const edit = Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      row.push(swapped ? Math.min(edit, (beforePrevious[j - 2] ?? 0) + 1) : edit);
    }
    beforePrevious = previous;
    previous = row;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}

/** The candidate closest to `typed` within `limit` edits (ties: the earliest candidate), or undefined. */
export function closestName(typed: string, candidates: readonly string[], limit: number): string | undefined {
  const scored = candidates.map((candidate, index) => ({ candidate, index, distance: editDistance(typed.toLowerCase(), candidate.toLowerCase()) }));
  return scored.filter((item) => item.distance <= limit).sort((x, y) => x.distance - y.distance || x.index - y.index)[0]?.candidate;
}
