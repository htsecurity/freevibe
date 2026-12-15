/** Parallel projects stay on the ordinary /input, /events, /state, /prompts and /abort routes.
 * The browser never supplies a disk path, an executable, a diff or the bytes to apply. */
import { z } from "zod";
import { notingWrites } from "../../agent/service/project-writes.js";
import { readAppState, updateAppState, type AppState } from "../../app/app-state.js";
import { WEB_MAX_LIVE_PROJECTS } from "../hub.js";
import type { LiveProject } from "../live-project.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { ParallelReviews, publishReviewed } from "../project/parallel.js";
import { check, folderId, ParallelError, type FileAccess, type ParallelFault } from "../project/parallel-files.js";
import { linkWorkingCopies } from "../project/parallel-lifecycle.js";
import { isParallelRoot } from "../project/parallel-guard.js";
import { describeCopy, knownCopies, makeCopies, readCopy, removeCleanCopy, serialized, type Copy } from "../project/parallel-store.js";
import { projectPath } from "../schemas.js";
import { liveProject, pidOfRoute, viaHub } from "./project-access.js";
import type { PlaneServices, RouteContext, RouteSpec } from "./types.js";

const messages = {
  busy: { es: "Espera a que termine el trabajo o detén la tarea antes de continuar.", en: "Wait for the work to finish or stop the task first." },
  large: { es: "Elige una carpeta más pequeña. Cada copia admite hasta 600 archivos de texto y 4 MiB en total.", en: "Choose a smaller folder. A copy accepts up to 600 text files and 4 MiB in total." },
  conflict: { es: "La versión ha cambiado o la revisión ha caducado. Vuelve a comparar los archivos.", en: "The version changed or the review expired. Compare the files again." },
  unsafe: { es: "No puedo usar esta carpeta o archivo de forma segura. Revisa los permisos y enlaces del proyecto.", en: "This folder or file cannot be used safely. Check project permissions and links." },
  missing: { es: "Abre el proyecto original de confianza y comprueba que la copia siga disponible.", en: "Open the trusted original project and check that the copy is still available." },
  full: { es: "Se alcanzó el límite de copias locales. Quita alguna copia que ya no uses.", en: "Local copy limit reached. Remove an unused copy." },
} satisfies Record<ParallelFault, { es: string; en: string }>;
const ready = z.strictObject({ count: z.union([z.literal(2), z.literal(3)]), confirm: z.literal(true) });
const confirm = z.strictObject({ confirm: z.literal(true) });
const applyBody = confirm.extend({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) });
const empty = z.strictObject({});
const books = new WeakMap<PlaneServices, ParallelReviews>();
const preparing = new WeakSet<LiveProject>();

function owner(c: RouteContext) {
  const key = c.session?.key;
  check(key && c.services.auth.hasLiveSession(key));
  const live = () => c.services.auth.hasLiveSession(key) && !c.res.destroyed;
  const reviews = books.get(c.services) ?? new ParallelReviews();
  books.set(c.services, reviews);
  return { key, live, reviews };
}
function trusted(state: AppState, path: string): boolean {
  return state.privacyAck && state.trustedFolders[path] === true;
}
function idle(project: LiveProject | undefined): boolean {
  return !project || (!project.chatOnly && project.idle() && !project.session.service.sandbox.current());
}
function access(c: RouteContext, live: () => boolean, ...ids: string[]): FileAccess {
  const project = (id: string) => c.services.hub.live(id);
  return {
    live: () => live() && ids.every(id => idle(project(id))),
    redact: text => ids.reduce((s, id) => project(id)?.session.redact(s) ?? s, c.services.redact(text)),
  };
}

async function prepare(c: RouteContext) {
  const { count } = requireValid(ready, c.body);
  const { live } = owner(c);
  const project = liveProject(c);
  const { hub } = c.services;
  check(!project.chatOnly && !isParallelRoot(project.root) && trusted(await readAppState(), project.root));
  check(!preparing.has(project) && idle(project) &&
    hub.liveProjects().filter(p => p.chatOnly || !p.idle()).length + count <= WEB_MAX_LIVE_PROJECTS, "busy");
  const current = () => live() && hub.live(project.pid) === project;
  preparing.add(project);
  try {
    project.touch();
    const settings = access(c, current, project.pid);
    const copies = await makeCopies(project.root, count, settings);
    // The creation click accepts precisely these newly generated copies of the already trusted
    // folder. No agent grants, native-client permissions or global Auto preferences are inherited.
    await updateAppState(state => {
      check(settings.live() && trusted(state, project.root), "busy");
      const trustedFolders = { ...state.trustedFolders };
      for (const copy of copies) trustedFolders[copy.root] = true;
      return { ...state, trustedFolders };
    });
    for (const copy of copies) {
      // The third copy can legitimately park the now idle original.
      check(live(), "busy");
      check(await folderId(copy.root, true) === copy.manifest.copyId, "missing");
      const opened = await viaHub(() => hub.open({ path: copy.root }));
      check(opened.status === "open" && opened.pid === copy.pid, "missing");
    }
    const working = copies.flatMap(copy => {
      const currentCopy = hub.live(copy.pid);
      return currentCopy?.root === copy.root ? [currentCopy] : [];
    });
    linkWorkingCopies(project.root, working);
    return { copies: copies.map(describeCopy) };
  } finally { preparing.delete(project); }
}

