/**
 * DOM building blocks (web spec SC-9): elements are made with createElement and textContent only; there
 * is no innerHTML anywhere in web/ (T-XSS-0). Icons come from a constant path table.
 */
type PropValue = string | number | boolean | null | undefined;

export interface ElProps {
  readonly className?: string;
  readonly text?: string;
  readonly dataset?: Readonly<Record<string, string>>;
  readonly [attribute: string]: PropValue | Readonly<Record<string, string>> | undefined;
}

export type Child = Node | string | null | undefined | false;

/** The element with `id`, checked to be a `type` (it is part of the shell, so a miss is a bug). */
export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`#${id} is missing from the shell`);
  return node;
}

export function $(id: string): HTMLElement {
  return byId(id, HTMLElement);
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props?: ElProps | null, children?: readonly Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "className" && typeof value === "string") node.className = value;
    else if (key === "text" && typeof value === "string") node.textContent = value;
    else if (key === "dataset" && typeof value === "object") Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children ?? []) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICONS: Readonly<Record<string, string>> = {
  paperclip:"M20.4 11.6 12 20a6 6 0 0 1-8.5-8.5l9-9A4 4 0 0 1 18.2 8l-9.4 9.4A2 2 0 0 1 6 14.6l8.4-8.4",
  recents:"M3 5v5h5M3.3 10a9 9 0 1 1 1.4 7M12 7v5l3 2",
  quote:"M5 8h5v5H5zm5 5c0 3-1.6 4.5-4 5m8-10h5v5h-5zm5 5c0 3-1.6 4.5-4 5",
  search: "M20.5 20.5 16 16M18 10.5A7.5 7.5 0 1 1 3 10.5a7.5 7.5 0 1 1 15 0Z",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  usage: "M3 19V9m6 10V4m6 15v-7m6 7V7",
  rays: "M12 2v20M2 12h20M3.3 7l17.4 10M7 3.3l10 17.4M3.3 17 20.7 7M7 20.7 17 3.3",
  fork: "M5 8v7a4 4 0 0 0 4 4h3m-7-5h7a5 5 0 0 0 5-5v-1M8 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm-2 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  plus: "M5 12h14M12 5v14",
  more: "M5 12h.25M12 12h.25M19 12h.25",
  guide: "M12 6C8.5 4 6 4 2.5 5v14c3.5-1 6-1 9.5 1 3.5-2 6-2 9.5-1V5C18 4 15.5 4 12 6Zm0 0v14",
  parallel: "M3 12h4a5 5 0 0 0 4-2l2-3a5 5 0 0 1 4-2h4l-3.5 3.5M21 5l-3.5-3.5M7 12a5 5 0 0 1 4 2l2 3a5 5 0 0 0 4 2h4l-3.5-3.5M21 19l-3.5 3.5",
  grokGlyph: "M4 20 18 6m-2 6 5-9-9 5M8 4a9 9 0 0 0-5 10m7 7a9 9 0 0 0 11-9",
  geminiGlyph: "M12 2c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10z",
  museGlyph: "M2 16c3-10 5-13 9-6l3 5c5 7 11 2 6-6-3-5-6-3-9 2l-3 5c-3 5-7 3-6 0z",
  opencodeGlyph: "M4 3h16v18H4zM9 8v8h6V8Z",
  fvGlyph: "{{FV_GLYPH}}",
  changes: "M7 2H4v20h16V8l-6-6H7m7 0v6h6M8 11h4m-2-2v4m-2 4h6",
  promptGlyph: "m4 6 6 6-6 6m8 0h8",
  playGlyph: "M9 5 20 12 9 19Z",
  dialSound: "M3 9h4l5-4v14l-5-4H3z M15.5 8.5a5 5 0 0 1 0 7 M18.5 5.5a9.2 9.2 0 0 1 0 13",
  dialMuted: "M3 9h4l5-4v14l-5-4H3z M16 9.5l5 5m0-5-5 5",
  effortBolt: "M13.45 2.8 3.8 14.1h7.43l-.87 7.1 9.84-12h-7.48z",
  effortSplit: "M3 12h16M6 12c6 0 4-7 9-7h4M6 12c6 0 4 7 9 7h4M19 4v2m1-1h-2m1 6v2m1-1h-2m1 6v2m1-1h-2",
  effortLoop: "M12 12C8.6 6 2 5.3 2 12s6.5 6 10 0 10-6.7 10 0-6.5 6-10 0Z",
  effortReset: "M4 3.2v5.5h5.65M4.15 8.5a8.6 8.6 0 1 1-.2 6.43",
  refreshGlyph: "M20 6v5h-5M4 18v-5h5m-4.9-3a8 8 0 0 1 14.6-2l1.3 3m-16 2 1.3 3a8 8 0 0 0 14.6-2",
  accounts: "M14 8l2-2a4.24 4.24 0 0 1 6 6l-3 3a4.24 4.24 0 0 1-6 0M10 16l-2 2a4.24 4.24 0 0 1-6-6l3-3a4.24 4.24 0 0 1 6 0M8 14l8-4",
  team: "M5 4h4a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm10 9h4a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2ZM15 7h3a1 1 0 0 1 1 1v2M9 17H6a1 1 0 0 1-1-1v-2",
  chat: "M20 12a8 8 0 0 1-11.7 7.1L4 20l1-4.1A8 8 0 1 1 20 12z",
  compare: "M4 5h6v14H4zM14 5h6v14h-6z",
  connect: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  providers: "M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01",
  routes: "M6 3v8a4 4 0 0 0 4 4h9M15 11l4 4-4 4",
  settings: "M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M7 16v4",
  new: "M12 20h8M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6L6 18",
  chevron: "M6 9l6 6 6-6",
  up: "M12 19V5M5 12l7-7 7 7",
  steer: "M4 19l9-9M5 10h8v8M13 4h7v7M13 11l7-7",
  steps: "M5 5h.01M5 12h.01M5 19h.01M5 8v1m0 6v1M10 5h10M10 12h7M10 19h9",
  book: "M4 5a2 2 0 0 1 2-2h12v17H6a2 2 0 0 1 0-4h12M4 5v13M8 7h6M8 10h4",
  find: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  prompt: "M4 6l6 6-6 6M13 18h7",
  verify: "M21 12a9 9 0 1 1-6-8.5M8 11l4 4 9-10",
  toolAction: "M14 6l3 3 4-4a6 6 0 0 1-7 8L6 21l-3-3 8-8a6 6 0 0 1 7-8z",
  simple: "M4 5h16v12H9l-5 4zm5 6h6",
  enqueue: "M3 5h16M3 11h6M3 17h4M21 16a5 5 0 1 1-10 0 5 5 0 1 1 10 0M16 13.5v2.7l1.5 1",
  stop: "M7 7h10v10H7z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  check: "M5 12l5 5L20 7",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  create: "M5 6h6v6H5zM13 14h6v6h-6zM5 15h5v5H5zM17 3v7m-3.5-3.5h7",
  guardian: "M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5L12 2zM8.5 11.5l2.4 2.4 4.8-5",
  arena: "M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8M10 17h4",
};
const FILLED_ICONS = new Set(["stop", "fvGlyph"]);

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  // The mark uses its original 246 × 210 artboard with optical padding at 17 px.
  svg.setAttribute("viewBox", name === "fvGlyph" ? "-9 -27 264 264" : "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICONS[name] ?? "");
  if (FILLED_ICONS.has(name)) path.setAttribute("fill", "currentColor");
  else {
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
  }
  svg.append(path);
  return svg;
}

export function iconSpan(name: string): HTMLSpanElement {
  return el("span", { className: "ic", dataset: { icon: name } }, [icon(name)]);
}

export function setIcon(span: Element | null, name: string): void {
  if (!(span instanceof HTMLElement)) return;
  span.dataset.icon = name;
  span.replaceChildren(icon(name));
}

export function hydrateIcons(root: ParentNode = document): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-icon]")) node.replaceChildren(icon(node.dataset.icon ?? ""));
}

/** The nearest `selector` from an event target, or null. */
export function closestFrom(target: EventTarget | null, selector: string): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(selector) : null;
}

/** Announces `text` in a polite live region. */
export function announce(regionId: "copy-status" | "pg-status", text: string): void {
  $(regionId).textContent = text;
}
