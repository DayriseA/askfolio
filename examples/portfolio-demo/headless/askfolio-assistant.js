// The site's own chat interface on the Askfolio headless client (docs/14-headless-client.md).
// It runs as a module: if this file or the client fails to load, nothing runs and the chat stays
// hidden, while the rest of the page works (rule 1).
import {
  AI_DISCLOSURE,
  AskfolioClient,
  messageLength,
  OFFER_NOTICE,
  offerTextLength,
} from "/assets/askfolio-client.js";
import { renderMarkdown } from "/assets/askfolio-markdown.js";

const SERVICE_URL = "http://localhost:8787"; // <service-url>; it changes for production
const LOG_KEY = "site:askfolio-log"; // the page's own copy of the messages it shows
const lang = document.documentElement.lang.startsWith("fr") ? "fr" : "en";

// Every text of the interface. Translate them for another language; the disclosure and the
// job-offer notice come from the client in English and French.
const TEXT = {
  topic: (scope) =>
    scope === "profile"
      ? "Topic: the profile"
      : scope === "all"
        ? "Topic: the profile and all projects"
        : `Topic: the project ${scope.slice("project:".length)}`,
  newTopic: (label) => `New conversation. ${label}`,
  waiting: "Waiting for the assistant…",
  searching: "Looking through the files…",
  reading: (path) => `Reading ${path}`,
  writing: "Writing the answer…",
  checking: "Checking the answer before showing it…",
  readingOffer: "Reading the job offer…",
  sources: "Sources",
  stopped: "Stopped.",
  interrupted: "The answer was interrupted.",
  failed: "The assistant is temporarily unavailable. Please try again in a moment.",
  offerFailed: "The analysis failed temporarily. Please try again in a moment.",
  expired: "Your previous conversation expired. A new one has started.",
  full: "This conversation has reached its maximum length. Your next message starts a new one.",
  humanCheck: "The human check failed. Please try again.",
  network: "The assistant cannot be reached. Check your connection and try again.",
  generic: "Something went wrong. Please try again.",
  badTopic: "This topic is not available.",
  limited: "You have reached the message limit for now. Please come back later.",
  closing: "The previous answer is still closing. Please try again in a few seconds.",
  budget: (hour) => `The assistant has reached its daily limit and will be back at ${hour}.`,
  near: (hour) => `The assistant is close to its daily limit and may pause until ${hour}.`,
  share: (percent) => `You have used ${percent}% of your daily limit.`,
  reached: (hour) => `You have reached your limit for today. You can ask again from ${hour}.`,
  unavailable: "The assistant is temporarily unavailable. Please try again in a minute.",
  tooLong: (max) => `Your message is too long (${max} characters max).`,
  offerType: "Only PDF files are accepted.",
  offerSize: (bytes) => `The file is too large (${Math.round(bytes / 104857.6) / 10} MB max).`,
  offerUnreadable: "The text of this PDF could not be read. Please paste the offer instead.",
  offerShort: "This text is too short to be a job offer.",
  offerLong: (max) => `This text is too long (${max} characters max).`,
  summary: "Summary",
  requirements: "Requirements",
  importance: { must: "Required", nice: "Nice to have" },
  match: {
    strong: "Strong match",
    partial: "Partial match",
    none: "No evidence found",
    unknown: "Cannot be assessed",
  },
  profile: "Profile",
  gaps: "Gaps",
  questions: "Questions to ask the candidate",
  truncated: "The offer was long; only its first part was analysed.",
};

const $ = (selector) => document.querySelector(selector);
const chat = $("#askfolio");
const log = $("#askfolio-log");
const status = $("#askfolio-status");
const live = $("#askfolio-live");
const notice = $("#askfolio-notice");
const near = $("#askfolio-near");
const usage = $("#askfolio-usage");
const question = $("#askfolio-question");
const counter = $("#askfolio-counter");
const offer = $("#askfolio-offer"); // null on a site without job-offer analysis
const offerText = $("#askfolio-offer-text");
const offerPdf = $("#askfolio-offer-pdf");
const offerError = $("#askfolio-offer-error");
const report = $("#askfolio-report");
const challenge = $("#askfolio-turnstile");

