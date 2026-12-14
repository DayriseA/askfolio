// The visitor's share and the service's budget (D9; docs/08 §7, §8, §11; docs/03 §2.2). The rule
// of `DayUsage`, which the widget and the headless client share: a missing field keeps its last
// value, a value is of the UTC day its request was sent on, a response read after the 00:00 UTC
// that followed its send is dropped, and nothing is read once the day has ended. In the widget:
// nothing below 50, the gauge from 50 (a sentence read in place, a bar hidden from assistive
// technology), `usage.reached` with the local hour and the contact link at 100, the near-limit
// line, the hour in `budget.text`, in English and in French; a service without the fields changes
// nothing.
import { afterEach, describe, expect, test, vi } from "vitest";
import "../src/index.js";
import { DayUsage } from "../src/usage.js";
import {
  chatAnswer,
  frame,
  HEALTH_OK,
  installTurnstile,
  jobOfferReport,
  jsonResponse,
  localHour,
  mount,
  noticeText,
  openReady,
  query,
  SESSION_OK,
  send,
  shadow,
  sseResponse,
  stubFetch,
  waitForState,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

const TURN = "t_b3JpZ2luYWxUdXJuSWQwMQ";
const CONVERSATION = "c_Q2k1bWdQbUZ0dTlXcmNKZg";
/** 2026-10-20T15:12:00Z: the next 00:00 UTC is 2026-10-21. */
const NOW = Date.UTC(2026, 9, 20, 15, 12, 0);
const MIDNIGHT = Date.UTC(2026, 9, 21);

function answer(usage: Record<string, unknown>): Response {
  return sseResponse(
    chatAnswer("Hello.", { turnId: TURN, conversationId: CONVERSATION, ...usage }),
  );
}

function gauge(el: Element): { shown: boolean; text: string; width: string } {
  const usage = query(el, ".usage");
  return {
    shown: !usage.hidden,
    text: usage.querySelector("p")?.textContent ?? "",
    width: usage.querySelector<HTMLElement>(".meter i")?.style.width ?? "",
  };
}

async function turnWith(
  usage: Record<string, unknown>,
  attributes: Record<string, string> = {},
  session: Record<string, unknown> = {},
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  installTurnstile();
  stubFetch({
    sessions: () => jsonResponse(201, { ...SESSION_OK, ...session }),
    chat: () => answer(usage),
  });
  const mounted = mount(attributes);
  await openReady(mounted.el);
  await send(mounted.el, "Hi");
  return mounted;
}

describe("DayUsage", () => {
  const NONE = { share: null, level: null };

  test("a value is read until the 00:00 UTC that follows its send, and not at or after it", () => {
    const usage = new DayUsage();
    expect(usage.read(NOW)).toEqual(NONE);
    usage.receive({ share: 40, level: "ok" }, NOW, NOW + 1000);
    expect(usage.read(MIDNIGHT - 1)).toEqual({ share: 40, level: "ok" });
    expect(usage.read(MIDNIGHT)).toEqual(NONE);
  });

  test("a missing field keeps its last value of the same day; a response with neither changes nothing", () => {
    const usage = new DayUsage();
    usage.receive({ share: 40, level: "near_limit" }, NOW, NOW);
    usage.receive({ share: null, level: "ok" }, NOW + 1000, NOW + 1000);
    expect(usage.read(NOW + 1000)).toEqual({ share: 40, level: "ok" });
    usage.receive({ share: 70, level: null }, NOW + 2000, NOW + 2000);
    expect(usage.read(NOW + 2000)).toEqual({ share: 70, level: "ok" });
    usage.receive(NONE, NOW + 3000, NOW + 3000);
    expect(usage.read(NOW + 3000)).toEqual({ share: 70, level: "ok" });
  });

  test("a value of a new day replaces the old day's, field by field from nothing", () => {
    const usage = new DayUsage();
    usage.receive({ share: 90, level: "near_limit" }, NOW, NOW);
    usage.receive({ share: 10, level: null }, MIDNIGHT + 1000, MIDNIGHT + 1000);
    expect(usage.read(MIDNIGHT + 1000)).toEqual({ share: 10, level: null });
  });

  test("a response sent before a 00:00 UTC and read at or after it is dropped; what is held stays", () => {
    const usage = new DayUsage();
    usage.receive({ share: 30, level: "ok" }, NOW, NOW);
    usage.receive({ share: 100, level: "exhausted" }, MIDNIGHT - 200, MIDNIGHT);
    expect(usage.read(MIDNIGHT - 1)).toEqual({ share: 30, level: "ok" });
    expect(usage.read(MIDNIGHT)).toEqual(NONE);
  });

  test("a value of an older day never replaces a newer one", () => {
    const usage = new DayUsage();
    usage.receive({ share: 20, level: "near_limit" }, MIDNIGHT + 1000, MIDNIGHT + 1000);
    usage.receive({ share: 100, level: "exhausted" }, MIDNIGHT - 200, MIDNIGHT + 2000);
    expect(usage.read(MIDNIGHT + 2000)).toEqual({ share: 20, level: "near_limit" });
  });
});

describe("the gauge", () => {
  test("nothing below 50", async () => {
    const { el } = await turnWith({ visitorShare: 49, budget: "ok" }, {}, { visitorShare: 30 });
    await waitForState(el, "idle");
    expect(gauge(el).shown).toBe(false);
    expect(noticeText(el)).toBeNull();
  });

  test("from 50: the sentence and a bar hidden from assistive technology, never announced", async () => {
    const { el } = await turnWith({ visitorShare: 62, budget: "ok" });
    await waitForState(el, "idle");
    expect(gauge(el)).toEqual({
      shown: true,
      text: "You have used 62% of your daily limit.",
      width: "62%",
    });
    expect(query(el, ".meter").getAttribute("aria-hidden")).toBe("true");
    // Read in place, not announced: the live region holds the answer, not the share.
    expect(query(el, ".usage").closest("[aria-live]")).toBeNull();
    expect(query(el, '[aria-live="polite"]').textContent).not.toContain("62");
  });

  test("in French", async () => {
    const { el } = await turnWith({ visitorShare: 75, budget: "ok" }, { lang: "fr" });
    await waitForState(el, "idle");
    expect(gauge(el).text).toBe("Vous avez utilisé 75 % de votre limite quotidienne.");
  });

  test("a service without the fields shows no gauge and no line", async () => {
    const { el } = await turnWith({});
    await waitForState(el, "idle");
    expect(gauge(el).shown).toBe(false);
    expect(noticeText(el)).toBeNull();
  });
});

describe("at 100", () => {
  test("a turn ending at 100: limited, the local hour of 00:00 UTC and the contact link", async () => {
    const { el } = await turnWith(
      { visitorShare: 100, budget: "ok" },
      { "contact-url": "mailto:jane@example.com" },
    );
    await waitForState(el, "limited");
    expect(noticeText(el)).toBe(
      `You have reached your limit for today. You can ask again from ${localHour(MIDNIGHT)}.`,
    );
    expect(query<HTMLAnchorElement>(el, ".notice a").href).toBe("mailto:jane@example.com");
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(true);
    expect(gauge(el)).toMatchObject({ shown: true, width: "100%" });
  });

  test("the refusal at the ceiling names the limit: the same message, until Retry-After", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    installTurnstile();
    const retryAfter = (MIDNIGHT - NOW) / 1000;
    stubFetch({
      chat: () =>
        jsonResponse(
          429,
          {
            error: { code: "rate_limited", message: "Too many requests." },
            limit: "visitor_daily_budget",
            visitorShare: 100,
            budget: "ok",
          },
          { "Retry-After": String(retryAfter) },
        ),
    });
    const { el } = mount({ lang: "fr" });
    await openReady(el);
    await send(el, "Bonjour");
    await waitForState(el, "limited");
    expect(noticeText(el)).toBe(
      `Vous avez atteint votre limite pour aujourd'hui. Vous pourrez à nouveau poser des questions à partir de ${localHour(MIDNIGHT, "fr")}.`,
    );
  });

  test("a 429 without the limit keeps the message of a quota", async () => {
    installTurnstile();
    stubFetch({
      chat: () =>
        jsonResponse(
          429,
          { error: { code: "rate_limited", message: "Too many requests." }, visitorShare: 40 },
          { "Retry-After": "60" },
        ),
    });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hi");
    await waitForState(el, "limited");
    expect(noticeText(el)).toBe(
      "You have reached the message limit for now. Please come back later or get in touch directly.",
    );
  });
});

