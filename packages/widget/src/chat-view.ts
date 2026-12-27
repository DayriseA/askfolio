// The DOM of the widget (docs/08-widget.md §7, §8, §10): launcher, panel, message list, notices
// and composer. It holds no logic of its own: the lifecycle controller tells it what to show.
// Every string comes from the copy table through `Copy`, which re-applies them when `lang`
// changes, and every text from the service is set with `textContent` or the markdown renderer.
//
// Accessibility (docs/08 §11): the panel is a modal dialog labelled by its title, with a focus
// trap and Escape; the message list is a `role="log"`, `aria-busy` while an answer is on its
// way, whose own announcements are off: final answers, progress labels and notices are announced
// once through the polite live region instead.
import {
  parseScope,
  type Scope,
  type SessionLimits,
  type SourceFile,
  VISITOR_SHARE_SHOWN_FROM_PERCENT,
} from "@askfolio/shared";
import { LiveRegion } from "./a11y.js";
import { make, setLink, withPrivacyLink } from "./dom.js";
import { focusables, trapTab } from "./focus-trap.js";
import { type CopyKey, type Lang, t } from "./i18n.js";
import { type JobOfferHandlers, JobOfferView } from "./job-offer-view.js";
import { FrameRenderer, renderMarkdown } from "./markdown.js";
import { renderSources } from "./sources.js";
import type { AskfolioView } from "./state.js";

type Params = Readonly<Record<string, string | number>>;
export type Label = { key: CopyKey; params?: Params };

/** Copy-bound nodes: text or attributes that follow the current `lang`. */
export class Copy {
  #lang: Lang;
  readonly #bindings = new Map<Element, Map<string, Label>>();

  constructor(lang: Lang) {
    this.#lang = lang;
  }

  get lang(): Lang {
    return this.#lang;
  }

