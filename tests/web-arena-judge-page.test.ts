/**
 * The results page's judge panel driven through the real web/arena/page.ts and judge-panel.ts, on a
 * tiny fake DOM (the repo has no jsdom): where the keyboard focus goes after each answer, what the live
 * region announces while another view is on screen, and the preview reload while a paid judge reads.
 * The API, the shell and the other views are mocked; nothing is sent anywhere.
 */
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Deferred {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
}

const fake = vi.hoisted(() => {
  class FakeEl {
    id = "";
    textContent = "";
    readonly dataset: Record<string, string> = {};
    children: FakeEl[] = [];
    parent: FakeEl | undefined;
    readonly listeners = new Map<string, (() => void)[]>();
    constructor(readonly tag: string) {}
    get parentElement(): FakeEl | null { return this.parent ?? null; }
    addEventListener(type: string, listener: () => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
    click(): void { for (const listener of this.listeners.get("click") ?? []) listener(); }
    focus(): void { state.active = this; }
    contains(node: unknown): boolean { return node === this || this.children.some((child) => child.contains(node)); }
    find(id: string): FakeEl | null {
      if (this.id === id) return this;
      for (const child of this.children) {
        const found = child.find(id);
        if (found !== null) return found;
      }
      return null;
    }
    append(...nodes: unknown[]): void {
      for (const node of nodes) {
        if (!(node instanceof FakeEl)) continue;
        node.parent = this;
        this.children.push(node);
      }
    }
    /** Like the DOM: a focused node that leaves the document drops the focus to <body>. */
    private dropFocusFrom(node: FakeEl): void { if (node.contains(state.active)) state.active = state.body; }
    replaceChildren(...nodes: unknown[]): void {
      for (const child of this.children) this.dropFocusFrom(child);
      this.children = [];
      this.append(...nodes);
    }
    replaceWith(next: unknown): void {
      const parent = this.parent;
      if (parent === undefined || !(next instanceof FakeEl)) return;
      this.dropFocusFrom(this);
      parent.children = parent.children.map((child) => (child === this ? next : child));
      next.parent = parent;
      this.parent = undefined;
    }
    remove(): void { if (this.parent !== undefined) this.parent.children = this.parent.children.filter((child) => child !== this); }
    querySelector(): null { return null; }
    querySelectorAll(): readonly FakeEl[] { return []; }
    setAttribute(): void { /* attributes are not read here */ }
    removeAttribute(): void { /* attributes are not read here */ }
  }
  const body = new FakeEl("body");
  const state = {
    body,
    active: body as FakeEl,
    arenaBody: new FakeEl("main"),
    live: new FakeEl("p"),
    said: [] as string[],
    langListener: undefined as (() => void) | undefined,
    session: null as string | null,
    reloads: 0,
    contexts: {} as Record<string, { readonly frames: { readonly kind: string }; readonly judge: { readonly ask: (paid: boolean) => void; readonly choose: (ref: string) => void } }>,
    runs: {} as Record<string, unknown>,
    models: [] as (() => Promise<unknown>)[],
    judges: [] as ((value: unknown) => void)[],
    preview: { ok: false } as unknown,
  };
  return { FakeEl, state };
});

const { FakeEl, state } = fake;
type El = InstanceType<typeof FakeEl>;

vi.mock("../web/dom.js", () => ({
  byId: (id: string) => (id === "arena-live" ? fake.state.live : fake.state.arenaBody),
  el: (tag: string, props?: Record<string, unknown> | null, children?: readonly unknown[]) => {
    const node = new fake.FakeEl(tag);
    if (typeof props?.id === "string") node.id = props.id;
    if (typeof props?.text === "string") node.textContent = props.text;
    node.append(...(children ?? []));
    return node;
  },
  iconSpan: () => new fake.FakeEl("span"),
}));
vi.mock("../web/i18n.js", () => ({
  lang: () => "es",
  localized: (message: { readonly es?: string } | undefined) => message?.es ?? "",
  onLangChange: (listener: () => void) => { fake.state.langListener = listener; },
  t: (key: string, values?: Record<string, unknown>) => (values === undefined ? key : `${key} ${JSON.stringify(values)}`),
}));
vi.mock("../web/storage.js", () => ({
  sessionGet: () => fake.state.session,
  sessionSet: (_key: string, value: string) => { fake.state.session = value; return true; },
  sessionRemove: () => { fake.state.session = null; },
  storageGet: () => null,
  storageSet: () => true,
}));
vi.mock("../web/project/stream.js", () => ({ openStream: () => ({ close: () => undefined }) }));
vi.mock("../web/arena/checks.js", () => ({ eventOf: () => undefined }));
vi.mock("../web/arena/form.js", () => ({ initialForm: () => ({}), renderForm: () => new fake.FakeEl("form") }));
vi.mock("../web/arena/history.js", () => ({ renderHistory: () => new fake.FakeEl("section") }));
vi.mock("../web/arena/race.js", () => ({ mountRace: () => ({ root: new fake.FakeEl("div"), destroy: () => undefined }), slotOf: (lane: number) => String(lane) }));
vi.mock("../web/arena/results.js", async () => {
  const { join: joinPath } = await import("node:path");
  const panelModule: { readonly renderJudgePanel: (context: unknown) => unknown } = await import(joinPath(import.meta.dirname, "..", "web", "arena", "judge-panel.js"));
  return {
    renderResults: (run: { readonly runId: string; readonly result?: { readonly lanes: readonly unknown[] } }, context: (typeof fake.state.contexts)[string]) => {
      fake.state.contexts[run.runId] = context;
      const root = new fake.FakeEl("div");
      const vote = new fake.FakeEl("button");
      vote.id = "vote-1";
      root.append(panelModule.renderJudgePanel({ ...context.judge, lanes: run.result?.lanes ?? [] }), vote);
      return root;
    },
  };
});
vi.mock("../web/arena/api.js", () => ({
  arenaApi: {
    run: async (runId: string) => ({ ok: true, data: fake.state.runs[runId] }),
    history: async () => ({ ok: true, data: { runs: [], leaderboard: [] } }),
    models: () => fake.state.models.shift()?.() ?? Promise.resolve({ ok: false, code: "none" }),
    judge: () => new Promise((resolve) => { fake.state.judges.push(resolve); }),
    preview: async () => fake.state.preview,
    vote: async () => ({ ok: true }),
  },
}));

const MODELS_OK = {
  ok: true,
  data: {
    judges: [
      { ref: "judge/free", name: "Free", providerName: "P", free: true, worstCaseUsd: 0, floorUsd: 0, auto: true },
      { ref: "judge/paid", name: "Paid", providerName: "P", free: false, worstCaseUsd: 0.1, floorUsd: 0.01 },
    ],
    judgeCapUsd: 0.25,
  },
};
const lanesOf = (models: readonly string[], preview: boolean): readonly unknown[] =>
  models.map((model, index) => ({ lane: index + 1, model, ...(preview ? { preview: "index.html" } : {}) }));
const runOf = (runId: string, models: readonly string[], preview = false): unknown => ({ runId, live: false, lanes: [], models, result: { lanes: lanesOf(models, preview) } });

interface PageModule {
  readonly showArena: (route: { readonly view: string; readonly runId?: string }) => void;
  readonly initArena: () => void;
}

const PAGE = join(import.meta.dirname, "..", "web", "arena", "page.js");
/** Lets every pending promise (the mocked API, the page's awaits) settle. */
const flush = async (): Promise<void> => { for (let index = 0; index < 40; index += 1) await Promise.resolve(); };
/** One macrotask later: a `setTimeout(…, 0)` has run. */
const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 5); });
const byIdNow = (id: string): El | null => state.body.find(id);
const focusOn = (id: string): void => {
  const node = byIdNow(id);
  if (node === null) throw new Error(`#${id} is not on the page`);
  node.focus();
};
const activeId = (): string => state.active.id;
const deferred = (): Deferred => {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((done) => { resolve = done; });
  return { promise, resolve };
};
const answerJudge = (value: unknown): void => {
  const next = state.judges.shift();
  if (next === undefined) throw new Error("no judge request is waiting");
  next(value);
};
const CONFIRM = { ok: false, code: "refused", status: 409, detail: { needsConfirmation: true, worstCaseUsd: 0.0149 } };
const verdictLane = (lane: number, letter: string, score: number): unknown => ({ lane, letter, score, verdict: "v", strengths: [], problems: [] });
const VERDICT = {
  ok: true,
  data: {
    model: "judge/free", servedBy: "judge/free", at: 1, lang: "es", costUsd: 0, promptTokens: 1, completionTokens: 1, truncated: false,
    winner: 2, summary: "s", lanes: [verdictLane(1, "A", 5), verdictLane(2, "B", 8)],
  },
};

