/**
 * Model text as DOM (web spec SC-9, SC-10): blocks from md-parse.ts become elements from a fixed list,
 * every character lands in a text node, and links open in a new tab that cannot reach the opener and
 * show their full URL (SC-10).
 */
import { el } from "./dom.js";
import { t } from "./i18n.js";
import { inlineTokens, linkShowsLabel, parseBlocks, type Block, type InlineToken, type ListItem } from "./md-parse.js";

/** SC-10: the anchor's text is the full URL; a label that says something else stays beside it as text. */
function linkNode(token: Extract<InlineToken, { readonly type: "link" }>): Node {
  const anchor = el("a", { href: token.href, target: "_blank", rel: "noopener noreferrer", text: token.href });
  if (!linkShowsLabel(token)) return anchor;
  const label = el("span", null, tokenNodes(token.children));
  return el("span", { className: "md-link" }, [label, " (", anchor, ")"]);
}

function tokenNode(token: InlineToken): Node {
  if (token.type === "text") return document.createTextNode(token.text);
  if (token.type === "code") return el("code", { className: "inline", text: token.text });
  if (token.type === "link") return linkNode(token);
  return el(token.type, null, tokenNodes(token.children));
}

/**
 * Past this many sibling nodes, a `<wbr>` goes between each pair (S4-R3-05): thousands of adjacent inline
 * elements with no break opportunity between them took WebKit seconds to lay out (about 2 s for 5 000);
 * with one break opportunity per boundary it is linear. A `<wbr>` adds no text, and `.rich p` already
 * breaks anywhere (overflow-wrap: anywhere), so what the user sees does not change.
 */
const UNBROKEN_NODES_MAX = 32;

function tokenNodes(tokens: readonly InlineToken[]): Node[] {
  const nodes = tokens.map(tokenNode);
  if (nodes.length <= UNBROKEN_NODES_MAX) return nodes;
  return nodes.flatMap((node, index) => (index === 0 ? [node] : [el("wbr", null), node]));
}

function inlineNodes(text: string): Node[] {
  return tokenNodes(inlineTokens(text, window.location.port || "80"));
}

function codeBlock(block: Extract<Block, { type: "code" }>): HTMLElement {
  const copyButton = el("button", { type: "button", className: "btn btn-ghost", dataset: { copyCode: "1", i18n: "copy" }, text: t("copy") });
  return el("div", { className: "codeblock" }, [
    el("div", { className: "codebar" }, [el("span", { text: block.lang || "code" }), copyButton]),
    el("pre", null, [el("code", { text: block.text })]),
  ]);
}

/** Nested lists from items with indents: deeper items belong to the item above them. */
function listNode(items: readonly ListItem[]): HTMLElement {
  const first = items[0];
  const children: HTMLElement[] = [];
  let index = 0;
  while (index < items.length) {
    const item = items[index];
    if (item === undefined) break;
    let end = index + 1;
    while (end < items.length && (items[end]?.indent ?? 0) > item.indent) end += 1;
    const nested = end > index + 1 ? [listNode(items.slice(index + 1, end))] : [];
    children.push(el("li", null, [...inlineNodes(item.text), ...nested]));
    index = end;
  }
  const props = first?.ordered && first.num !== 1 ? { start: String(first.num) } : null;
  return first?.ordered ? el("ol", props, children) : el("ul", null, children);
}

function tableNode(block: Extract<Block, { type: "table" }>): HTMLElement {
  const cell = (tag: "th" | "td", text: string, column: number): HTMLElement => {
    const align = block.align[column];
    return el(tag, align ? { dataset: { align } } : null, inlineNodes(text));
  };
  return el("div", { className: "table-wrap" }, [
    el("table", null, [
      el("thead", null, [el("tr", null, block.head.map((text, column) => cell("th", text, column)))]),
      el("tbody", null, block.rows.map((row) => el("tr", null, row.map((text, column) => cell("td", text, column))))),
    ]),
  ]);
}

const HEADINGS = ["h3", "h4", "h5", "h6"] as const;

function blockNode(block: Block): HTMLElement {
  switch (block.type) {
    case "code":
      return codeBlock(block);
    case "heading":
      // Model headings sit under the page's own h1/h2, so # becomes h3 and deeper levels follow.
      return el(HEADINGS[Math.min(block.level - 1, HEADINGS.length - 1)] ?? "h6", null, inlineNodes(block.text));
    case "hr":
      return el("hr");
    case "list":
      return listNode(block.items);
    case "table":
      return tableNode(block);
    case "quote":
      return el("blockquote", null, block.blocks.map(blockNode));
    default:
      return el("p", null, inlineNodes(block.text));
  }
}

export function renderRich(container: HTMLElement, text: string): void {
  container.replaceChildren(...parseBlocks(text).map(blockNode));
}