const client = new AskfolioClient({
  serviceUrl: SERVICE_URL,
  turnstile: { container: challenge, size: "flexible" },
});

let scope = client.conversation?.scope ?? "all"; // a page load continues the stored conversation
let turning = false; // a message or a job offer is in flight
let blocked = null; // { until } while a notice says why nothing can be sent
let timer = 0;
let checking = null; // a health check under way, after a notice
let spoken = new Set(); // the progress stages already announced in this turn
let inChat = false; // the visitor's last click or focus was in the chat

// ─── Start: only when the service can answer (rule 1) ─────────────────────────────────────────

const health = await client.health();
if (health.status !== "unavailable") {
  document.querySelector(".askfolio-disclosure").textContent = AI_DISCLOSURE[lang];
  for (const node of document.querySelectorAll(".askfolio-offer-notice")) {
    node.textContent = OFFER_NOTICE[lang];
  }
  $("#askfolio-topic").textContent = TEXT.topic(scope);
  chat.hidden = false;
  showLog(); // once shown: a hidden log cannot scroll
  for (const button of document.querySelectorAll("[data-askfolio-scope]")) button.hidden = false;
  if (health.status === "budget_exhausted") closed(health.retryAt);
  count();
}

// ─── The page's message log (the service returns no history) ─────────────────────────────────

function readLog() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LOG_KEY));
    const valid = (item) =>
      Array.isArray(item) &&
      ["visitor", "assistant"].includes(item[0]) &&
      typeof item[1] === "string";
    // A record of another shape (another script, an older version of this one) is ignored.
    return Array.isArray(saved?.items) && saved.items.every(valid) ? saved : {};
  } catch {
    return {};
  }
}

function writeLog(value) {
  try {
    if (value === null) sessionStorage.removeItem(LOG_KEY);
    else sessionStorage.setItem(LOG_KEY, JSON.stringify(value));
  } catch {
    // Without storage, the messages are simply not shown again after a page load.
  }
}

function showLog() {
  const saved = readLog();
  if (saved.id !== undefined && saved.id === client.conversation?.id) {
    for (const [who, text] of saved.items) bubble(who, text);
    log.scrollTop = log.scrollHeight; // the latest messages in view
  } else writeLog(null); // the conversation it belonged to is gone (expired, or another tab)
}

function keep(conversationId, asked, answered) {
  if (conversationId === null) return; // not saved by the service: not shown again either
  const saved = readLog();
  const items = saved.id === conversationId ? saved.items : [];
  writeLog({ id: conversationId, items: [...items, ["visitor", asked], ["assistant", answered]] });
}

// ─── Drawing: text through textContent, answers through renderMarkdown, never innerHTML ───────

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className !== undefined) node.className = className;
  return node;
}

function bubble(who, text = "") {
  const item = log.appendChild(element("li", undefined, who));
  if (who === "assistant") item.replaceChildren(renderMarkdown(text));
  else item.textContent = text;
  return item;
}

function note(text, before = null) {
  if (text === "") return;
  const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
  log.insertBefore(element("li", text, "note"), before);
  if (before === null || atBottom) log.scrollTop = log.scrollHeight; // still following the log
  announce(text);
}

/** Scrolls the log, not the page, so that `item` is at its top. */
function reveal(item) {
  log.scrollTop += item.getBoundingClientRect().top - log.getBoundingClientRect().top;
}

function announce(text) {
  live.textContent = text;
}

function showSources(item, files) {
  if (files.length === 0) return;
  const list = element("ul");
  for (const file of files) {
    list.append(element("li", file.projectId ? `${file.path} (${file.projectId})` : file.path));
  }
  const details = element("details");
  details.append(element("summary", TEXT.sources), list);
  item.append(details);
}

function progressText({ stage, tool, path }) {
  if (stage === "writing") return TEXT.writing;
  if (stage === "verifying") return TEXT.checking;
  if (tool === "read_file" && path !== undefined) return TEXT.reading(path);
  return tool === undefined ? TEXT.readingOffer : TEXT.searching;
}

