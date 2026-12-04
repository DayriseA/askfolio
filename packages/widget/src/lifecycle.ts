// The widget controller (docs/08-widget.md §3, §5, §7): health-driven lifecycle, states, session,
// turns and notices. One instance per connection of the element; `destroy` (disconnect, or a
// `service-url` change) aborts every request and timer.
//
// Rule 1 (the portfolio never depends on the service): nothing here throws into the host page,
// blocks it, or loops requests. Health is called once at connect and again only on the visitor's
// `open()`; every other request answers a visitor action (Send, Retry), and the only automatic
// resend is the single one of docs/08 §5 after a `401` or a `404 not_found`.
//
// A job offer (docs/09-job-offer-analysis.md, docs/03 §7) is one more kind of turn, with the same
// session, states and failures as a chat turn; its report goes to the job-offer view, never into
// a conversation. Neither the offer text nor the PDF is kept once the analysis is delivered, and
// neither ever reaches an event or the console (rule 9).
import {
  type BudgetLevel,
  codePointLength,
  type DoneEvent,
  isScope,
  type JobOfferReport,
  type MessageEvent,
  normaliseOfferText,
  normaliseVisitorText,
  type ProgressEvent,
  renderReportText,
  type Scope,
  WIDGET_HEALTH_MAX_AGE_MS,
  WIDGET_RETRY_AFTER_FALLBACK_SECONDS,
  WIDGET_WAKING_DELAY_MS,
} from "@askfolio/shared";
import { deepActiveElement } from "./a11y.js";
import { type WidgetAttributes, warnInvalidScope } from "./attributes.js";
import {
  type AssistantView,
  Copy,
  type Label,
  LauncherView,
  type Notice,
  PanelView,
} from "./chat-view.js";
import { emit, type WidgetErrorCode } from "./events.js";
import { checkHealth, type HealthResult } from "./health.js";
import { megabytes, offerLabel } from "./job-offer-view.js";
import { resendPlan } from "./resend.js";
import { Session } from "./session.js";
import {
  type AskfolioState,
  type AskfolioView,
  blocksInput,
  isBusy,
  type OpenOptions,
} from "./state.js";
import {
  type Failure,
  isDropped,
  post,
  postJson,
  readStream,
  readUsage,
  type Usage,
} from "./stream.js";
import { STYLES } from "./styles.js";
import { TurnstileChallenge } from "./turnstile.js";
import { checkOfferText, checkPdf, type OfferInput, offerBody, offerLength } from "./upload.js";

/** Longest delay `setTimeout` accepts. */
const MAX_TIMEOUT_MS = 2_147_483_647;

type Conversation = { scope: Scope; id: string | undefined; generation: number };
type TurnRequest = {
  scope: Scope;
  message: string;
  conversationId: string | undefined;
  generation: number;
};

function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

function truncateCodePoints(text: string, max: number): string {
  return codePointLength(text) <= max ? text : Array.from(text).slice(0, max).join("");
}

/** The `waiting` or `verifying` label of a `progress` event (docs/08 §7). */
export function progressLabel(progress: ProgressEvent): Label {
  switch (progress.stage) {
    case "exploring":
      return progress.tool === "read_file" && progress.path !== undefined
        ? { key: "status.reading", params: { path: progress.path } }
        : { key: "status.searching" };
    case "writing":
      return { key: "status.writing" };
    case "verifying":
      return { key: "status.checking" };
  }
}

export class Controller {
  readonly #element: HTMLElement;
  readonly #shadow: ShadowRoot;
  readonly #abort = new AbortController();
  readonly #session: Session;
  readonly #copy: Copy;
  #attributes: WidgetAttributes;
  readonly #serviceUrl: string;
  #state: AskfolioState = "unavailable";
  #health: HealthResult | null = null;
  #healthCheck: Promise<void> | null = null;
  #budgetResetAt: number | null = null;
  /** The visitor's share and the budget level last received (docs/03 §2.2), and when. */
  #share: number | null = null;
  #level: BudgetLevel | null = null;
  #usageAt = 0;
  /** When the `limited` state ends, and whether the visitor's spend ceiling caused it (D31). */
  #limitedUntil = 0;
  #visitorLimited = false;
  /** How the turn that reached the visitor's limit ended: its answer, or a failure; else null. */
  #limitedAfter: "answer" | "failure" | null = null;
  #hidden = false;
  #destroyed = false;
  #root: HTMLElement | null = null;
  #launcher: LauncherView | null = null;
  #panel: PanelView | null = null;
  #view: AskfolioView = "chat";
  #conversation: Conversation;
  #busy = false;
  #lastMessage = "";
  #label: Label | null = null;
  #errorKey: "error.generic" | "error.network" = "error.generic";
  #sessionFailed = false;
  #conversationLimit = false;
  #pendingOpen: OpenOptions | null = null;
  #limitedTimer: ReturnType<typeof setTimeout> | undefined;
  #waking = false;
  #sessionWatched = false;
  #turnWatched = false;
  /** Kind of the turn in flight, or of the last one. */
  #kind: "chat" | "job-offer" = "chat";
  /** The element focused when `open()` was called, focused again on close (docs/08 §11). */
  #opener: Element | null = null;
  #offerError: Label | null = null;

