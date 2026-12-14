// The job-offer report (docs/09-job-offer-analysis.md §8, docs/08-widget.md §10): structured HTML
// built from the `result` event, never markdown. Every string of the report is set with
// `textContent`, so markup in it is shown as text. Order: the disclaimer box first, the
// truncation notice, the summary, the requirements (`must` before `nice`, each with its importance
// tag, match badge and evidence), then gaps and questions; empty sections are omitted. Headings
// follow the widget's `lang`; the content keeps the offer's language, marked with `lang`.
import { type JobOfferReport, orderRequirements } from "@askfolio/shared";
import type { Copy } from "./chat-view.js";
import { make } from "./dom.js";
import type { CopyKey } from "./i18n.js";

const LANGUAGE = /^[a-z]{2}$/;

export function renderReport(doc: Document, copy: Copy, report: JobOfferReport): HTMLElement {
  const language = LANGUAGE.test(report.language) ? report.language : "";
  /** Text written by the service, in the language of the offer. */
  const content = (
    tag: "p" | "span" | "li",
    parent: Node,
    text: string,
    className?: string,
  ): void => {
    const node = make(doc, tag, className, parent);
    node.textContent = text;
    if (language !== "") node.lang = language;
  };
  const label = (
    tag: "h3" | "h4" | "span",
    parent: Node,
    key: CopyKey,
    className?: string,
  ): void => {
    copy.text(make(doc, tag, className, parent), key);
  };
  const list = (key: CopyKey, items: readonly string[]): void => {
    if (items.length === 0) return;
    label("h3", root, key);
    const ul = make(doc, "ul", undefined, root);
    for (const item of items) content("li", ul, item);
  };

  const root = make(doc, "section", "report", doc.createDocumentFragment());
  const disclaimer = make(doc, "p", "disclaimer", root);
  disclaimer.setAttribute("role", "note");
  disclaimer.textContent = report.disclaimer;
  if (language !== "") disclaimer.lang = language === "fr" ? "fr" : "en";
  if (report.input.truncated) copy.text(make(doc, "p", "truncated", root), "report.truncated");

  label("h3", root, "report.summary");
  content("p", root, report.summary);

  const requirements = orderRequirements(report.requirements);
  if (requirements.length > 0) {
    label("h3", root, "report.requirements");
    const rows = make(doc, "ul", "rows", root);
    for (const requirement of requirements) {
      const row = make(doc, "li", "row", rows);
      content("p", row, requirement.requirement, "requirement");
      const tags = make(doc, "p", "tags", row);
      label("span", tags, `report.importance.${requirement.importance}`, "tag");
      tags.append(" ");
      label("span", tags, `report.match.${requirement.match}`, `badge ${requirement.match}`);
      if (requirement.evidence.length === 0) continue;
      label("h4", row, "report.evidence");
      const evidence = make(doc, "ul", "evidence", row);
      for (const item of requirement.evidence) {
        const entry = make(doc, "li", undefined, evidence);
        if (item.projectId === "profile")
          label("span", entry, "report.evidence.profile", "project");
        else make(doc, "span", "project", entry).textContent = item.projectId;
        entry.append(" ");
        content("span", entry, item.description);
        // Paths are names, as plain text; the service keeps them for public projects only.
        const files = item.files ?? [];
        if (files.length === 0) continue;
        const paths = make(doc, "ul", "files", entry);
        for (const path of files) make(doc, "li", "path", paths).textContent = path;
      }
    }
  }
  list("report.gaps", report.gaps);
  list("report.questions", report.questionsForCandidate);
  return root;
}