function setStatus(text, stage) {
  status.textContent = text;
  if (stage !== undefined && !spoken.has(stage)) {
    spoken.add(stage);
    announce(text);
  }
}

// ─── States: what can be sent, and the notices ────────────────────────────────────────────────

function refresh() {
  drawUsage();
  const tooLong = messageLength(question.value) > client.limits.maxMessageChars;
  $("#askfolio-send").disabled = turning || blocked !== null || tooLong;
  const analyse = $("#askfolio-analyse"); // absent without the job-offer form
  if (analyse !== null) analyse.disabled = turning || blocked !== null;
  $("#askfolio-stop").hidden = !turning;
  $("#askfolio-new").disabled = turning;
  log.setAttribute("aria-busy", String(turning));
}

/**
 * The visitor's share of their daily limit, as a gauge from 50 % (a sentence read in place and a
 * bar hidden from screen readers, never announced), and the near-limit line while nothing blocks.
 * Both come from what the service last said (`client.usage`); after 00:00 UTC both are null.
 */
function drawUsage() {
  const { visitorShare, budget, resetAt } = client.usage;
  usage.hidden = visitorShare === null || visitorShare < 50;
  if (!usage.hidden) {
    usage.querySelector("p").textContent = TEXT.share(visitorShare);
    usage.querySelector("span").style.width = `${visitorShare}%`;
  }
  near.hidden = (budget !== "near_limit" && budget !== "exhausted") || blocked !== null;
  near.textContent = near.hidden ? "" : dayLine(budget, resetAt);
}

/**
 * The line of the service's daily budget: close to its limit, or closed by the last turn. A line,
 * not a notice: only a refused request or health blocks the chat, so its answer stays reachable.
 * Both values come from the caller's one reading of `client.usage`.
 */
function dayLine(budget, resetAt) {
  return (budget === "exhausted" ? TEXT.budget : TEXT.near)(hour(resetAt));
}

/** `at` in the visitor's local time, hours and minutes: 00:00 UTC is 01:00 in Paris in winter. */
function hour(at) {
  return new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
}

/** The day is closed: until 00:00 UTC, whose local hour the notice gives. */
function closed(until) {
  block(TEXT.budget(hour(client.usage.resetAt)), until);
}

/**
 * The visitor's own limit, reached: nothing can be sent until `until`, the end of the refusal's
 * retryAfter, or else 00:00 UTC (a limit learnt from the end of a turn). Returns the notice.
 */
function reached(until = client.usage.resetAt) {
  const text = TEXT.reached(hour(until));
  block(text, until); // with the contact link
  return text;
}

/**
 * After a turn, ended or failed, from its last event, read after what was just announced: the
 * visitor at 100 % gets the limit notice at once, since their next request would be refused; a
 * day reported closed gets its line (drawn by `drawUsage`), and the chat stays open. Nothing when
 * a notice already blocks.
 */
function afterTurn() {
  const { visitorShare, budget, resetAt } = client.usage; // one reading: the share and its hour
  if (blocked !== null) return;
  const said = live.textContent;
  if (visitorShare === 100) announce(`${said} ${reached(resetAt)}`);
  else if (budget === "exhausted") announce(`${said} ${dayLine(budget, resetAt)}`);
}

function block(text, until, withContact = true) {
  clearTimeout(timer); // a previous pause must not clear this notice
  blocked = { until: until ?? 0 };
  notice.hidden = false;
  challenge.hidden = true; // no challenge, nor its last state ("Success"), under the notice
  notice.querySelector(".askfolio-notice-text").textContent = text;
  const contact = notice.querySelector(".askfolio-contact"); // absent until the human gives one
  if (contact !== null) contact.hidden = !withContact;
  announce(text);
  refresh();
}

function unblock() {
  clearTimeout(timer);
  blocked = null;
  notice.hidden = true;
  challenge.hidden = false; // in the layout again before the next session is needed
  refresh();
}