  constructor(
    element: HTMLElement,
    shadow: ShadowRoot,
    serviceUrl: string,
    attributes: WidgetAttributes,
  ) {
    this.#element = element;
    this.#shadow = shadow;
    this.#serviceUrl = serviceUrl;
    this.#attributes = attributes;
    this.#copy = new Copy(attributes.lang);
    // The challenge goes in a `<div slot="turnstile">` child of the element (docs/08 §6).
    this.#session = new Session(
      serviceUrl,
      this.#abort.signal,
      new TurnstileChallenge(() => element, { slot: "turnstile", theme: "auto" }),
    );
    this.#conversation = { scope: attributes.scope, id: undefined, generation: 0 };
  }

  get state(): AskfolioState {
    return this.#state;
  }

  /** Connect: health with its timeout; nothing is visible until it resolves. */
  start(): void {
    let check: Promise<void> | null = null;
    check = (async () => {
      const result = await checkHealth(this.#serviceUrl, this.#abort.signal);
      if (this.#healthCheck === check) this.#healthCheck = null;
      if (result === null || this.#destroyed) return;
      if (this.#attributes.hideWhenUnavailable && result.state !== "idle") {
        // Hidden at load time: nothing is rendered until the page reloads (S42).
        // `state` still reports the result (docs/08 §7), for the host's own buttons.
        this.#health = result;
        this.#hidden = true;
        this.#pendingOpen = null;
        this.#setState(result.state);
        return;
      }
      this.#mount();
      this.#applyHealth(result);
      this.#render();
    })();
    this.#healthCheck = check;
    void check.catch(() => undefined);
  }

  /** Disconnect: aborts every request, removes the Turnstile widget, drops the token. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#abort.abort();
    clearTimeout(this.#limitedTimer);
    this.#session.destroy();
    this.#panel?.dispose();
    this.#shadow.replaceChildren();
  }

  open(options: OpenOptions): void {
    if (this.#destroyed || this.#hidden) return;
    if (this.#panel?.visible !== true && this.#pendingOpen === null) {
      this.#opener = deepActiveElement(this.#element.ownerDocument);
    }
    this.#pendingOpen = options;
    void this.#openWhenReady().catch(() => undefined);
  }

  close(): void {
    const panel = this.#panel;
    if (panel === null || !panel.visible) return;
    const doc = this.#element.ownerDocument;
    const active = deepActiveElement(doc);
    // Focus goes back only when it was in the panel (or nowhere), never away from the host page.
    const restore = panel.focused || active === null || active === doc.body;
    panel.hide();
    this.#render();
    const opener = this.#opener;
    this.#opener = null;
    if (restore) {
      const target =
        opener !== null && opener !== doc.body && opener.isConnected
          ? opener
          : this.#launcher?.button;
      (target as HTMLElement | undefined)?.focus();
    }
    emit(this.#element, "askfolio:close", {});
  }

  updateAttributes(attributes: WidgetAttributes): void {
    const previous = this.#attributes;
    this.#attributes = attributes;
    if (attributes.lang !== previous.lang) {
      if (this.#panel !== null) this.#panel.setLang(attributes.lang);
      else this.#copy.setLang(attributes.lang);
      if (this.#root !== null) this.#root.lang = attributes.lang;
    }
    if (this.#root !== null && attributes.noLauncher !== previous.noLauncher) {
      if (attributes.noLauncher) {
        this.#launcher?.button.remove();
        this.#launcher = null;
      } else this.#createLauncher();
    }
    this.#panel?.setLinks(attributes.privacyUrl);
    this.#render();
  }

  // Health and states.

  #needsRecheck(now: number): boolean {
    const health = this.#health;
    if (health === null) return true;
    if (health.state === "idle") return now - health.at > WIDGET_HEALTH_MAX_AGE_MS;
    if (health.state === "budget-exhausted") {
      return now >= (this.#budgetResetAt ?? nextUtcMidnight(health.at));
    }
    return true;
  }

  async #openWhenReady(): Promise<void> {
    if (this.#healthCheck !== null) await this.#healthCheck;
    else if (this.#needsRecheck(Date.now())) await this.#recheck();
    if (this.#destroyed || this.#hidden || this.#root === null) return;
    const options = this.#pendingOpen;
    this.#pendingOpen = null;
    if (options !== null) this.#show(options);
  }

  #recheck(): Promise<void> {
    let check: Promise<void> | null = null;
    check = (async () => {
      const result = await checkHealth(this.#serviceUrl, this.#abort.signal);
      if (this.#healthCheck === check) this.#healthCheck = null;
      if (result !== null && !this.#destroyed) this.#applyHealth(result);
    })();
    this.#healthCheck = check;
    return check;
  }

  #applyHealth(result: HealthResult): void {
    this.#health = result;
    this.#applyUsage({ share: null, level: result.level ?? null }, result.at);
    this.#budgetResetAt = result.state === "budget-exhausted" ? nextUtcMidnight(result.at) : null;
    // A turn in flight, a quota wait or a shown error keep their state; health may only end a
    // `unavailable` or `budget-exhausted` state, or start one.
    if (this.#busy || this.#state === "limited") return;
    if (this.#state === "error" && result.state === "idle") return;
    this.#setState(result.state);
  }

  #setState(next: AskfolioState): void {
    const previous = this.#state;
    if (next !== previous) {
      this.#state = next;
      emit(this.#element, "askfolio:statechange", { state: next, previous });
    }
    this.#render();
  }

  // DOM.

  #mount(): void {
    if (this.#root !== null) return;
    const doc = this.#element.ownerDocument;
    const style = doc.createElement("style");
    style.textContent = STYLES;
    const root = doc.createElement("div");
    root.className = "root";
    root.lang = this.#copy.lang;
    this.#shadow.replaceChildren(style, root);
    this.#root = root;
    if (!this.#attributes.noLauncher) this.#createLauncher();
  }

  #createLauncher(): void {
    if (this.#root === null || this.#launcher !== null) return;
    this.#launcher = new LauncherView(this.#element.ownerDocument, this.#root, this.#copy, () => {
      if (this.#panel?.visible === true) this.close();
      else this.open({});
    });
    // The panel, when it exists, stays after the launcher in the DOM order.
    if (this.#panel !== null) this.#root.append(this.#panel.node);
  }

  #ensurePanel(): PanelView {
    if (this.#panel !== null) return this.#panel;
    const root = this.#root as HTMLElement;
    const panel = new PanelView(this.#element.ownerDocument, root, this.#copy, {
      send: () => this.#send(),
      input: () => this.#render(),
      close: () => this.close(),
      newConversation: () => this.#newConversation(),
      sessionRetry: () => {
        void this.#createSession().catch(() => undefined);
        // The retry button hides: the focus stays in the dialog.
        panel.focus();
      },
      jobOffer: () => this.#switchView("job-offer"),
      offer: {
        submit: () => this.#submitOffer(),
        file: (file) => void this.#chooseFile(file).catch(() => undefined),
        input: () => this.#offerInput(),
        back: () => this.#switchView("chat"),
      },
    });
    panel.setScope(this.#conversation.scope);
    panel.setLinks(this.#attributes.privacyUrl);
    this.#panel = panel;
    return panel;
  }

  #notice(): Notice | null {
    const contactUrl = this.#attributes.contactUrl;
    switch (this.#state) {
      case "unavailable":
        return { label: { key: "unavailable.text" }, error: false, contactUrl, action: null };
      case "budget-exhausted":
        return {
          label: { key: "budget.text", params: { time: this.#hour(this.#budgetResetAt) } },
          error: false,
          contactUrl,
          action: null,
        };
      case "limited":
        return {
          label: this.#visitorLimited
            ? { key: "usage.reached", params: { time: this.#hour(this.#limitedUntil) } }
            : { key: "limited.text" },
          error: false,
          contactUrl,
          action: null,
          // The turn's outcome stays told: its failure as a line, its answer read first.
          ...(this.#limitedAfter === "failure" ? { lead: { key: this.#errorKey } } : {}),
          after: this.#limitedAfter === "answer",
        };
      case "error":
        return {
          label: { key: this.#errorKey },
          error: true,
          contactUrl: null,
          action: { label: { key: "error.retry" }, run: () => this.#retry() },
        };
      case "idle":
        return this.#conversationLimit && this.#view === "chat"
          ? {
              label: { key: "limited.conversation" },
              error: false,
              contactUrl: null,
              action: {
                label: { key: "panel.newConversation" },
                run: () => this.#newConversation(),
              },
            }
          : this.#fresh() && this.#level === "near_limit"
            ? {
                label: { key: "budget.near", params: { time: this.#hour(null) } },
                error: false,
                contactUrl: null,
                action: null,
                // Read after the answer a turn just gave, never in its place.
                after: true,
              }
            : // A turn's `done` said the day closed: a line, the state unchanged (task 62, C1).
              this.#fresh() && this.#level === "exhausted"
              ? {
                  label: { key: "budget.text", params: { time: this.#hour(null) } },
                  error: false,
                  contactUrl,
                  action: null,
                  after: true,
                }
              : null;
      default:
        return null;
    }
  }

  #render(): void {
    const panel = this.#panel;
    this.#launcher?.update(
      this.#state === "unavailable" || this.#state === "budget-exhausted",
      panel?.visible === true,
    );
    if (panel === null) return;
    const busy = isBusy(this.#state);
    panel.setNotice(this.#notice());
    panel.setUsage(this.#fresh() ? this.#share : null);
    panel.setSessionFailed(this.#sessionFailed);
    const waitingLabel: Label | null = this.#waking ? { key: "status.waking" } : this.#label;
    const sessionWaking = this.#session.pending && this.#waking;
    panel.setIndicator(
      this.#state === "waiting" || this.#state === "verifying" || sessionWaking,
      this.#state === "verifying" && !this.#waking ? { key: "status.checking" } : waitingLabel,
    );
    const count = codePointLength(normaliseVisitorText(panel.inputValue));
    const max = this.#session.limits.maxMessageChars;
    const inputDisabled = blocksInput(this.#state);
    const turnBusy = busy || this.#busy || this.#session.pending || inputDisabled;
    panel.setComposer({
      inputDisabled,
      sendDisabled: turnBusy || count === 0 || count > max,
      pending: this.#session.pending,
      count,
      max,
    });
    panel.setBusy(this.#busy && this.#kind === "chat");
    const limits = this.#session.limits;
    panel.setLimits(limits);
    const offer = panel.createdOffer;
    if (offer === null) return;
    const length = offer.file === null ? offerLength(offer.text) : 0;
    offer.setComposer({
      submitDisabled:
        turnBusy || (offer.file === null && (length === 0 || length > limits.jobOfferMaxTextChars)),
      pending: this.#session.pending,
    });
    offer.setBusy(this.#busy && this.#kind === "job-offer");
  }

  #switchView(view: AskfolioView): void {
    const panel = this.#panel;
    if (panel === null) return;
    this.#view = view;
    panel.setView(view);
    this.#render();
    panel.focus();
  }

  /** The label of `waiting`, announced at most once per stage of the turn (docs/08 §11). */
  #progress(label: Label, stage: string): void {
    this.#label = label;
    this.#panel?.live.stage(stage, this.#copy.get(label.key, label.params));
  }

  // Opening.

  #show(options: OpenOptions): void {
    const panel = this.#ensurePanel();
    let scope = this.#attributes.scope;
    if (options.scope !== undefined) {
      if (isScope(options.scope)) scope = options.scope;
      else warnInvalidScope(options.scope, "the default scope");
    }
    if (scope !== this.#conversation.scope) this.#changeScope(scope);
    const hasDraft = typeof options.draft === "string" && options.draft !== "";
    if (typeof options.draft === "string") {
      panel.setDraft(truncateCodePoints(options.draft, this.#session.limits.maxMessageChars));
    }
    this.#view = options.view === "job-offer" ? "job-offer" : "chat";
    panel.setView(this.#view);
    const wasVisible = panel.visible;
    panel.show();
    this.#render();
    panel.focus();
    if (!wasVisible) {
      emit(this.#element, "askfolio:open", { scope, view: this.#view, hasDraft });
    }
    // First open: the Turnstile challenge and the session, while the visitor types.
    if (this.#state === "idle" && !this.#session.ready && !this.#sessionFailed) {
      void this.#createSession().catch(() => undefined);
    }
  }

  #changeScope(scope: Scope): void {
    const panel = this.#ensurePanel();
    const hadMessages = !panel.empty;
    this.#conversation = {
      scope,
      id: undefined,
      generation: this.#conversation.generation + 1,
    };
    this.#conversationLimit = false;
    panel.setScope(scope);
    if (hadMessages) {
      panel.appendDivider({
        key: "conversation.scopeChanged",
        params: { scope: this.#scopeName(scope) },
      });
    }
  }

  #scopeName(scope: Scope): string {
    if (scope === "profile") return this.#copy.get("scope.profile");
    if (scope === "all") return this.#copy.get("scope.all");
    return this.#copy.get("scope.project", { id: scope.slice("project:".length) });
  }

  #newConversation(): void {
    if (this.#busy) return;
    this.#conversation = {
      scope: this.#conversation.scope,
      id: undefined,
      generation: this.#conversation.generation + 1,
    };
    this.#conversationLimit = false;
    this.#panel?.clear();
    if (this.#state === "error") this.#setState("idle");
    else this.#render();
    this.#panel?.focus();
  }

  #retry(): void {
    const panel = this.#panel;
    if (panel === null) return;
    // A job offer stays in its form after a failure: the visitor submits it again.
    if (this.#kind === "chat") panel.setDraft(this.#lastMessage);
    this.#setState("idle");
    panel.focus();
  }

  // Session.

  /** Waking label for the first request of each kind (docs/08 §7, S84 (e)). */
  #watchWaking(kind: "session" | "turn", request: Promise<unknown>): void {
    if (kind === "session" ? this.#sessionWatched : this.#turnWatched) return;
    if (kind === "session") this.#sessionWatched = true;
    else this.#turnWatched = true;
    const timer = setTimeout(() => {
      this.#waking = true;
      this.#panel?.live.stage("waking", this.#copy.get("status.waking"));
      this.#render();
    }, WIDGET_WAKING_DELAY_MS);
    void request.finally(() => {
      clearTimeout(timer);
      if (this.#waking) {
        this.#waking = false;
        if (!this.#destroyed) this.#render();
      }
    });
  }

  /** Creates a session; on failure shows it and resolves to `false`. */
  async #createSession(): Promise<boolean> {
    const siteKey = this.#health?.siteKey ?? null;
    if (siteKey === null || this.#destroyed) return false;
    this.#sessionFailed = false;
    const creating = this.#session.create(siteKey, (request) =>
      this.#watchWaking("session", request),
    );
    this.#render();
    const outcome = await creating;
    if (outcome === "aborted" || this.#destroyed) return false;
    if (outcome.ok) {
      this.#applyUsage(this.#session.usage);
      this.#render();
      return true;
    }
    const failure = outcome.failure;
    if (
      failure.kind === "turnstile" ||
      (failure.kind === "http" && failure.code === "turnstile_failed")
    ) {
      this.#sessionFailed = true;
      this.#error("turnstile_failed", failure.kind === "http" ? failure.status : undefined);
      this.#render();
      return false;
    }
    this.#applyFailure(failure);
    return false;
  }

  // Turns.

  #send(): void {
    const panel = this.#panel;
    if (panel === null || this.#busy || isBusy(this.#state) || blocksInput(this.#state)) return;
    const message = normaliseVisitorText(panel.inputValue);
    const length = codePointLength(message);
    if (length === 0 || length > this.#session.limits.maxMessageChars) return;
    panel.clearInput();
    this.#conversationLimit = false;
    this.#lastMessage = message;
    this.#kind = "chat";
    panel.live.reset();
    panel.appendVisitor(message);
    const request: TurnRequest = {
      scope: this.#conversation.scope,
      message,
      conversationId: this.#conversation.id,
      generation: this.#conversation.generation,
    };
    emit(this.#element, "askfolio:message", {
      role: "visitor",
      kind: "chat",
      scope: request.scope,
      length,
      ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
    });
    this.#busy = true;
    this.#label = null;
    this.#setState("waiting");
    void this.#runTurn(request, false).catch(() => this.#endTurn("error.generic"));
  }

  async #runTurn(request: TurnRequest, retried: boolean): Promise<void> {
    if (!this.#session.ready && !(await this.#createSession())) {
      // The session failure is shown; the message goes back to the input.
      if (this.#destroyed) return;
      this.#busy = false;
      this.#panel?.setDraft(request.message);
      if (isBusy(this.#state)) this.#setState("idle");
      else this.#render();
      return;
    }
    const body = {
      scope: request.scope,
      message: request.message,
      ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
    };
    const pending = postJson(
      `${this.#serviceUrl}/v1/chat`,
      body,
      this.#session.bearer(),
      200,
      this.#abort.signal,
    );
    this.#watchWaking("turn", pending);
    const result = await pending;
    if (result === "aborted" || this.#destroyed) return;
    if (!result.ok) {
      this.#turnFailure(request, retried, result.failure);
      return;
    }
    await this.#readTurn(result.value, request);
  }

  #turnFailure(request: TurnRequest, retried: boolean, failure: Failure): void {
    const plan = resendPlan(failure, {
      hasConversation: request.conversationId !== undefined,
      alreadyResent: retried,
    });
    if (plan !== null) {
      // docs/08 §5: one resend, without the conversation (it belongs to the old session or is
      // gone); a 401 also needs a new session.
      if (plan === "new_session") this.#session.discard();
      if (request.conversationId !== undefined) this.#expireConversation(request);
      void this.#runTurn({ ...request, conversationId: undefined }, true).catch(() =>
        this.#endTurn("error.generic"),
      );
      return;
    }
    this.#busy = false;
    this.#applyFailure(failure);
    if (this.#state !== "error") this.#panel?.setDraft(request.message);
    this.#render();
  }

  #expireConversation(request: TurnRequest): void {
    if (request.generation !== this.#conversation.generation) return;
    this.#conversation = { ...this.#conversation, id: undefined };
    this.#panel?.appendDivider({ key: "conversation.expired" });
  }

  async #readTurn(response: Response, request: TurnRequest): Promise<void> {
    const panel = this.#ensurePanel();
    let assistant: AssistantView | null = null;
    const bubble = (): AssistantView => {
      assistant ??= panel.appendAssistant();
      return assistant;
    };
    let text = "";
    let message: MessageEvent | null = null;
    let done: DoneEvent | null = null;
    let errorCode: WidgetErrorCode | null = null;
    const end = await readStream(
      response,
      (event) => {
        switch (event.event) {
          case "progress": {
            const label = progressLabel(event.data);
            if (this.#state === "streaming") {
              bubble().setLine(label);
              panel.live.stage(event.data.stage, this.#copy.get(label.key, label.params));
            } else {
              this.#progress(label, event.data.stage);
              this.#setState(event.data.stage === "verifying" ? "verifying" : "waiting");
            }
            break;
          }
          case "delta":
            text += event.data.text;
            bubble().setLine(null);
            bubble().stream(text);
            this.#setState("streaming");
            break;
          case "message":
            message = event.data;
            bubble().setLine(null);
            bubble().finish(event.data.text, event.data.validation === "not_required");
            // The final text, announced once (docs/08 §11).
            panel.live.announce(bubble().text);
            break;
          case "sources":
            bubble().setSources(event.data.files);
            break;
          case "error":
            errorCode = event.data.code;
            break;
          case "done":
            done = event.data;
            break;
          case "result":
            // Job-offer reports are rendered by the job-offer view, never in the chat.
            break;
        }
      },
      this.#abort.signal,
    );
    if (end === "aborted" || this.#destroyed) return;
    this.#busy = false;
    this.#label = null;
    const final = message as MessageEvent | null;
    const last = done as DoneEvent | null;
    if (isDropped(end)) {
      bubble().interrupted();
      this.#errorKey = "error.network";
      this.#error("stream_dropped");
      this.#setState("error");
      return;
    }
    // The usage of every `done`, whatever its status, before the state is chosen.
    if (last !== null) this.#applyUsage(readUsage(last));
    if (errorCode !== null || final === null || last === null) {
      if (final === null && (assistant as AssistantView | null)?.hasText === true) {
        bubble().interrupted();
      }
      this.#endTurn("error.generic", errorCode ?? "internal_error");
      return;
    }
    if (last.conversationId !== undefined && request.generation === this.#conversation.generation) {
      this.#conversation = { ...this.#conversation, id: last.conversationId };
    }
    emit(this.#element, "askfolio:message", {
      role: "assistant",
      kind: "chat",
      scope: request.scope,
      length: codePointLength(final.text),
      ...(last.conversationId === undefined ? {} : { conversationId: last.conversationId }),
      turnId: last.turnId,
      validation: final.validation,
    });
    if (!this.#enterLimit("answer")) this.#setState("idle");
  }

  // Job offers (docs/09, docs/03 §7, §8.3).

  #setOfferError(label: Label | null, field: "text" | "file" = "text"): void {
    this.#offerError = label;
    const text = this.#panel?.createdOffer?.setError(label, field) ?? "";
    if (label !== null) this.#panel?.live.announce(text);
  }

  /** Typing: the too-long error follows the text; any other text error goes away. */
  #offerInput(): void {
    const offer = this.#panel?.createdOffer;
    if (offer === undefined || offer === null) return;
    const max = this.#session.limits.jobOfferMaxTextChars;
    const over = offerLength(offer.text) > max;
    if (over && this.#offerError?.key !== "jobOffer.errorTooLong") {
      this.#setOfferError({ key: "jobOffer.errorTooLong", params: { max } });
    } else if (!over && this.#offerError !== null) {
      this.#setOfferError(null);
    }
    this.#render();
  }

  /** A chosen file is checked at once; a refused one is not kept (docs/08 §7). */
  async #chooseFile(file: File | null): Promise<void> {
    const offer = this.#panel?.offer;
    if (offer === undefined) return;
    const problem = file === null ? null : await checkPdf(file, this.#session.limits);
    if (this.#destroyed) return;
    offer.setFile(problem === null ? file : null);
    this.#setOfferError(problem === null ? null : offerLabel(problem), "file");
    this.#render();
  }

  #submitOffer(): void {
    const panel = this.#panel;
    if (panel === null || this.#busy || isBusy(this.#state) || blocksInput(this.#state)) return;
    const offer = panel.offer;
    const limits = this.#session.limits;
    let input: OfferInput;
    let length = 0;
    if (offer.file !== null) {
      input = { kind: "pdf", file: offer.file };
    } else {
      const text = normaliseOfferText(offer.text);
      length = codePointLength(text);
      const problem = checkOfferText(length, limits);
      if (problem !== null) {
        this.#setOfferError(offerLabel(problem));
        this.#render();
        return;
      }
      input = { kind: "text", text };
    }
    this.#setOfferError(null);
    offer.clearResult();
    this.#kind = "job-offer";
    panel.live.reset();
    emit(this.#element, "askfolio:message", {
      role: "visitor",
      kind: "job-offer",
      scope: "all",
      length,
    });
    this.#busy = true;
    if (input.kind === "pdf") this.#progress({ key: "status.uploading" }, "uploading");
    else this.#progress({ key: "status.readingOffer" }, "readingOffer");
    this.#setState("waiting");
    void this.#runOffer(input, false).catch(() => this.#endTurn("error.generic"));
  }

  async #runOffer(input: OfferInput, retried: boolean): Promise<void> {
    if (!this.#session.ready && !(await this.#createSession())) {
      if (this.#destroyed) return;
      this.#busy = false;
      this.#label = null;
      if (isBusy(this.#state)) this.#setState("idle");
      else this.#render();
      return;
    }
    const pending = post(
      `${this.#serviceUrl}/v1/job-offer`,
      offerBody(input),
      this.#session.bearer(),
      200,
      this.#abort.signal,
    );
    this.#watchWaking("turn", pending);
    const result = await pending;
    if (result === "aborted" || this.#destroyed) return;
    if (!result.ok) {
      this.#offerFailure(input, retried, result.failure);
      return;
    }
    if (input.kind === "pdf") {
      this.#progress({ key: "status.readingOffer" }, "readingOffer");
      this.#render();
    }
    await this.#readOffer(result.value);
  }

  #offerFailure(input: OfferInput, retried: boolean, failure: Failure): void {
    if (resendPlan(failure, { hasConversation: false, alreadyResent: retried }) === "new_session") {
      // docs/08 §5: a new session, then the same request once.
      this.#session.discard();
      void this.#runOffer(input, true).catch(() => this.#endTurn("error.generic"));
      return;
    }
    this.#busy = false;
    this.#label = null;
    const limits = this.#session.limits;
    const pdf = input.kind === "pdf";
    const inline: Label | null =
      failure.kind !== "http"
        ? null
        : failure.code === "document_unreadable"
          ? { key: "jobOffer.errorUnreadable" }
          : failure.code === "unsupported_media_type"
            ? { key: "jobOffer.errorType" }
            : failure.code !== "payload_too_large"
              ? null
              : pdf
                ? {
                    key: "jobOffer.errorSize",
                    params: { size: megabytes(limits.jobOfferMaxPdfBytes) },
                  }
                : { key: "jobOffer.errorTooLong", params: { max: limits.jobOfferMaxTextChars } };
    if (inline !== null && failure.kind === "http") {
      // An offer the service refused shows inline, without leaving `idle` (docs/08 §7); a
      // refused file is dropped, so that the visitor can paste the text instead.
      this.#error(failure.code, failure.status);
      if (pdf) this.#panel?.createdOffer?.setFile(null);
      this.#setOfferError(inline, pdf ? "file" : "text");
      this.#setState("idle");
      return;
    }
    this.#applyFailure(failure);
    this.#render();
  }

  async #readOffer(response: Response): Promise<void> {
    const panel = this.#ensurePanel();
    const offer = panel.offer;
    let report: JobOfferReport | null = null;
    let refusal: MessageEvent | null = null;
    let done: DoneEvent | null = null;
    let errorCode: WidgetErrorCode | null = null;
    let toolSeen = false;
    const end = await readStream(
      response,
      (event) => {
        switch (event.event) {
          case "progress": {
            const progress = event.data;
            // `status.readingOffer` until the first `exploring` with a tool (docs/08 §7).
            const reading = progress.stage === "exploring" && progress.tool === undefined;
            if (!reading) toolSeen = true;
            const label: Label =
              reading && !toolSeen ? { key: "status.readingOffer" } : progressLabel(progress);
            this.#progress(label, reading && !toolSeen ? "readingOffer" : progress.stage);
            this.#setState(progress.stage === "verifying" ? "verifying" : "waiting");
            break;
          }
          case "result":
            report = event.data.report;
            break;
          case "message":
            refusal = event.data;
            break;
          case "error":
            errorCode = event.data.code;
            break;
          case "done":
            done = event.data;
            break;
          default:
            // `delta` is not part of a job-offer stream; `sources` are not shown with a report.
            break;
        }
      },
      this.#abort.signal,
    );
    if (end === "aborted" || this.#destroyed) return;
    this.#busy = false;
    this.#label = null;
    if (isDropped(end)) {
      this.#errorKey = "error.network";
      this.#error("stream_dropped");
      this.#setState("error");
      return;
    }
    const withheld = refusal as MessageEvent | null;
    const delivered = report as JobOfferReport | null;
    const last = done as DoneEvent | null;
    if (last !== null) this.#applyUsage(readUsage(last));
    if (errorCode !== null || last === null || (withheld === null && delivered === null)) {
      this.#endTurn("error.generic", errorCode ?? "internal_error");
      return;
    }
    const focus = panel.focused;
    let length: number;
    if (withheld !== null) {
      // A refused analysis is a message, never a report (docs/03 §8.3).
      offer.showRefusal(withheld.text);
      panel.live.announce(withheld.text);
      length = codePointLength(withheld.text);
    } else {
      const shown = delivered as JobOfferReport;
      panel.live.announce(offer.showReport(shown));
      length = codePointLength(renderReportText(shown));
    }
    offer.reset();
    if (focus) offer.result.focus();
    emit(this.#element, "askfolio:message", {
      role: "assistant",
      kind: "job-offer",
      scope: "all",
      length,
      turnId: last.turnId,
      ...(withheld === null ? {} : { validation: withheld.validation }),
    });
    if (!this.#enterLimit("answer")) this.#setState("idle");
  }

  /**
   * Ends a turn in state `error` with `key`, reporting `code`; in the limit state instead when the
   * turn's `done` said a limit is reached, since a retry would be refused.
   */
  #endTurn(key: "error.generic" | "error.network", code: WidgetErrorCode = "internal_error"): void {
    if (this.#destroyed) return;
    this.#busy = false;
    this.#label = null;
    this.#errorKey = key;
    this.#error(code);
    if (!this.#enterLimit("failure")) this.#setState("error");
  }

  // Failures (docs/08 §7).

  #error(code: WidgetErrorCode, httpStatus?: number): void {
    emit(
      this.#element,
      "askfolio:error",
      httpStatus === undefined ? { code } : { code, httpStatus },
    );
  }

  #applyFailure(failure: Failure): void {
    if (failure.kind === "network") {
      this.#errorKey = "error.network";
      this.#error("network_error");
      this.#setState("error");
      return;
    }
    this.#error(failure.code, failure.status);
    if (failure.usage !== undefined) this.#applyUsage(failure.usage);
    switch (failure.code) {
      case "rate_limited":
        this.#enterLimited(failure.retryAfter, failure.limit !== undefined);
        return;
      case "budget_exhausted": {
        const now = Date.now();
        this.#health = {
          state: "budget-exhausted",
          siteKey: this.#health?.siteKey ?? null,
          at: now,
          reason: null,
        };
        this.#budgetResetAt =
          failure.retryAfter === null ? nextUtcMidnight(now) : now + failure.retryAfter * 1000;
        this.#setState("budget-exhausted");
        return;
      }
      case "service_unavailable":
        this.#health = {
          state: "unavailable",
          siteKey: this.#health?.siteKey ?? null,
          at: Date.now(),
          reason: "http_status",
        };
        this.#setState("unavailable");
        return;
      case "conversation_limit":
        this.#conversationLimit = true;
        this.#setState("idle");
        return;
      default:
        this.#errorKey = "error.generic";
        this.#setState("error");
    }
  }

  #enterLimited(
    retryAfter: number | null,
    visitor = false,
    after: "answer" | "failure" | null = null,
  ): void {
    clearTimeout(this.#limitedTimer);
    const seconds = retryAfter ?? WIDGET_RETRY_AFTER_FALLBACK_SECONDS;
    this.#limitedUntil = Date.now() + seconds * 1000;
    this.#visitorLimited = visitor;
    this.#limitedAfter = after;
    this.#limitedTimer = setTimeout(
      () => {
        if (!this.#destroyed && this.#state === "limited") this.#setState("idle");
      },
      Math.min(seconds * 1000, MAX_TIMEOUT_MS),
    );
    this.#setState("limited");
  }

  // The visitor's share and the budget level (docs/08 §7, D31).

  /** Keeps what a response carried; a field it did not carry keeps its last value. */
  #applyUsage(usage: Usage, at: number = Date.now()): void {
    if (usage.share === null && usage.level === null) return;
    if (!this.#fresh(at)) this.#share = this.#level = null;
    if (usage.share !== null) this.#share = usage.share;
    if (usage.level !== null) this.#level = usage.level;
    this.#usageAt = at;
  }

  /** Whether the share and the level are of the UTC day of `now`: both start again at 00:00 UTC. */
  #fresh(now: number = Date.now()): boolean {
    return now < nextUtcMidnight(this.#usageAt);
  }

  /**
   * After a turn, from what its `done` said: the visitor at 100 % gives `limited` until 00:00 UTC,
   * as their next request would be refused, with the turn's outcome kept (`after`). A day the
   * `done` reports closed changes no state: `idle` shows it as a line, and only a `503
   * budget_exhausted` or health moves to `budget-exhausted`, whose openers a site may hide
   * (task 62, C1). False when the visitor's limit is not reached.
   */
  #enterLimit(after: "answer" | "failure"): boolean {
    if (!this.#fresh() || this.#share !== 100) return false;
    const now = Date.now();
    this.#enterLimited(Math.ceil((nextUtcMidnight(now) - now) / 1000), true, after);
    return true;
  }

  /** `at` (next 00:00 UTC when `null`) as an hour and minutes in the visitor's own time zone. */
  #hour(at: number | null): string {
    return new Date(at ?? nextUtcMidnight(Date.now())).toLocaleTimeString(this.#copy.lang, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
}
