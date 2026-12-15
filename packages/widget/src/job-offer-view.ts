// The job-offer view (docs/08-widget.md §3, §10, docs/09-job-offer-analysis.md §8), created on
// first use: the title, `jobOffer.intro` with `privacy.link`, and `jobOffer.notice`, the notice
// before an analysis (docs/06 §10, item 2; docs/09 §6), above the form; a textarea, a PDF input with
// its remove button, inline errors and Analyse; then the result: the report, or the refusal of a
// withheld analysis as a message.
// Like the chat view it holds no logic: the controller checks, sends and decides.
import type { JobOfferReport, SessionLimits } from "@askfolio/shared";
import type { Copy, Label } from "./chat-view.js";
import { make, setLink, withPrivacyLink } from "./dom.js";
import { renderReport } from "./report-view.js";
import { type OfferProblem, PDF_TYPE } from "./upload.js";

/** `bytes` in MB, at most one decimal (`5242880` → `5`), for the copy table's `{size}`. */
export function megabytes(bytes: number): number {
  return Math.round(bytes / 104_857.6) / 10;
}

/** The inline error of a job offer refused by the client checks. */
export function offerLabel(problem: OfferProblem): Label {
  switch (problem.code) {
    case "offer_pdf_type":
      return { key: "jobOffer.errorType" };
    case "offer_pdf_too_large":
      return { key: "jobOffer.errorSize", params: { size: megabytes(problem.limit) } };
    case "offer_text_too_short":
      return { key: "jobOffer.errorTooShort" };
    case "offer_text_too_long":
      return { key: "jobOffer.errorTooLong", params: { max: problem.limit } };
  }
}

export type JobOfferHandlers = {
  submit(): void;
  /** A file was chosen (`File`) or removed (`null`). */
  file(file: File | null): void;
  input(): void;
  back(): void;
};

type OfferComposer = { submitDisabled: boolean; pending: boolean };

/** What the form held when an offer was sent. */
export type OfferForm = { text: string; file: File | null };

export class JobOfferView {
  readonly #doc: Document;
  readonly #copy: Copy;
  readonly node: HTMLElement;
  /** Where the result goes; the panel puts its status and notices just before it. */
  readonly result: HTMLElement;
  readonly #privacyLink: HTMLAnchorElement;
  readonly #text: HTMLTextAreaElement;
  readonly #fileLabel: HTMLLabelElement;
  readonly #fileInput: HTMLInputElement;
  readonly #fileRow: HTMLElement;
  readonly #fileName: HTMLElement;
  readonly #error: HTMLElement;
  readonly #submit: HTMLButtonElement;
  #file: File | null = null;
  #limits = "";