/** Blocks sending for `seconds`, then enables sending without a request. */
function pause(text, seconds, withContact) {
  block(text, Date.now() + seconds * 1000, withContact);
  timer = setTimeout(unblock, seconds * 1000);
}

/**
 * If a notice is still visible after its deadline, check health on the next visitor action
 * (focus, send or topic button). Concurrent calls share one request (section 5).
 */
function recheck() {
  if (blocked === null || Date.now() < blocked.until) return Promise.resolve();
  checking ??= client.health().then((answer) => {
    checking = null;
    if (answer.status === "available") unblock();
    else if (answer.status === "budget_exhausted") closed(answer.retryAt);
    else pause(TEXT.unavailable, 60);
  });
  return checking;
}

function count() {
  const max = client.limits.maxMessageChars;
  const length = messageLength(question.value);
  counter.textContent = length > max ? TEXT.tooLong(max) : `${length}/${max}`;
  refresh();
}

/** Every failure, as something the visitor sees. `say` writes a one-line message. */
function fail(error, say, failed = TEXT.failed) {
  switch (error.kind) {
    case "aborted":
      return say(TEXT.stopped);
    case "busy":
      return; // Send and Analyse are disabled during a turn
    case "input":
      return say(inputText(error));
    case "turnstile":
      return say(TEXT.humanCheck);
    case "unavailable":
      return error.status === "budget_exhausted"
        ? closed(Date.now() + 3_600_000)
        : pause(TEXT.unavailable, 60);
    case "network":
      return say(TEXT.network);
    case "dropped":
      return say(TEXT.interrupted);
    case "stream":
      return say(error.code === "service_unavailable" ? failed : TEXT.interrupted);
    case "http":
      if (error.code === "rate_limited" && error.limit === "visitor_daily_budget") {
        // The service's own word on when to send again: usually 00:00 UTC, sooner when the
        // refusal was written before that hour and is read after it.
        return reached(
          error.retryAfter === null ? undefined : Date.now() + error.retryAfter * 1000,
        );
      }
      if (error.code === "rate_limited") {
        // Several causes, one code, and the response does not say which (but for the visitor's
        // daily limit, above). A Retry-After of five
        // seconds or less is usually the service busy for a few seconds (a stream still closing
        // after a stop, the service full, turns in flight finishing), but a quota five seconds
        // from its reset gives the same response. Either way: a short wait, then send again.
        const seconds = error.retryAfter ?? 60;
        return seconds <= 5 ? pause(TEXT.closing, seconds, false) : pause(TEXT.limited, seconds);
      }
      if (error.code === "budget_exhausted") {
        return closed(Date.now() + (error.retryAfter ?? 3600) * 1000);
      }
      if (error.code === "service_unavailable") return pause(TEXT.unavailable, 60);
      if (error.code === "conversation_limit") {
        client.newConversation();
        return say(TEXT.full);
      }
      if (error.code === "invalid_scope") return say(TEXT.badTopic);
      return say(TEXT.generic);
  }
}

function inputText({ code, limit }) {
  if (code === "message_too_long") return TEXT.tooLong(limit);
  if (code === "offer_text_too_short") return TEXT.offerShort;
  if (code === "offer_text_too_long") return TEXT.offerLong(limit);
  if (code === "offer_pdf_type") return TEXT.offerType;
  if (code === "offer_pdf_too_large") return TEXT.offerSize(limit);
  if (code === "invalid_scope") return TEXT.badTopic;
  return ""; // message_empty: nothing to say
}

// ─── Coming back to the chat, or opening it on a topic ────────────────────────────────────────

chat.addEventListener("focusin", recheck); // with or without topic buttons

document.addEventListener("click", async (event) => {
  const button = event.target.closest?.("[data-askfolio-scope]");
  if (button === null || button === undefined || chat.hidden) return;
  await recheck();
  const next = button.dataset.askfolioScope;
  if (next !== scope) {
    if (log.children.length > 0) note(TEXT.newTopic(TEXT.topic(next)));
    scope = next; // the client starts a new conversation when the scope changes
    $("#askfolio-topic").textContent = TEXT.topic(scope);
  }
  const draft = button.dataset.askfolioDraft;
  if (draft !== undefined && question.value === "") question.value = draft; // never sent by itself
  count();
  chat.scrollIntoView({ block: "nearest" });
  question.focus();
});

