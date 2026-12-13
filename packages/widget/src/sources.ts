// Sources under an assistant message (docs/08-widget.md §10): a collapsed `sources.title` list of
// the file names of the `sources` event, the path with the project id as a label. The first
// `WIDGET_SOURCES_VISIBLE` are listed, then `sources.more` reveals the rest. Paths are text, never
// links, and no file content is ever shown.
import { type SourceFile, WIDGET_SOURCES_VISIBLE } from "@askfolio/shared";
import type { Copy } from "./chat-view.js";
import { make } from "./dom.js";

export function renderSources(
  doc: Document,
  copy: Copy,
  files: readonly SourceFile[],
): HTMLElement {
  const details = make(doc, "details", "sources");
  copy.text(make(doc, "summary", undefined, details), "sources.title");
  const list = make(doc, "ul", undefined, details);
  files.forEach((file, index) => {
    const item = make(doc, "li", undefined, list);
    make(doc, "span", "path", item).textContent = file.path;
    if (file.projectId !== undefined) {
      item.append(" ");
      make(doc, "span", "project", item).textContent = file.projectId;
    }
    if (index >= WIDGET_SOURCES_VISIBLE) item.hidden = true;
  });
  const hiddenCount = files.length - WIDGET_SOURCES_VISIBLE;
  if (hiddenCount > 0) {
    const more = make(doc, "button", "more");
    more.type = "button";
    copy.text(more, "sources.more", { n: hiddenCount });
    more.addEventListener("click", () => {
      for (const item of list.children) (item as HTMLElement).hidden = false;
      more.remove();
    });
    details.append(more);
  }
  return details;
}
