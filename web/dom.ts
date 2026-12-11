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
  stop: "M7 7h10v10H7z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  check: "M5 12l5 5L20 7",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  arena: "M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8M10 17h4",
};
const FILLED_ICONS = new Set(["stop"]);

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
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