  constructor(doc: Document, copy: Copy, parent: Node, handlers: JobOfferHandlers) {
    this.#doc = doc;
    this.#copy = copy;
    const node = make(doc, "div", "offer", parent);
    this.node = node;
    node.hidden = true;

    const back = make(doc, "button", "link", node);
    back.type = "button";
    copy.text(back, "jobOffer.back");
    back.addEventListener("click", () => handlers.back());
    copy.text(make(doc, "h3", undefined, node), "jobOffer.title");
    this.#privacyLink = withPrivacyLink(doc, copy, node, "jobOffer.intro");
    const note = make(doc, "p", "note", node);
    note.setAttribute("role", "note");
    copy.text(note, "jobOffer.notice");

    const form = make(doc, "form", "offer-form", node);
    form.noValidate = true;
    const textLabel = make(doc, "label", undefined, form);
    textLabel.htmlFor = "askfolio-offer-text";
    copy.text(textLabel, "jobOffer.textLabel");
    this.#text = make(doc, "textarea", undefined, form);
    this.#text.id = "askfolio-offer-text";
    this.#text.rows = 6;
    copy.text(this.#text, "jobOffer.textPlaceholder", undefined, "placeholder");
    this.#text.addEventListener("input", () => handlers.input());

    this.#fileLabel = make(doc, "label", undefined, form);
    this.#fileLabel.htmlFor = "askfolio-offer-file";
    this.#fileInput = make(doc, "input", undefined, form);
    this.#fileInput.type = "file";
    this.#fileInput.id = "askfolio-offer-file";
    this.#fileInput.accept = PDF_TYPE;
    this.#fileInput.addEventListener("change", () => {
      handlers.file(this.#fileInput.files?.[0] ?? null);
    });
    this.#fileRow = make(doc, "div", "file", form);
    this.#fileRow.hidden = true;
    this.#fileName = make(doc, "span", "path", this.#fileRow);
    const remove = make(doc, "button", "link", this.#fileRow);
    remove.type = "button";
    copy.text(remove, "jobOffer.fileRemove");
    remove.addEventListener("click", () => {
      handlers.file(null);
      this.#fileInput.focus();
    });

    this.#error = make(doc, "p", "inline-error", form);
    this.#error.id = "askfolio-offer-error";
    this.#error.hidden = true;
    for (const field of [this.#text, this.#fileInput]) {
      field.setAttribute("aria-describedby", this.#error.id);
    }
    this.#submit = make(doc, "button", "send", form);
    this.#submit.type = "submit";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.#submit.disabled) return;
      handlers.submit();
      // Analyse is disabled while the analysis runs: the focus stays in the form.
      this.focus();
    });

    this.result = make(doc, "div", "result", node);
    this.result.tabIndex = -1;
  }

  get text(): string {
    return this.#text.value;
  }

  get file(): File | null {
    return this.#file;
  }

  /** The first form field: the textarea, or the file input while a file replaces the text. */
  focus(): void {
    (this.#text.disabled ? this.#fileInput : this.#text).focus();
  }

  setLinks(privacyUrl: string | null): void {
    setLink(this.#privacyLink, privacyUrl);
  }

  /** The `{size}` and `{pages}` of the file label. */
  setLimits(limits: SessionLimits): void {
    const size = megabytes(limits.jobOfferMaxPdfBytes);
    const pages = limits.jobOfferMaxPdfPages;
    const signature = `${size}/${pages}`;
    if (signature === this.#limits) return;
    this.#limits = signature;
    this.#copy.text(this.#fileLabel, "jobOffer.fileLabel", { size, pages });
  }

  /** Keeps `file` (or none): a chosen file replaces the text, which stays as typed. */
  setFile(file: File | null): void {
    this.#file = file;
    if (file === null) this.#fileInput.value = "";
    this.#fileRow.hidden = file === null;
    this.#fileName.textContent = file?.name ?? "";
    this.#text.disabled = file !== null;
  }

  /** The inline error (`null` hides it), on the field it concerns; returns its text. */
  setError(label: Label | null, field: "text" | "file" = "text"): string {
    this.#error.hidden = label === null;
    this.#text.setAttribute("aria-invalid", String(label !== null && field === "text"));
    this.#fileInput.setAttribute("aria-invalid", String(label !== null && field === "file"));
    if (label === null) {
      this.#copy.unbind(this.#error);
      this.#error.textContent = "";
      return "";
    }
    this.#copy.text(this.#error, label.key, label.params);
    return this.#error.textContent ?? "";
  }

  setComposer(state: OfferComposer): void {
    this.#submit.disabled = state.submitDisabled;
    this.#copy.text(this.#submit, state.pending ? "session.pending" : "jobOffer.submit");
  }

  /** `aria-busy` of the result while an analysis runs. */
  setBusy(busy: boolean): void {
    this.result.setAttribute("aria-busy", String(busy));
  }

  /**
   * Empties the form of the offer `sent` after a delivered analysis: the offer is kept nowhere
   * (rule 9). A text typed or a file chosen during the analysis stays, with its error.
   */
  reset(sent: OfferForm): void {
    if (this.#text.value === sent.text) this.#text.value = "";
    if (this.#file === sent.file) this.setFile(null);
  }

  clearResult(): void {
    this.result.replaceChildren();
    this.#copy.prune();
  }

  /** Renders the report; returns the text to announce (its summary). */
  showReport(report: JobOfferReport): string {
    this.clearResult();
    this.result.append(renderReport(this.#doc, this.#copy, report));
    return report.summary;
  }

  /** A refused analysis: the service's refusal as a message, never as a report. */
  showRefusal(text: string): void {
    this.clearResult();
    make(this.#doc, "div", "msg assistant refusal", this.result).textContent = text;
  }
}