async function loadPage(): Promise<PageModule> {
  vi.resetModules();
  const page: PageModule = await import(PAGE);
  page.initArena();
  return page;
}

async function openRun(page: PageModule, runId: string): Promise<void> {
  page.showArena({ view: "run", runId });
  await flush();
}

beforeEach(() => {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.HTMLElement = FakeEl;
  globals.window = {
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => undefined,
    location: { hash: "", reload: () => { state.reloads += 1; } },
  };
  globals.document = {
    get body() { return state.body; },
    get activeElement() { return state.active; },
    getElementById: (id: string) => state.body.find(id),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  state.body.replaceChildren(state.arenaBody, state.live);
  state.arenaBody.replaceChildren();
  state.active = state.body;
  state.said = [];
  Object.defineProperty(state.live, "textContent", { configurable: true, get: () => state.said.at(-1) ?? "", set: (text: string) => { state.said.push(text); } });
  state.session = null;
  state.reloads = 0;
  state.contexts = {};
  state.runs = { A: runOf("A", ["alpha/a1", "beta/a2"]), B: runOf("B", ["gamma/b1", "delta/b2"]) };
  state.models = [() => Promise.resolve(MODELS_OK)];
  state.judges = [];
  state.preview = { ok: false };
});

/** A paid judge asked from the panel: the page shows 'checking' and waits for the server's worst case. */
async function askPaid(page: PageModule, runId: string): Promise<void> {
  await openRun(page, runId);
  state.contexts[runId]?.judge.choose("judge/paid");
  focusOn("ar-judge-ask");
  state.contexts[runId]?.judge.ask(false);
  await flush();
}

describe("the paid-judge confirmation and the keyboard focus", () => {
  it("moves the focus to «Sí, que juzgue» when the user stayed in the panel", async () => {
    const page = await loadPage();
    await askPaid(page, "A");
    expect(activeId()).toBe("ar-judge-busy");
    answerJudge(CONFIRM);
    await flush();
    await tick();
    expect(activeId()).toBe("ar-judge-yes");
  });

  it("leaves the focus where the user went while the cost was checked", async () => {
    const page = await loadPage();
    await askPaid(page, "A");
    focusOn("vote-1");
    answerJudge(CONFIRM);
    await flush();
    await tick();
    expect(byIdNow("ar-judge-yes")).not.toBeNull();
    expect(activeId()).toBe("vote-1");
  });

  it("a redraw (the language changed) never pulls the focus to the pay button", async () => {
    const page = await loadPage();
    await askPaid(page, "A");
    answerJudge(CONFIRM);
    await flush();
    const toggle = new FakeEl("button");
    toggle.id = "lang-en";
    state.body.append(toggle);
    toggle.focus();
    state.langListener?.();
    await tick();
    expect(byIdNow("ar-judge-yes")).not.toBeNull();
    expect(activeId()).toBe("lang-en");
  });
});

describe("what the live region announces", () => {
  it("announces a verdict on the run that is on screen", async () => {
    const page = await loadPage();
    await openRun(page, "A");
    state.contexts.A?.judge.ask(false);
    await flush();
    answerJudge(VERDICT);
    await flush();
    expect(state.said.at(-1)).toBe('arJudgeDone {"model":"a2"}');
  });

  it("says nothing about run A while run B or the history is shown; A's panel keeps its state", async () => {
    const page = await loadPage();
    await openRun(page, "A");
    state.contexts.A?.judge.ask(false);
    await flush();
    await openRun(page, "B");
    state.said = [];
    answerJudge(VERDICT);
    await flush();
    expect(state.said).toEqual([]);

    await askPaid(page, "B");
    page.showArena({ view: "history" });
    await flush();
    state.said = [];
    answerJudge(CONFIRM);
    await flush();
    expect(state.said).toEqual([]);
    // Back on B, its confirm box is waiting.
    await openRun(page, "B");
    expect(byIdNow("ar-judge-yes")).not.toBeNull();

    state.contexts.B?.judge.ask(true);
    await flush();
    await openRun(page, "A");
    state.said = [];
    answerJudge({ ok: false, code: "upstream", status: 502 });
    await flush();
    expect(state.said).toEqual([]);
  });
});

describe("«Reintentar» after the judge list failed", () => {
  it("keeps the keyboard focus in the panel while the list loads and once it answers", async () => {
    state.models = [() => Promise.resolve({ ok: false, code: "upstream" })];
    const page = await loadPage();
    await openRun(page, "A");
    expect(byIdNow("ar-judge-retry")).not.toBeNull();
    const again = deferred();
    state.models.push(() => again.promise.then(() => ({ ok: false, code: "upstream" })));
    focusOn("ar-judge-retry");
    byIdNow("ar-judge-retry")?.click();
    expect(activeId()).toBe("ar-judge-loading");
    again.resolve(undefined);
    await flush();
    // It failed again: the focus is on «Reintentar» once more.
    expect(activeId()).toBe("ar-judge-retry");

    const third = deferred();
    state.models.push(() => third.promise.then(() => MODELS_OK));
    byIdNow("ar-judge-retry")?.click();
    expect(activeId()).toBe("ar-judge-loading");
    third.resolve(undefined);
    await flush();
    expect(activeId()).toBe("ar-judge-model");
  });

  it("an ordinary first load of the list never takes the focus", async () => {
    const later = deferred();
    state.models = [() => later.promise.then(() => MODELS_OK)];
    const page = await loadPage();
    await openRun(page, "A");
    expect(activeId()).toBe("");
    later.resolve(undefined);
    await flush();
    expect(state.active).toBe(state.body);
  });
});

describe("the one-time reload for previews", () => {
  it("never reloads while a judge is reading: the «reload for previews» control is offered instead", async () => {
    state.runs = { ...state.runs, B: runOf("B", ["gamma/b1"], true) };
    state.preview = { ok: true, data: { origin: "http://127.0.0.1:9" } };
    const page = await loadPage();
    await openRun(page, "A");
    state.contexts.A?.judge.choose("judge/paid");
    state.contexts.A?.judge.ask(true);
    await flush();
    await openRun(page, "B");
    expect(state.reloads).toBe(0);
    expect(state.session).toBeNull();
    expect(state.contexts.B?.frames.kind).toBe("reload");
    expect(state.judges).toHaveLength(1);
  });

  it("still reloads once when no judge is reading", async () => {
    state.runs = { ...state.runs, B: runOf("B", ["gamma/b1"], true) };
    state.preview = { ok: true, data: { origin: "http://127.0.0.1:9" } };
    const page = await loadPage();
    await openRun(page, "B");
    expect(state.reloads).toBe(1);
    expect(state.session).toBe("http://127.0.0.1:9");
  });
});