async function list(c: RouteContext) {
  const { live } = owner(c);
  const copies = await knownCopies(live);
  const state = await readAppState();
  return { copies: copies.filter(copy => trusted(state, copy.root)).map(describeCopy) };
}

async function pair(c: RouteContext, live: () => boolean) {
  const copy = await readCopy(pidOfRoute(c), live);
  const parent = await c.services.hub.rootOf(copy.manifest.parentPid);
  const state = await readAppState();
  check(parent && !isParallelRoot(parent) && trusted(state, parent) && trusted(state, copy.root), "missing");
  check(await folderId(parent) === copy.manifest.parentId, "missing");
  return { copy, parent };
}
async function reopen(c: RouteContext) {
  requireValid(empty, c.body);
  const { live } = owner(c);
  const { copy } = await pair(c, live);
  check(live(), "busy");
  const response = await viaHub(() => c.services.hub.open({ path: copy.root, continueLast: true }));
  check(response.status === "open" && response.pid === copy.pid, "missing");
  return describeCopy(copy);
}
async function review(c: RouteContext) {
  requireValid(empty, c.body);
  const { key, reviews, live } = owner(c);
  const { copy, parent } = await pair(c, live);
  return reviews.review(key, copy, parent, access(c, live, copy.pid, copy.manifest.parentPid));
}

async function readyOriginal(c: RouteContext, copy: Copy, parent: string) {
  const hub = c.services.hub;
  const pid = copy.manifest.parentPid;
  if (!hub.live(pid)) {
    const opened = await viaHub(() => hub.open({ pid, continueLast: true }));
    check(opened.status === "open" && opened.pid === pid, "missing");
  }
  const project = hub.live(pid);
  check(project && project.root === parent, "missing");
  return project;
}

async function apply(c: RouteContext,keep=false) {
  const { token } = requireValid(applyBody, c.body);
  const { key, reviews, live } = owner(c);
  const approved = reviews.take(key, pidOfRoute(c), token);
  check(!!approved.keep===keep,"conflict");
  const { parentPid } = approved;
  return serialized(parentPid, async () => {
    const { copy, parent } = await pair(c, live);
    check(copy.manifest.parentPid === parentPid && live(), "missing");
    const source = await readyOriginal(c, copy, parent);
    const allowed = () => live() && Date.now() < approved.until && c.services.hub.live(parentPid) === source;
    const settings = access(c, allowed, copy.pid, parentPid);
    check(settings.live(), "busy");
    source.touch();
    const service = source.session.service;
    const diff = await notingWrites(service.changes, beforeWrite =>
      publishReviewed(copy, parent, approved, settings, beforeWrite), () => true);
    service.recordNativeChanges([diff]);
    return { applied: true, parentPid, path: diff.path };
  });
}

async function remove(c: RouteContext) {
  requireValid(confirm, c.body);
  const { live } = owner(c);
  const pid = pidOfRoute(c);
  const { hub } = c.services;
  const initial = await readCopy(pid, live);
  return serialized(initial.manifest.parentPid, async () => {
    const copy = await readCopy(pid, live);
    check(copy.manifest.copyId === initial.manifest.copyId && trusted(await readAppState(), copy.root), "missing");
    const closed = () => live() && !hub.live(pid);
    check(closed() && !(await hub.projects()).some(p => p.pid === pid && p.live !== "closed"), "busy");
    await removeCleanCopy(copy, access(c, closed));
    await updateAppState(state => {
      const trustedFolders = { ...state.trustedFolders };
      const projectModels = { ...state.projectModels };
      Reflect.deleteProperty(trustedFolders, copy.root);
      Reflect.deleteProperty(projectModels, copy.root);
      return { ...state, trustedFolders, projectModels, recentProjects: state.recentProjects?.filter(item => item.root !== copy.root) };
    });
    return { removed: true };
  });
}

function route(method: RouteSpec["method"], path: RouteSpec["path"], work: (c: RouteContext) => Promise<unknown>): RouteSpec {
  return { method, path, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: async c => {
    try {
      const result = await work(c);
      if (!c.session || !c.services.auth.hasLiveSession(c.session.key)) throw new ParallelError("missing");
      sendOk(c.res, result);
    } catch (error) {
      if (error instanceof PlaneError) throw error;
      const reason = error instanceof ParallelError ? error.reason : "unsafe";
      throw new PlaneError(409, reason === "busy" ? "busy" : "refused", messages[reason]);
    }
  } };
}

export const PARALLEL_ROUTES: readonly RouteSpec[] = [
  route("GET", "/app/api/parallel", list),
  route("POST", projectPath("parallel"), prepare),
  route("POST", projectPath("parallel/open"), reopen),
  route("POST", projectPath("parallel/review"), review),
  route("POST", projectPath("parallel/apply"), apply),
  route("POST", projectPath("parallel/keep"), c=>apply(c,true)),
  route("POST", projectPath("parallel/remove"), remove),
];
