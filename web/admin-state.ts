/**
 * Whether this gateway serves the S8 admin routes (`/app/api/meta` says `admin: true`). Pages wait for the
 * answer before asking those routes, so a plane without them never sees a request it would 404. A sign-in
 * in an open page asks /meta again and replaces the answer.
 */
let resolveFirst: ((available: boolean) => void) | undefined;
let known = new Promise<boolean>((resolve) => {
  resolveFirst = resolve;
});
let available = false;

export function setAdminAvailable(value: boolean): void {
  available = value;
  if (resolveFirst !== undefined) {
    resolveFirst(value);
    resolveFirst = undefined;
  } else known = Promise.resolve(value);
}

/** Resolves once /meta answered (false without a session or without admin routes). */
export function whenAdmin(): Promise<boolean> {
  return known;
}

export function hasAdmin(): boolean {
  return available;
}