describe("the service's budget", () => {
  test("near_limit from health: one discreet line with the local hour, in idle", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    stubFetch({ health: () => jsonResponse(200, { ...HEALTH_OK, budget: "near_limit" }) });
    const { el } = mount();
    await openReady(el);
    expect(noticeText(el)).toBe(
      `The assistant is close to its daily limit and may pause until ${localHour(MIDNIGHT)}.`,
    );
    expect(shadow(el).querySelector(".notice a")).toBeNull();
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(false);
  });

  test("a budget this version does not know is read as ok: in health, the session and a done (docs/03 §1)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    installTurnstile();
    stubFetch({
      health: () => jsonResponse(200, { ...HEALTH_OK, budget: "paused" }),
      sessions: () => jsonResponse(201, { ...SESSION_OK, budget: "paused" }),
      chat: () => answer({ visitorShare: 10, budget: "paused" }),
    });
    const { el } = mount();
    await openReady(el);
    expect(noticeText(el)).toBeNull();
    await send(el, "Hi");
    await waitForState(el, "idle");
    expect(noticeText(el)).toBeNull();
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(false);
  });

  test("near_limit from a done event, in French", async () => {
    const { el } = await turnWith({ visitorShare: 10, budget: "near_limit" }, { lang: "fr" });
    await waitForState(el, "idle");
    const near = `L'assistant approche de sa limite quotidienne et pourrait s'interrompre jusqu'à ${localHour(MIDNIGHT, "fr")}.`;
    expect(noticeText(el)).toBe(near);
    // The answer is read first: the line never takes its place in the live region.
    expect(query(el, '[aria-live="polite"]').textContent).toBe(`Hello. ${near}`);
  });

  test("the exhausted message gains the hour, in French", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    stubFetch({ health: () => jsonResponse(200, { ...HEALTH_OK, budget: "exhausted" }) });
    const { el } = mount({ lang: "fr" });
    await waitForState(el, "budget-exhausted");
    el.open();
    await vi.waitFor(() => expect(noticeText(el)).not.toBeNull());
    expect(noticeText(el)).toBe(
      `L'assistant a atteint sa limite quotidienne et sera de retour à ${localHour(MIDNIGHT, "fr")}.`,
    );
  });

  test("the share and the level are forgotten at 00:00 UTC", async () => {
    const { el } = await turnWith({ visitorShare: 80, budget: "near_limit" });
    await waitForState(el, "idle");
    expect(gauge(el).shown).toBe(true);
    vi.setSystemTime(MIDNIGHT + 1000);
    // Any render after midnight: typing in the input.
    const input = query<HTMLTextAreaElement>(el, "textarea");
    input.value = "x";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(gauge(el).shown).toBe(false);
    expect(noticeText(el)).toBeNull();
  });
});

