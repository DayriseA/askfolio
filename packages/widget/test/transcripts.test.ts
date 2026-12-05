// Acceptance criteria 1 and 6: replaying the transcripts of docs/03-api-contract.md §8.4 through
// the mocked `fetch` gives the final DOM text, `askfolio:message` events with `validation`, and
// the documented state sequences; no event `detail` ever carries message or answer text.
import { describe, expect, test, vi } from "vitest";
import "../src/index.js";
import {
  errorResponse,
  installTurnstile,
  mount,
  noticeText,
  openReady,
  query,
  type RecordedEvent,
  send,
  sseResponse,
  states,
  stubFetch,
  waitForState,
} from "./helpers.js";
import { events as decode, type Transcript, transcripts } from "./transcripts.js";

const ALL = transcripts();

function get(title: string): Transcript {
  const transcript = ALL.get(title);
  if (transcript === undefined) throw new Error(`transcript "${title}" not found in docs/03 §8.4`);
  return transcript;
}

/** The SSE body of a transcript; the document ends the last event without its blank line. */
function body(transcript: Transcript): string {
  return `${transcript.body}\n`;
}

function assistantTexts(el: Element): string[] {
  return [...(el.shadowRoot?.querySelectorAll(".assistant > .content") ?? [])].map(
    (node) => node.textContent ?? "",
  );
}

/** Markdown inline code without its backticks, as the rendered text shows it. */
function rendered(markdown: string): string {
  return markdown.replaceAll("`", "");
}

function assertNoText(recorded: readonly RecordedEvent[], texts: readonly string[]): void {
  expect(recorded.length).toBeGreaterThan(0);
  for (const event of recorded) {
    const json = JSON.stringify(event.detail);
    for (const text of texts) {
      expect(json).not.toContain(text);
      // Fragments too: the first and last 12 characters of every text.
      expect(json).not.toContain(text.slice(0, 12));
      expect(json).not.toContain(text.slice(-12));
    }
  }
}

describe("docs/03 §8.4 transcripts", () => {
  test("the document has the transcripts the widget replays", () => {
    expect([...ALL.keys()]).toEqual(
      expect.arrayContaining([
        "Public scope, streamed",
        "Private scope, buffered",
        "Rejected, then rewritten",
        "Budget exhausted",
      ]),
    );
  });

  test("public scope, streamed: waiting → streaming → idle", async () => {
    const transcript = get("Public scope, streamed");
    installTurnstile();
    const fetch = stubFetch({ chat: () => sseResponse([body(transcript)]) });
    const { el, events } = mount();
    await openReady(el, { scope: transcript.request.body.scope });
    const before = events.length;
    await send(el, String(transcript.request.body.message));
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.type === "askfolio:message" &&
            (event.detail as { role: string }).role === "assistant",
        ),
      ).toBe(true),
    );
    const decoded = decode(body(transcript));
    const message = decoded.find((event) => event.event === "message")?.data as {
      text: string;
      validation: string;
    };
    const done = decoded.find((event) => event.event === "done")?.data as {
      turnId: string;
      conversationId: string;
    };
    expect(fetch.to("/v1/chat").map((call) => call.body)).toEqual([transcript.request.body]);
    expect(assistantTexts(el)).toEqual([rendered(message.text)]);
    expect(states(events.slice(before))).toEqual(["waiting", "streaming", "idle"]);
    const messages = events.filter((event) => event.type === "askfolio:message");
    expect(messages.map((event) => event.detail)).toEqual([
      {
        role: "visitor",
        kind: "chat",
        scope: "project:askfolio",
        length: String(transcript.request.body.message).length,
      },
      {
        role: "assistant",
        kind: "chat",
        scope: "project:askfolio",
        length: message.text.length,
        conversationId: done.conversationId,
        turnId: done.turnId,
        validation: "not_required",
      },
    ]);
    // Sources: path text with the project label, never links.
    const sources = query(el, ".sources");
    expect([...sources.querySelectorAll(".path")].map((node) => node.textContent)).toEqual([
      "projects/askfolio/CARD.md",
      "projects/askfolio/files/packages/widget/src/stream.ts",
    ]);
    expect(sources.querySelector("a")).toBeNull();
    expect(sources.querySelector(".project")?.textContent).toBe("askfolio");
    const deltas = decoded
      .filter((event) => event.event === "delta")
      .map((event) => String(event.data.text));
    assertNoText(events, [String(transcript.request.body.message), message.text, ...deltas]);
  });

  test("private scope, buffered, then rejected and rewritten in the same conversation", async () => {
    const buffered = get("Private scope, buffered");
    const rewritten = get("Rejected, then rewritten");
    installTurnstile();
    const responses = [buffered, rewritten];
    const fetch = stubFetch({
      chat: (_call, index) => sseResponse([body(responses[index] as Transcript)]),
    });
    const { el, events } = mount();
    await openReady(el, { scope: buffered.request.body.scope });
    const texts: string[] = [];
    for (const [turn, transcript] of responses.entries()) {
      const before = events.length;
      await send(el, String(transcript.request.body.message));
      await vi.waitFor(() =>
        expect(
          events.filter(
            (event) =>
              event.type === "askfolio:message" &&
              (event.detail as { role: string }).role === "assistant",
          ),
        ).toHaveLength(turn + 1),
      );
      await waitForState(el, "idle");
      expect(states(events.slice(before))).toEqual(["waiting", "verifying", "idle"]);
      const message = decode(body(transcript)).find((event) => event.event === "message")?.data as {
        text: string;
        validation: string;
      };
      texts.push(String(transcript.request.body.message), message.text);
      expect(assistantTexts(el)[turn]).toBe(message.text);
      const detail = events.filter((event) => event.type === "askfolio:message").at(-1)?.detail as {
        validation: string;
      };
      expect(detail.validation).toBe(message.validation);
    }
    // The second request carries the conversation the first `done` returned, as in the document.
    expect(fetch.to("/v1/chat").map((call) => call.body)).toEqual([
      buffered.request.body,
      rewritten.request.body,
    ]);
    // Judged answers: no Copy button, whatever the content.
    expect(el.shadowRoot?.querySelector("button.copy")).toBeNull();
    assertNoText(events, texts);
  });

  test("budget exhausted before the stream: budget-exhausted with the contact link", async () => {
    const transcript = get("Budget exhausted");
    installTurnstile();
    stubFetch({
      chat: () =>
        errorResponse(transcript.status, "budget_exhausted", {
          "Retry-After": transcript.headers["Retry-After"] ?? "",
        }),
    });
    const { el, events } = mount({ "contact-url": "mailto:jane@example.com" });
    await openReady(el, { scope: "all" });
    await send(el, String(transcript.request.body.message));
    await waitForState(el, "budget-exhausted");
    expect(transcript.status).toBe(503);
    expect(noticeText(el)).toMatch(
      /^The assistant has reached its daily limit and will be back at \S.*\.$/,
    );
    expect(query<HTMLAnchorElement>(el, ".notice a").href).toBe("mailto:jane@example.com");
    expect(query<HTMLTextAreaElement>(el, "textarea").disabled).toBe(true);
    expect(events.filter((event) => event.type === "askfolio:error").map((e) => e.detail)).toEqual([
      { code: "budget_exhausted", httpStatus: 503 },
    ]);
    assertNoText(events, [String(transcript.request.body.message)]);
  });
});
