// DOM helpers shared by the views.
import type { Copy } from "./chat-view.js";
import type { CopyKey } from "./i18n.js";

export function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  parent?: Node,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className !== undefined) node.className = className;
  parent?.appendChild(node);
  return node;
}

/**
 * A paragraph of `key` followed by `privacy.link` (hidden until `privacy-url` is set), in
 * `parent`: `privacy.notice` in the chat, `jobOffer.intro` in the job-offer view.
 */
export function withPrivacyLink(
  doc: Document,
  copy: Copy,
  parent: Node,
  key: CopyKey,
  className?: string,
): HTMLAnchorElement {
  const privacy = make(doc, "p", className, parent);
  copy.text(make(doc, "span", undefined, privacy), key);
  privacy.append(" ");
  const link = make(doc, "a", undefined, privacy);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.hidden = true;
  copy.text(link, "privacy.link");
  return link;
}

export function setLink(link: HTMLAnchorElement, url: string | null): void {
  link.hidden = url === null;
  if (url !== null) link.href = url;
}