// ─── A chat turn ──────────────────────────────────────────────────────────────────────────────

question.addEventListener("focus", async () => {
  await recheck(); // the health check a notice may need comes first
  if (client.session !== null || blocked !== null) return;
  const result = await client.connect(); // Turnstile runs while the visitor types
  if (result.ok) return count(); // the session's limits replace the defaults
  if (result.error.kind !== "aborted" && !turning) fail(result.error, note);
});

question.addEventListener("input", count);

question.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("#askfolio-ask").requestSubmit();
  }
});

$("#askfolio-stop").addEventListener("click", () => client.stop());

$("#askfolio-new").addEventListener("click", () => {
  client.newConversation();
  writeLog(null);
  log.replaceChildren();
});

$("#askfolio-ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (blocked !== null) await recheck(); // Enter, the focus in the field since the notice showed
  const asked = question.value;
  const length = messageLength(asked);
  if (turning || blocked !== null || length === 0 || length > client.limits.maxMessageChars) return;
  question.value = ""; // cleared now: what the visitor types during the turn is kept
  count();
  const sent = bubble("visitor", asked);
  const answer = bubble("assistant");
  log.scrollTop = log.scrollHeight; // the question in view, its answer below it
  let frame = 0;
  let draw = null;
  let final = false;
  turning = true;
  spoken = new Set();
  refresh();
  setStatus(TEXT.waiting);
  const result = await client.sendMessage({
    scope,
    message: asked,
    onText: (text, isFinal) => {
      // The whole text so far: replace what is shown, never append. The final text wins.
      setStatus("");
      cancelAnimationFrame(frame);
      draw = () => {
        const following = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
        answer.replaceChildren(renderMarkdown(text));
        if (following) reveal(sent); // until the question reaches the top; never once scrolled
      };
      if (isFinal) {
        final = true;
        draw();
        draw = null;
      } else frame = requestAnimationFrame(draw);
    },
    onProgress: (progress) => setStatus(progressText(progress), progress.stage),
    onConversationExpired: () => note(TEXT.expired, answer),
  });
  cancelAnimationFrame(frame); // no late frame: what streamed is drawn now, above any notice
  draw?.();
  turning = false;
  setStatus("");
  count(); // the send may have opened or renewed the session: its limits apply
  if (result.ok) {
    announce(answer.textContent); // the answer as text, before its sources are added
    showSources(answer, result.value.sources);
    keep(result.value.conversationId, asked, result.value.text);
    afterTurn(); // this answer may have used the rest of the visitor's limit, or of the day
    return;
  }
  if (answer.childNodes.length === 0) answer.remove(); // nothing arrived: no empty bubble
  fail(result.error, note);
  if (!final && question.value === "") {
    question.value = asked; // back in the input to send again, unless they typed since
    count();
  }
  afterTurn(); // a failed turn's last event may say a limit was reached: no retry then
});

// ─── A job offer ──────────────────────────────────────────────────────────────────────────────

// Refusals the visitor must act on: the file cannot work, so it is dropped.
const REFUSED_OFFER = {
  payload_too_large: () => TEXT.offerSize(client.limits.jobOfferMaxPdfBytes),
  unsupported_media_type: () => TEXT.offerType,
  document_unreadable: () => TEXT.offerUnreadable,
};

function dropFile() {
  offerPdf.value = "";
  offerText.disabled = false;
}

/** An offer error under the form, announced when it appears (`""` clears it). */
function offerProblem(text) {
  offerError.textContent = text;
  if (text !== "") announce(text);
}

// Where the visitor last clicked or moved the focus: the report takes the focus only from the chat.
for (const type of ["pointerdown", "focusin"]) {
  document.addEventListener(type, (event) => {
    inChat = chat.contains(event.target);
  });
}

