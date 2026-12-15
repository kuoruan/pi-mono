/**
 * Small DOM helpers over `htmlparser2` for provider pages that are HTML rather
 * than JSON: parse once, then query by exact class tokens and read attributes or
 * text without tying the caller to a selector engine.
 */

import { DomUtils, parseDocument } from "htmlparser2";

/** A parsed HTML document. */
export type HtmlDocument = ReturnType<typeof parseDocument>;

/** Any node in a parsed HTML tree: element, text, comment or directive. */
export type HtmlNode = HtmlDocument["children"][number];

/** Options for class queries. */
export interface FindOptions {
  /** Do not descend into a matched element, so nested matches are not repeated. */
  stopAtMatch?: boolean;
}

/**
 * Parses an HTML string into a forgiving document tree.
 *
 * @param html - The HTML to parse.
 * @returns The parsed document.
 */
export function parseHtml(html: string): HtmlDocument {
  return parseDocument(html);
}

/**
 * Returns a node's child nodes, or none for a leaf.
 *
 * @param node - The node to inspect.
 * @returns Its children.
 */
export function childNodes(node: HtmlNode): readonly HtmlNode[] {
  return "children" in node ? (node.children as HtmlNode[]) : [];
}

/**
 * Reads an element's attribute value, case as parsed by htmlparser2.
 *
 * @param node - The node to inspect.
 * @param name - The attribute name.
 * @returns The value, or `undefined` when absent or not on an element.
 */
export function getAttribute(node: HtmlNode, name: string): string | undefined {
  if (!("attribs" in node)) return undefined;
  return (node.attribs as Record<string, string | undefined>)[name];
}

/**
 * Whether an element carries this exact class token. Matching is token-based,
 * so `result` does not match `result--ad`.
 *
 * @param node - The node to inspect.
 * @param className - The class token to look for.
 * @returns Whether the class token is present.
 */
export function hasClass(node: HtmlNode, className: string): boolean {
  const value = getAttribute(node, "class");
  return value !== undefined && value.split(/\s+/).includes(className);
}

/**
 * Reads a node's text content, including descendants, with whitespace collapsed.
 *
 * @param node - The node whose text to read.
 * @returns The decoded, collapsed text.
 */
export function getText(node: HtmlNode): string {
  return DomUtils.textContent(node).replace(/\s+/g, " ").trim();
}

const NON_VISIBLE_TAGS = new Set(["script", "style", "noscript", "template"]);

/**
 * Reads a node's visible text content, skipping elements such as scripts and
 * styles whose text is not rendered on the page.
 *
 * @param node - The node whose visible text to read.
 * @returns The decoded, collapsed visible text.
 */
export function getVisibleText(node: HtmlNode): string {
  const parts: string[] = [];
  const stack: HtmlNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    if (current.type === "text") {
      parts.push(current.data);
      continue;
    }
    if ("name" in current && NON_VISIBLE_TAGS.has(current.name.toLowerCase())) continue;
    const children = childNodes(current);
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Finds all elements carrying an exact class token, in document order.
 *
 * @param nodes - The sibling nodes to search.
 * @param className - The class token to look for.
 * @param options - Whether to stop descending into a match.
 * @returns The matching elements.
 */
export function findAllByClass(
  nodes: readonly HtmlNode[],
  className: string,
  options: FindOptions = {},
): HtmlNode[] {
  const found: HtmlNode[] = [];
  const stack = nodes.toReversed();
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) continue;
    if (hasClass(node, className)) {
      found.push(node);
      if (options.stopAtMatch) continue;
    }
    const children = childNodes(node);
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  return found;
}

/**
 * Finds the first element carrying an exact class token, in document order.
 *
 * @param nodes - The sibling nodes to search.
 * @param className - The class token to look for.
 * @returns The first matching element, or `undefined`.
 */
export function findFirstByClass(
  nodes: readonly HtmlNode[],
  className: string,
): HtmlNode | undefined {
  const stack = nodes.toReversed();
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) continue;
    if (hasClass(node, className)) return node;
    const children = childNodes(node);
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  return undefined;
}
