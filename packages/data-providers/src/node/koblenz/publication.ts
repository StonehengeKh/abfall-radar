import { createHash } from 'node:crypto';
import { DiscoveryProblem } from '../discovery';
import { type HtmlElement, isHiddenElement, parseHtmlDocument } from '../html/document';
import { KOBLENZ_LANDING_PAGE_URL } from './manifest';

const origin = new URL(KOBLENZ_LANDING_PAGE_URL).origin;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const problem = (reason: string): never => {
  throw new DiscoveryProblem(reason);
};
const under = (raw: string, path: string) => {
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return problem('malformed municipal URL');
  }
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith(path) ||
    url.href.length > 2048
  )
    return problem('unexpected municipal destination');
  return url;
};
const visible = (e: HtmlElement) =>
  !isHiddenElement(e) && !['script', 'style', 'template', 'noscript'].includes(e.tagName);
const main = (html: string, navigation?: (hidden: HtmlElement) => void) => {
  const elements: HtmlElement[] = [];
  const stack = [...parseHtmlDocument(html).childNodes]
    .reverse()
    .map((node) => ({ node, inside: false, depth: 0 }));
  let sections = 0;
  while (stack.length) {
    const entry = stack.pop();
    if (!entry || !('tagName' in entry.node)) continue;
    if (!visible(entry.node)) {
      if (entry.inside && entry.node.tagName === 'div') navigation?.(entry.node);
      continue;
    }
    if (entry.depth > 100 || elements.length > 30000) problem('complex publication layout');
    const root = entry.node.tagName === 'main';
    if (root) sections++;
    const inside = entry.inside || root;
    if (inside) elements.push(entry.node);
    for (const child of entry.node.childNodes.toReversed())
      stack.push({ node: child, inside, depth: entry.depth + 1 });
  }
  if (sections !== 1) problem('unknown publication layout');
  return elements;
};
const textOf = (el: HtmlElement, omitted?: ReadonlySet<HtmlElement>): string =>
  el.childNodes
    .map((n) =>
      'value' in n
        ? n.value
        : 'tagName' in n && visible(n) && !omitted?.has(n)
          ? textOf(n, omitted)
          : '',
    )
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
const signature = (html: string) => {
  const body = main(html)[0];
  if (!body) return problem('empty document');
  const value = textOf(body);
  return value ? digest(value) : problem('empty publication');
};

export { digest, main, origin, problem, signature, textOf, under };