// The job-offer form is optional: without it, `?.` skips its three listeners.
offerPdf?.addEventListener("change", async () => {
  const file = offerPdf.files[0];
  offerText.disabled = file !== undefined; // a file replaces the text
  const problem = file === undefined ? null : await client.checkOffer({ pdf: file });
  if (problem !== null) dropFile();
  offerProblem(problem === null ? "" : inputText(problem));
});

offerText?.addEventListener("input", () => {
  const max = client.limits.jobOfferMaxTextChars;
  const text = offerTextLength(offerText.value) > max ? TEXT.offerLong(max) : "";
  if (text !== offerError.textContent) offerProblem(text); // once, not at every key
});

offer?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (turning || blocked !== null) return;
  const file = offerPdf.files[0];
  const text = offerText.value;
  offerError.textContent = "";
  turning = true;
  spoken = new Set();
  refresh();
  report.setAttribute("aria-busy", "true");
  setStatus(TEXT.readingOffer);
  const result = await client.sendOffer({
    ...(file === undefined ? { text } : { pdf: file }),
    onProgress: (progress) => setStatus(progressText(progress), progress.stage),
  });
  turning = false;
  setStatus("");
  report.setAttribute("aria-busy", "false");
  count(); // as after a message: the session's limits apply
  // The fields stayed editable: drop only what was sent, never what the visitor typed or picked
  // during the analysis.
  const sentFile = file !== undefined && offerPdf.files[0] === file;
  if (!result.ok) {
    const refused = result.error.kind === "http" ? REFUSED_OFFER[result.error.code] : undefined;
    if (refused === undefined) {
      fail(result.error, offerProblem, TEXT.offerFailed);
      return afterTurn();
    }
    if (sentFile) dropFile();
    return offerProblem(refused());
  }
  if (offerText.value === text) offerText.value = ""; // the offer sent leaves the page; the
  if (sentFile) dropFile(); // service stores none either
  // The report takes the focus only while the chat is on screen: not once scrolled away. Measured
  // before the report is drawn, which may bring the chat's end back on screen.
  const box = chat.getBoundingClientRect();
  const onScreen = box.bottom >= 0 && box.top <= window.innerHeight;
  showReport(result.value);
  afterTurn();
  const active = document.activeElement;
  const typing = active?.matches?.("textarea, input") && active.value !== "";
  // The body has the focus when the disabled Analyse button dropped it, or after a click elsewhere.
  const stayed = chat.contains(active) || (active === document.body && inChat);
  if (onScreen && stayed && !typing) report.focus();
});

function showReport(outcome) {
  if (outcome.kind === "refused") {
    report.replaceChildren(element("p", outcome.text));
    return announce(outcome.text);
  }
  const { disclaimer, summary, requirements, gaps, questionsForCandidate, input } = outcome.report;
  const heading = (text) =>
    Object.assign(element("h4", text), { lang: document.documentElement.lang });
  const list = (lines) => {
    const node = element("ul");
    for (const line of lines) node.append(line instanceof Node ? line : element("li", line));
    return node;
  };
  const rows = requirements.map((item) => {
    const row = element("li", `${item.requirement}: ${TEXT.importance[item.importance]}, `);
    row.append(element("strong", TEXT.match[item.match]));
    const evidence = item.evidence.map((proof) => {
      const where = proof.projectId === "profile" ? TEXT.profile : proof.projectId;
      const files = proof.files?.length ? ` (${proof.files.join(", ")})` : "";
      return element("li", `${where}: ${proof.description}${files}`);
    });
    if (evidence.length > 0) row.append(list(evidence));
    return row;
  });
  report.lang = outcome.report.language; // the report is written in the offer's language
  report.replaceChildren(
    element("p", disclaimer, "askfolio-disclaimer"), // first, always
    heading(TEXT.summary),
    element("p", summary),
    heading(TEXT.requirements),
    list(rows),
    ...(gaps.length > 0 ? [heading(TEXT.gaps), list(gaps)] : []),
    ...(questionsForCandidate.length > 0
      ? [heading(TEXT.questions), list(questionsForCandidate)]
      : []),
    ...(input.truncated ? [element("p", TEXT.truncated)] : []),
  );
  announce(summary);
}
