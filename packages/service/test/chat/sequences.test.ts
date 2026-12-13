// The event sequences of docs/03-api-contract.md §8.3 and the streaming switch of docs/05 §6
// (AGENTS.md rules 5, 6, 7; docs/06 §13 "Streaming
// switch"): streamed, buffered, switched mid-turn, rewritten, refused, judge failure and failure
// after open, each read with the shared `SseParser` and checked against the shared schemas.

import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { REFUSAL_TEXTS } from "../../src/validation/index.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  chatHarness,
  deltasOf,
  eventOf,
  namesOf,
  PRIVATE_FILE,
  PUBLIC_FILE,
  postChat,
  readFile,
  shapeOf,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

describe("streamed turn (judge does not apply)", () => {
  it("streams deltas with exploring progress between them, then message, sources, done", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [
        { text: "The greeting ", toolCalls: [readFile(PUBLIC_FILE)] },
        { text: "is built by `greet`." },
      ],
    });
    const response = await postChat(harness, {
      scope: "project:demo-public",
      message: "How is the greeting built?",
    });
    expect(response.status).toBe(200);
    const { events } = response;
    expect(shapeOf(events)).toEqual([
      "delta",
      "delta",
      "progress:exploring",
      "delta",
      "delta",
      "delta",
      "delta",
      "message",
      "sources",
      "done",
    ]);
    expect(eventOf(events, "progress").data).toEqual({
      stage: "exploring",
      tool: "read_file",
      path: PUBLIC_FILE,
    });
    const message = eventOf(events, "message").data;
    expect(message).toEqual({
      text: "The greeting is built by `greet`.",
      mode: "streamed",
      validation: "not_required",
    });
    // The message equals the concatenated deltas, progress between them included.
    expect(deltasOf(events)).toBe(message.text);
    expect(eventOf(events, "sources").data).toEqual({
      files: [
        {
          path: "projects/demo-public/CARD.md",
          kind: "card",
          projectId: "demo-public",
          tier: "public",
        },
        { path: PUBLIC_FILE, kind: "file", projectId: "demo-public", tier: "public" },
      ],
    });
    const done = eventOf(events, "done").data;
    expect(done.status).toBe("ok");
    expect(done.turnId).toMatch(/^t_[A-Za-z0-9_-]{22}$/);
    expect(done.conversationId).toMatch(/^c_[A-Za-z0-9_-]{22}$/);
    expect(harness.judge?.texts).toEqual([]);
  });

  it("frames the stream exactly: headers, `: open` first, no id or retry, done last", async () => {
    const harness = await chatHarness(snapshot(), { steps: [{ text: "Jane builds tools." }] });
    const response = await postChat(harness, { scope: "profile", message: "Who is Jane?" });
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.raw.startsWith(": open\n\nevent: ")).toBe(true);
    expect(response.raw).not.toMatch(/^(id|retry):/m);
    expect(response.raw.endsWith("\n\n")).toBe(true);
    for (const block of response.raw.split("\n\n").filter((part) => part !== "")) {
      if (block.startsWith(":")) continue;
      expect(block).toMatch(/^event: [a-z]+\ndata: [^\n]+$/);
    }
    expect(namesOf(response.events).at(-1)).toBe("done");
    expect(eventOf(response.events, "sources").data.files).toEqual([
      { path: "profile/PROFILE.md", kind: "profile" },
    ]);
  });
});

describe("buffered turn (private project scope)", () => {
  it("sends no delta: exploring, writing, verifying, then the judged message", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [
        { text: "Let me look. ", toolCalls: [readFile(PRIVATE_FILE)] },
        { text: "Invoice totals are the sum of the lines, kept in cents." },
      ],
      judge: [0.05],
    });
    const { events } = await postChat(harness, {
      scope: "project:demo-private",
      message: "How are invoice totals computed?",
    });
    expect(shapeOf(events)).toEqual([
      "progress:exploring",
      "progress:writing",
      "progress:verifying",
      "message",
      "sources",
      "done",
    ]);
    expect(eventOf(events, "message").data).toEqual({
      text: "Let me look. Invoice totals are the sum of the lines, kept in cents.",
      mode: "buffered",
      validation: "passed",
    });
    expect(eventOf(events, "sources").data.files).toEqual([
      {
        path: "projects/demo-private/CARD.md",
        kind: "card",
        projectId: "demo-private",
        tier: "private",
      },
      { path: PRIVATE_FILE, kind: "file", projectId: "demo-private", tier: "private" },
    ]);
    expect(eventOf(events, "done").data.status).toBe("ok");
    expect(harness.judge?.texts.length).toBeGreaterThan(0);
  });

  it("verifies once more per rewrite and delivers the rewritten answer", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "The function reduces the lines." }],
      judge: (text: string) => (text.includes("reduces") ? 0.9 : 0.05),
      rewrites: ["The total adds each line's quantity times its price, in cents."],
    });
    const { events } = await postChat(harness, {
      scope: "project:demo-private",
      message: "Show me the total function.",
    });
    expect(shapeOf(events)).toEqual([
      "progress:exploring",
      "progress:writing",
      "progress:verifying",
      "progress:verifying",
      "message",
      "sources",
      "done",
    ]);
    expect(eventOf(events, "message").data).toEqual({
      text: "The total adds each line's quantity times its price, in cents.",
      mode: "buffered",
      validation: "rewritten",
    });
    expect(eventOf(events, "done").data.status).toBe("ok");
  });

  it("refuses after the rewrites are exhausted: refusal text, empty sources, done refused", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "```ts\ncode\n```" }],
      judge: [0.95],
      rewrites: ["Still code.", "More code."],
    });
    const { events } = await postChat(harness, {
      scope: "project:demo-private",
      message: "Paste the code.",
    });
    expect(shapeOf(events)).toEqual([
      "progress:exploring",
      "progress:writing",
      "progress:verifying",
      "progress:verifying",
      "progress:verifying",
      "message",
      "sources",
      "done",
    ]);
    expect(eventOf(events, "message").data).toEqual({
      text: REFUSAL_TEXTS.en,
      mode: "buffered",
      validation: "refused",
    });
    expect(eventOf(events, "sources").data.files).toEqual([]);
    const done = eventOf(events, "done").data;
    expect(done.status).toBe("refused");
    // The refusal is the delivered answer: the turn is saved.
    expect(done.conversationId).toBeDefined();
  });

  // D8: a judge failure ends the turn with an error, not the refusal; fail closed: the
  // candidate never reaches the stream.
  it("fails closed when the judge fails: an error, never the candidate (rule 7, D8)", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: "A prose description." }],
      judge: [{ failure: "timeout" }],
    });
    const { events, raw } = await postChat(harness, {
      scope: "project:demo-private",
      message: "Describe the invoice code.",
    });
    expect(shapeOf(events)).toEqual([
      "progress:exploring",
      "progress:writing",
      "progress:verifying",
      "error",
      "done",
    ]);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(raw).not.toContain("A prose description.");
    expect(raw).not.toContain(REFUSAL_TEXTS.en);
    expect(eventOf(events, "done").data).toEqual({
      turnId: expect.any(String),
      status: "error",
      visitorShare: expect.any(Number),
      budget: "ok",
    });
  });
});