  get(key: CopyKey, params?: Params): string {
    return t(this.#lang, key, params);
  }

  /** Sets the text of `node` (`""` for the text content) or one of its attributes. */
  text(node: Element, key: CopyKey, params?: Params, attribute = ""): void {
    let slots = this.#bindings.get(node);
    if (slots === undefined) {
      slots = new Map();
      this.#bindings.set(node, slots);
    }
    slots.set(attribute, { key, params });
    this.#apply(node, attribute, { key, params });
  }

  /** Stops following `lang` for `node`. */
  unbind(node: Element, attribute = ""): void {
    this.#bindings.get(node)?.delete(attribute);
  }

  setLang(lang: Lang): void {
    this.#lang = lang;
    this.prune();
    for (const [node, slots] of this.#bindings) {
      for (const [attribute, label] of slots) this.#apply(node, attribute, label);
    }
  }

  /** Forgets nodes no longer in the document. */
  prune(): void {
    for (const node of this.#bindings.keys()) {
      if (!node.isConnected) this.#bindings.delete(node);
    }
  }

  #apply(node: Element, attribute: string, label: Label): void {
    const value = t(this.#lang, label.key, label.params);
    if (attribute === "") node.textContent = value;
    else node.setAttribute(attribute, value);
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";
const CHAT_ICON =
  "M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z";

export class LauncherView {
  readonly button: HTMLButtonElement;

  constructor(doc: Document, parent: Node, copy: Copy, onClick: () => void) {
    this.button = make(doc, "button", "launcher", parent);
    this.button.type = "button";
    this.button.setAttribute("aria-haspopup", "dialog");
    this.button.setAttribute("aria-expanded", "false");
    copy.text(this.button, "launcher.label", undefined, "aria-label");
    copy.text(this.button, "launcher.label", undefined, "title");
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", CHAT_ICON);
    svg.append(path);
    this.button.append(svg);
    this.button.addEventListener("click", onClick);
  }

  update(muted: boolean, expanded: boolean): void {
    this.button.classList.toggle("muted", muted);
    this.button.setAttribute("aria-expanded", String(expanded));
  }
}

type PanelHandlers = {
  send(): void;
  input(): void;
  close(): void;
  newConversation(): void;
  sessionRetry(): void;
  jobOffer(): void;
  offer: JobOfferHandlers;
};

export type Notice = {
  label: Label;
  error: boolean;
  contactUrl: string | null;
  action: { label: Label; run: () => void } | null;
  /** A line before the label: how the turn failed, when a limit closed it at the same time. */
  lead?: Label;
  /** Announced after what the live region last said (the turn's answer), not instead of it. */
  after?: boolean;
};

type ComposerState = {
  inputDisabled: boolean;
  sendDisabled: boolean;
  pending: boolean;
  count: number;
  max: number;
};

/** One assistant message: the rendered answer, its transient status line and its sources. */
export class AssistantView {
  readonly #doc: Document;
  readonly #copy: Copy;
  readonly node: HTMLElement;
  readonly #content: HTMLElement;
  readonly #line: HTMLElement;
  readonly #frames = new FrameRenderer();

  constructor(doc: Document, copy: Copy, parent: Node) {
    this.#doc = doc;
    this.#copy = copy;
    this.node = make(doc, "div", "msg assistant", parent);
    this.#content = make(doc, "div", "content", this.node);
    this.#line = make(doc, "div", "line", this.node);
    this.#line.hidden = true;
  }

  /** Streaming text: re-rendered at most once per animation frame, without Copy buttons. */
  stream(markdown: string): void {
    this.#frames.schedule(() => this.#render(markdown, false));
  }

  /** The authoritative `message.text`, rendered at once. */
  finish(markdown: string, copyButtons: boolean): void {
    this.#frames.flush(() => this.#render(markdown, copyButtons));
  }

  setLine(label: Label | null): void {
    if (label === null) {
      this.#line.hidden = true;
      return;
    }
    this.#copy.text(this.#line, label.key, label.params);
    this.#line.hidden = false;
  }

  setSources(files: readonly SourceFile[]): void {
    this.node.querySelector(".sources")?.remove();
    if (files.length > 0) this.node.append(renderSources(this.#doc, this.#copy, files));
  }

  interrupted(): void {
    this.#frames.cancel();
    this.setLine(null);
    const note = make(this.#doc, "p", "interrupted", this.node);
    this.#copy.text(note, "message.interrupted");
  }

  get hasText(): boolean {
    return this.#content.childNodes.length > 0;
  }

  /** The rendered answer as text, for the live region. */
  get text(): string {
    return this.#content.textContent ?? "";
  }

  dispose(): void {
    this.#frames.cancel();
  }

  /** Never throws: on any failure the answer is shown as one text node. */
  #render(markdown: string, copyButtons: boolean): void {
    try {
      const fragment = renderMarkdown(this.#doc, markdown, {
        copyButton: copyButtons ? { label: this.#copy.get("code.copy") } : null,
      });
      this.#content.replaceChildren(fragment);
      for (const button of this.#content.querySelectorAll("button.copy")) {
        this.#copy.text(button, "code.copy");
      }
    } catch {
      this.#content.replaceChildren(this.#doc.createTextNode(markdown));
    }
  }
}

/** The display name of a scope, as a label of the copy. */
export function scopeName(scope: Scope): Label {
  const parsed = parseScope(scope);
  if (parsed?.kind === "project") return { key: "scope.project", params: { id: parsed.id } };
  return { key: parsed?.kind === "profile" ? "scope.profile" : "scope.all" };
}

export class PanelView {
  readonly #doc: Document;
  readonly #copy: Copy;
  readonly #handlers: PanelHandlers;
  readonly node: HTMLElement;
  readonly #scope: HTMLElement;
  readonly #bar: HTMLElement;
  readonly #chat: HTMLElement;
  readonly #shared: HTMLElement;
  #offer: JobOfferView | null = null;
  #view: AskfolioView = "chat";
  #privacyUrl: string | null = null;
  #limits: SessionLimits | null = null;
  readonly live: LiveRegion;
  readonly #log: HTMLElement;
  readonly #welcome: HTMLElement;
  readonly #status: HTMLElement;
  readonly #statusText: HTMLElement;
  readonly #notice: HTMLElement;
  readonly #usage: HTMLElement;
  readonly #usageText: HTMLElement;
  readonly #usageFill: HTMLElement;
  readonly #challenge: HTMLElement;
  readonly #sessionFailed: HTMLElement;
  readonly #privacy: HTMLElement;
  readonly #privacyLink: HTMLAnchorElement;
  #overShown = false;
  readonly #inlineError: HTMLElement;
  readonly #input: HTMLTextAreaElement;
  readonly #counter: HTMLElement;
  readonly #send: HTMLButtonElement;
  readonly #assistants: AssistantView[] = [];
  #scopeValue: Scope = "all";
  #noticeSignature: string | null = null;
  #messages = 0;

  constructor(doc: Document, parent: Node, copy: Copy, handlers: PanelHandlers) {
    this.#doc = doc;
    this.#copy = copy;
    this.#handlers = handlers;
    const node = make(doc, "div", "panel", parent);
    this.node = node;
    node.hidden = true;
    node.setAttribute("role", "dialog");
    node.setAttribute("aria-modal", "true");
    node.setAttribute("aria-labelledby", "askfolio-title");
    this.live = new LiveRegion(doc, node);
    node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        handlers.close();
      } else if (event.key === "Tab") {
        trapTab(event, node, (node.getRootNode() as ShadowRoot).activeElement);
      }
    });

    const header = make(doc, "header", undefined, node);
    const titles = make(doc, "div", "titles", header);
    const title = make(doc, "h2", undefined, titles);
    title.id = "askfolio-title";
    copy.text(title, "panel.title");
    // The AI disclosure (rule 13): permanent, in every state and view, never configurable.
    copy.text(make(doc, "p", "disclosure", titles), "panel.disclosure");
    const fresh = this.#iconButton(header, "panel.newConversation", "↻");
    fresh.addEventListener("click", () => handlers.newConversation());
    const close = this.#iconButton(header, "panel.close", "×");
    close.addEventListener("click", () => handlers.close());

    this.#bar = make(doc, "div", "bar", node);
    this.#scope = make(doc, "p", "scope", this.#bar);
    const jobOffer = make(doc, "button", "link", this.#bar);
    jobOffer.type = "button";
    copy.text(jobOffer, "panel.jobOffer");
    jobOffer.addEventListener("click", () => handlers.jobOffer());

    this.#chat = make(doc, "div", "body", node);
    this.#log = make(doc, "div", "log", this.#chat);
    this.#log.setAttribute("role", "log");
    this.#log.setAttribute("aria-live", "off");
    this.#welcome = make(doc, "div", "welcome", this.#log);

    // Status, notices and the Turnstile challenge, moved into the view on screen.
    this.#shared = make(doc, "div", "shared", this.#chat);
    const status = make(doc, "div", "status", this.#shared);
    status.hidden = true;
    const dots = make(doc, "span", "dots", status);
    dots.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i += 1) make(doc, "i", undefined, dots);
    this.#status = status;
    this.#statusText = make(doc, "span", undefined, status);

    this.#notice = make(doc, "div", "notice", this.#shared);
    this.#notice.hidden = true;

    // The visitor's share of their daily ceiling (docs/08 §7, D9): a sentence, read in place by a
    // screen reader and never announced, and a bar beside it for sighted visitors only.
    this.#usage = make(doc, "div", "usage", this.#shared);
    this.#usage.hidden = true;
    this.#usageText = make(doc, "p", undefined, this.#usage);
    const meter = make(doc, "div", "meter", this.#usage);
    meter.setAttribute("aria-hidden", "true");
    this.#usageFill = make(doc, "i", undefined, meter);

    this.#challenge = make(doc, "div", "challenge", this.#shared);
    this.#sessionFailed = make(doc, "div", undefined, this.#challenge);
    this.#sessionFailed.hidden = true;
    copy.text(make(doc, "p", undefined, this.#sessionFailed), "session.failed");
    const retry = make(doc, "button", undefined, this.#sessionFailed);
    retry.type = "button";
    copy.text(retry, "error.retry");
    retry.addEventListener("click", () => handlers.sessionRetry());
    const slot = make(doc, "slot", undefined, this.#challenge);
    slot.name = "turnstile";

    this.#privacyLink = withPrivacyLink(doc, copy, this.#chat, "privacy.notice", "privacy");
    this.#privacy = this.#privacyLink.parentElement as HTMLElement;

    this.#inlineError = make(doc, "p", "inline-error", this.#chat);
    this.#inlineError.hidden = true;
    this.#inlineError.id = "askfolio-input-error";

    const form = make(doc, "form", undefined, this.#chat);
    form.noValidate = true;
    const field = make(doc, "div", "field", form);
    const label = make(doc, "label", "vh", field);
    label.htmlFor = "askfolio-input";
    copy.text(label, "input.label");
    this.#input = make(doc, "textarea", undefined, field);
    this.#input.id = "askfolio-input";
    this.#input.setAttribute("aria-describedby", "askfolio-input-error");
    this.#input.rows = 2;
    copy.text(this.#input, "input.placeholder", undefined, "placeholder");
    this.#counter = make(doc, "span", "counter", field);
    this.#counter.setAttribute("aria-live", "off");
    this.#send = make(doc, "button", "send", form);
    this.#send.type = "submit";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.#send.disabled) return;
      handlers.send();
      // Send is disabled during the turn: the focus stays in the dialog, on the input.
      this.#input.focus();
    });
    this.#input.addEventListener("input", () => handlers.input());
    this.#input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!this.#send.disabled) handlers.send();
      }
    });
  }

  get visible(): boolean {
    return !this.node.hidden;
  }

  get empty(): boolean {
    return this.#messages === 0;
  }

  get inputValue(): string {
    return this.#input.value;
  }

  show(): void {
    this.node.hidden = false;
  }

  hide(): void {
    this.node.hidden = true;
  }

  /** The job-offer view, created on first use (size budget, docs/08 §12). */
  get offer(): JobOfferView {
    if (this.#offer === null) {
      this.#offer = new JobOfferView(this.#doc, this.#copy, this.node, this.#handlers.offer);
      this.#offer.setLinks(this.#privacyUrl);
      if (this.#limits !== null) this.#offer.setLimits(this.#limits);
    }
    return this.#offer;
  }

  /** The job-offer view if it was created. */
  get createdOffer(): JobOfferView | null {
    return this.#offer;
  }

  /** Focus to the input, or the first form field of the job-offer view; else the first control. */
  focus(): void {
    if (this.#view === "job-offer") this.offer.focus();
    else this.#input.focus();
    if (!this.focused) focusables(this.node)[0]?.focus();
    // An analysis may have failed while the panel was closed or the chat was visible.
    this.#revealOfferError();
  }

  /** Whether the focus is inside the panel. */
  get focused(): boolean {
    return this.node.contains((this.node.getRootNode() as ShadowRoot).activeElement);
  }

  setView(view: AskfolioView): void {
    if (view === this.#view) return;
    this.#view = view;
    const offer = view === "job-offer" ? this.offer : this.#offer;
    this.#chat.hidden = view !== "chat";
    this.#bar.hidden = view !== "chat";
    if (offer !== null) offer.node.hidden = view !== "job-offer";
    if (offer !== null && view === "job-offer") offer.node.insertBefore(this.#shared, offer.result);
    else this.#chat.insertBefore(this.#shared, this.#privacy);
  }

  /** `aria-busy` of the message list, while a chat answer is on its way. */
  setBusy(busy: boolean): void {
    this.#log.setAttribute("aria-busy", String(busy));
  }

  setScope(scope: Scope): void {
    this.#scopeValue = scope;
    const name = scopeName(scope);
    this.#copy.text(this.#scope, "scope.label", { scope: this.#copy.get(name.key, name.params) });
    this.#renderWelcome();
  }

  setLang(lang: Lang): void {
    this.#copy.setLang(lang);
    // Labels with a translated parameter are rebuilt.
    this.setScope(this.#scopeValue);
  }

  setLinks(privacyUrl: string | null): void {
    this.#privacyUrl = privacyUrl;
    setLink(this.#privacyLink, privacyUrl);
    this.#offer?.setLinks(privacyUrl);
  }

  /** Limits shown in the job-offer form. */
  setLimits(limits: SessionLimits): void {
    this.#limits = limits;
    this.#offer?.setLimits(limits);
  }

  /** Places `text` in the input with the caret at the end; never sends it. */
  setDraft(text: string): void {
    this.#input.value = text;
    this.#input.setSelectionRange(text.length, text.length);
  }

  clearInput(): void {
    this.#input.value = "";
  }

  setComposer(state: ComposerState): void {
    this.#input.disabled = state.inputDisabled;
    this.#send.disabled = state.sendDisabled;
    this.#copy.text(this.#send, state.pending ? "session.pending" : "input.send");
    this.#copy.text(this.#counter, "input.counter", { n: state.count, max: state.max });
    const over = state.count > state.max;
    this.#counter.classList.toggle("over", over);
    this.#inlineError.hidden = !over;
    this.#input.setAttribute("aria-invalid", String(over));
    if (over) this.#copy.text(this.#inlineError, "input.tooLong", { max: state.max });
    if (over && !this.#overShown) this.live.announce(this.#inlineError.textContent ?? "");
    this.#overShown = over;
    this.#privacy.hidden = !this.empty;
  }

  /** The typing indicator of `waiting` and `verifying`, with its label (`null` hides it). */
  setIndicator(visible: boolean, label: Label | null): void {
    this.#status.hidden = !visible;
    if (label === null) {
      this.#copy.unbind(this.#statusText);
      this.#statusText.textContent = "";
      return;
    }
    this.#copy.text(this.#statusText, label.key, label.params);
  }

  /** The gauge: hidden without a share or below `VISITOR_SHARE_SHOWN_FROM_PERCENT`. */
  setUsage(share: number | null): void {
    const shown = share !== null && share >= VISITOR_SHARE_SHOWN_FROM_PERCENT;
    this.#usage.hidden = !shown;
    if (!shown) return;
    this.#copy.text(this.#usageText, "usage.share", { n: share });
    this.#usageFill.style.width = `${share}%`;
  }

  setNotice(notice: Notice | null): void {
    // Rebuilt only when it changes: `render` runs on every keystroke.
    const signature =
      notice === null
        ? ""
        : JSON.stringify([
            notice.label,
            notice.error,
            notice.contactUrl,
            notice.action?.label,
            notice.lead,
          ]);
    if (signature === this.#noticeSignature) return;
    this.#noticeSignature = signature;
    this.#notice.hidden = notice === null;
    this.#notice.replaceChildren();
    this.#copy.prune();
    if (notice === null) return;
    this.#notice.classList.toggle("error", notice.error);
    const said: string[] = notice.after === true ? [this.live.last] : [];
    for (const label of notice.lead === undefined ? [notice.label] : [notice.lead, notice.label]) {
      const text = make(this.#doc, "p", undefined, this.#notice);
      this.#copy.text(text, label.key, label.params);
      said.push(text.textContent ?? "");
    }
    this.live.announce(said.filter((text) => text !== "").join(" "));
    if (notice.contactUrl !== null) {
      const link = make(this.#doc, "a", undefined, this.#notice);
      link.href = notice.contactUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      this.#copy.text(link, "contact.link");
    }
    if (notice.action !== null) {
      const { run, label } = notice.action;
      const button = make(this.#doc, "button", undefined, this.#notice);
      button.type = "button";
      this.#copy.text(button, label.key, label.params);
      button.addEventListener("click", run);
    }
    this.#revealOfferError();
  }

  #revealOfferError(): void {
    if (this.#view !== "job-offer" || !this.visible) return;
    if (!this.#notice.hidden && this.#notice.classList.contains("error")) {
      this.#notice.scrollIntoView({ block: "nearest" });
    }
  }

  setSessionFailed(failed: boolean): void {
    if (failed && this.#sessionFailed.hidden) {
      this.live.announce(this.#sessionFailed.textContent ?? "");
    }
    this.#sessionFailed.hidden = !failed;
  }

  appendVisitor(text: string): void {
    this.#messages += 1;
    this.#renderWelcome();
    make(this.#doc, "div", "msg visitor", this.#log).textContent = text;
    this.#scrollToEnd();
  }

  appendAssistant(): AssistantView {
    this.#messages += 1;
    this.#renderWelcome();
    const view = new AssistantView(this.#doc, this.#copy, this.#log);
    this.#assistants.push(view);
    this.#scrollToEnd();
    return view;
  }

  appendDivider(label: Label): void {
    const divider = make(this.#doc, "p", "divider", this.#log);
    this.#copy.text(divider, label.key, label.params);
    this.live.announce(divider.textContent ?? "");
    this.#scrollToEnd();
  }

  clear(): void {
    for (const view of this.#assistants) view.dispose();
    this.#assistants.length = 0;
    this.#log.replaceChildren(this.#welcome);
    this.#messages = 0;
    this.#copy.prune();
    this.#renderWelcome();
  }

  dispose(): void {
    for (const view of this.#assistants) view.dispose();
  }

  #iconButton(parent: Node, key: CopyKey, glyph: string): HTMLButtonElement {
    const button = make(this.#doc, "button", "icon", parent);
    button.type = "button";
    button.textContent = glyph;
    this.#copy.text(button, key, undefined, "aria-label");
    this.#copy.text(button, key, undefined, "title");
    return button;
  }

  #renderWelcome(): void {
    this.#welcome.hidden = !this.empty;
    if (!this.empty) return;
    const parsed = parseScope(this.#scopeValue);
    const kind = parsed?.kind ?? "all";
    const params = parsed?.kind === "project" ? { id: parsed.id } : undefined;
    const intro = make(this.#doc, "p");
    this.#copy.text(intro, `welcome.${kind}`, params);
    this.#welcome.replaceChildren(intro);
  }

  #scrollToEnd(): void {
    this.#log.scrollTop = this.#log.scrollHeight;
  }
}