describe("a limit learnt from the done that carries it", () => {
  function stream(usage: Record<string, unknown>, status = "ok"): Response {
    return sseResponse([
      ": open\n\n",
      ...(status === "ok"
        ? [frame("message", { text: "Hello.", mode: "streamed", validation: "not_required" })]
        : [frame("error", { code: "service_unavailable", message: "The turn failed." })]),
      frame("done", { turnId: TURN, conversationId: CONVERSATION, status, ...usage }),
    ]);
  }

  async function turn(answer: Response, attributes: Record<string, string> = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    installTurnstile();
    stubFetch({
      sessions: () => jsonResponse(201, { ...SESSION_OK, visitorShare: 30 }),
      chat: () => answer,
    });
    const mounted = mount(attributes);
    await openReady(mounted.el);
    await send(mounted.el, "Hi");
    return mounted;
  }

  test("a done in error at 100: limited, the failure told as a line, no retry offered", async () => {
    const { el, events } = await turn(stream({ visitorShare: 100, budget: "ok" }, "error"));
    await waitForState(el, "limited");
    expect(events.some((event) => event.type === "askfolio:error")).toBe(true);
    const reached = `You have reached your limit for today. You can ask again from ${localHour(MIDNIGHT)}.`;
    expect([...query(el, ".notice").querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "Something went wrong. Please try again.",
      reached,
    ]);
    expect(shadow(el).querySelector(".notice button")).toBeNull();
    expect(query(el, '[aria-live="polite"]').textContent).toBe(
      `Something went wrong. Please try again. ${reached}`,
    );
    expect(gauge(el)).toMatchObject({ shown: true, width: "100%" });
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(true);
  });

  test("a done in error below 100 shows the error with the new share", async () => {
    const { el } = await turn(stream({ visitorShare: 70, budget: "ok" }, "error"));
    await waitForState(el, "error");
    expect(gauge(el)).toMatchObject({ shown: true, width: "70%" });
  });

  test("a done reporting the budget exhausted: the answer, idle, the day's notice as a line after it", async () => {
    const { el, states } = await turn(stream({ visitorShare: 40, budget: "exhausted" }));
    await waitForState(el, "idle");
    expect(states()).not.toContain("budget-exhausted");
    expect(shadow(el).textContent).toContain("Hello.");
    const closed = `The assistant has reached its daily limit and will be back at ${localHour(MIDNIGHT)}.`;
    expect(noticeText(el)).toBe(closed);
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(false);
    expect(query(el, '[aria-live="polite"]').textContent).toBe(`Hello. ${closed}`);
  });

  test("a successful answer at 100: the answer is read, then the limit notice", async () => {
    const { el } = await turn(stream({ visitorShare: 100, budget: "ok" }));
    await waitForState(el, "limited");
    expect(query(el, '[aria-live="polite"]').textContent).toBe(
      `Hello. You have reached your limit for today. You can ask again from ${localHour(MIDNIGHT)}.`,
    );
  });

  test("a done at 100 on a closed day: the visitor's own limit, no budget-exhausted state", async () => {
    const { el, states } = await turn(stream({ visitorShare: 100, budget: "exhausted" }));
    await waitForState(el, "limited");
    expect(states()).not.toContain("budget-exhausted");
  });

  async function offerAt100(result: string, status: "ok" | "refused"): Promise<HTMLElement> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    installTurnstile();
    stubFetch({
      jobOffer: () =>
        sseResponse([
          ": open\n\n",
          result,
          frame("done", { turnId: TURN, status, visitorShare: 100, budget: "ok" }),
        ]),
    });
    const { el } = mount();
    await openReady(el, { view: "job-offer" });
    const area = query<HTMLTextAreaElement>(el, "#askfolio-offer-text");
    area.value = `Senior Backend Engineer. ${"We need Node.js and tests. ".repeat(12)}`;
    area.dispatchEvent(new Event("input"));
    const analyse = query<HTMLButtonElement>(el, ".offer-form .send");
    await vi.waitFor(() => expect(analyse.disabled).toBe(false));
    analyse.click();
    await waitForState(el, "limited");
    return el;
  }

  test("a refused job offer's done at 100: the refusal, then limited", async () => {
    const el = await offerAt100(
      frame("message", { text: "No analysis.", mode: "buffered", validation: "refused" }),
      "refused",
    );
    expect(shadow(el).textContent).toContain("No analysis.");
    expect(query(el, '[aria-live="polite"]').textContent).toBe(
      `No analysis. You have reached your limit for today. You can ask again from ${localHour(MIDNIGHT)}.`,
    );
  });

  test("a job offer's report at 100: the report stays, its summary is read, then the limit notice", async () => {
    const el = await offerAt100(frame("result", { report: jobOfferReport() }), "ok");
    const report = query(el, ".report");
    expect(report.textContent).toContain(jobOfferReport().summary);
    expect(report.closest("[hidden]")).toBeNull();
    expect(query(el, '[aria-live="polite"]').textContent).toBe(
      `${jobOfferReport().summary} You have reached your limit for today. You can ask again from ${localHour(MIDNIGHT)}.`,
    );
  });
});