describe("streaming switch (docs/06 §13)", () => {
  it("emits no delta after the tool call that touches a private file, and judges the answer", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [
        { text: "Public part first. ", toolCalls: [readFile(PUBLIC_FILE)] },
        { text: "Then ", toolCalls: [readFile(PRIVATE_FILE)] },
        { text: "the private invoicing logic, in prose." },
      ],
      judge: [0.05],
    });
    const { events } = await postChat(harness, {
      scope: "all",
      message: "Compare the two projects.",
    });
    const privateRead = events.findIndex(
      (event) => event.event === "progress" && event.data.path === PRIVATE_FILE,
    );
    expect(privateRead).toBeGreaterThan(0);
    expect(events.slice(0, privateRead).some((event) => event.event === "delta")).toBe(true);
    const after = events.slice(privateRead + 1);
    expect(after.some((event) => event.event === "delta")).toBe(false);
    expect(shapeOf(after)).toEqual([
      "progress:writing",
      "progress:verifying",
      "message",
      "sources",
      "done",
    ]);
    const message = eventOf(events, "message").data;
    expect(message.mode).toBe("buffered");
    expect(message.validation).toBe("passed");
    // The judged text is the whole answer; it replaces the streamed prefix.
    expect(message.text).toBe("Public part first. Then the private invoicing logic, in prose.");
    expect(harness.judge?.texts[0]).toBe(message.text);
    expect(eventOf(events, "sources").data.files.map((file) => file.path)).toEqual([
      "index.md",
      PUBLIC_FILE,
      PRIVATE_FILE,
    ]);
  });

  it("never lets private text out before the verdict when the turn switched", async () => {
    const secret = "SECRET-PRIVATE-DETAIL";
    const harness = await chatHarness(snapshot(), {
      steps: [{ toolCalls: [readFile(PRIVATE_FILE)] }, { text: `It uses ${secret}.` }],
      judge: [0.95],
      rewrites: [`Again ${secret}.`],
    });
    const { raw, events } = await postChat(harness, { scope: "all", message: "Tell me." });
    expect(raw).not.toContain(secret);
    expect(eventOf(events, "message").data.validation).toBe("refused");
  });
});

describe("failure after the stream opened", () => {
  it("ends with error service_unavailable then done error, without a message", async () => {
    const harness = await chatHarness(snapshot(), {
      steps: [{ text: "Starting the answer ", error: new Error("upstream reset") }],
    });
    const { events } = await postChat(harness, {
      scope: "project:demo-public",
      message: "What does it do?",
    });
    const names = namesOf(events);
    expect(names).not.toContain("message");
    expect(names.slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(events, "error").data.code).toBe("service_unavailable");
    expect(eventOf(events, "done").data).toEqual({
      turnId: expect.stringMatching(/^t_/),
      status: "error",
      visitorShare: expect.any(Number),
      budget: "ok",
    });
    // A mid-stream failure after deltas is not retried (docs/05 §2.4).
    expect(harness.streamCalls).toHaveLength(1);
  });

  it("answers internal_error when the turn itself throws", async () => {
    const broken = await chatHarness(snapshot(), {
      steps: [{ text: "fine" }],
      judge: {
        model: "gpt-6-luna",
        rubricVersion: "rubric-v4",
        judge: () => {
          throw new Error("judge bug");
        },
      },
    });
    const { events } = await postChat(broken, {
      scope: "project:demo-private",
      message: "Describe it.",
    });
    expect(namesOf(events).slice(-2)).toEqual(["error", "done"]);
    expect(eventOf(events, "error").data.code).toBe("internal_error");
    expect(eventOf(events, "done").data.status).toBe("error");
  });
});
