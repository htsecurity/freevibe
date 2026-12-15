import type { LiveProject } from "../live-project.js";

/**
 * Protect the interval between a deliberate submit and service.input. The hub cannot
 * infer this from a turn yet. Only the exact live session is held, never the path,
 * the account or credentials. An explicit close still takes precedence.
 */
const submitting = new WeakMap<LiveProject["session"], number>();

export function holdSubmission(session: LiveProject["session"]): () => void {
  submitting.set(session, (submitting.get(session) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const remaining = (submitting.get(session) ?? 1) - 1;
    if (remaining > 0) submitting.set(session, remaining);
    else submitting.delete(session);
  };
}

export const hasSubmission = (session: LiveProject["session"]): boolean => submitting.has(session);

/**
 * A three-way comparison can fill all ordinary project slots. Reserve one return to
 * its original, using only live references from the trusted, server-created group.
 * Names, manifests supplied by the browser and previous processes cannot qualify.
 */
const batches = new WeakMap<LiveProject, { readonly parent: string }>();

export function linkWorkingCopies(parent: string, projects: readonly LiveProject[]): void {
  if (projects.length !== 3 || new Set(projects).size !== 3) return;
  const batch = { parent };
  for (const project of projects) batches.set(project, batch);
}

export function canReturnToOriginal(root: string, projects: readonly LiveProject[]): boolean {
  const first = projects[0];
  const group = first && batches.get(first);
  return projects.length === 3 && group?.parent === root &&
    projects.every(project => batches.get(project) === group) &&
    projects.some(project => !project.idle());
}

// A delivery can be pending for several reasons. Only label it as an account
// check while the official client's status request is actually outstanding.
const verifying = new WeakMap<LiveProject, Set<{ session: string | undefined }>>();

export function checkingAccount(project: LiveProject): boolean {
  const checks=verifying.get(project);
  if (!checks) return false;
  const session=project.session.sessionId();
  return [...checks].some(check=>check.session===session);
}

export async function duringAccountLookup<T>(project: LiveProject, announce: () => void, check: () => Promise<T>): Promise<T> {
  const record={session:project.session.sessionId()};
  const checks=verifying.get(project)??new Set();
  verifying.set(project, checks);
  checks.add(record);
  try {
    announce();
    return await check();
  } finally {
    checks.delete(record);
    if (!checks.size) verifying.delete(project);
    announce();
  }
}
