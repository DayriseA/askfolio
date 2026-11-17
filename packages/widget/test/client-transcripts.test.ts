// @vitest-environment node
// Acceptance criterion 3 of task 44: the headless client replays the transcripts of
// docs/03-api-contract.md §8.4, read from the document itself, including a stream cut before
// `done`, and a turn that switches to buffered mode mid-way, whose final message replaces what
// streamed. The client runs under Node with its `fetch`, `getToken` and storage injected.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Answer, Progress } from "../src/client.js";
import { makeClient, memoryStore, STORAGE_KEY, sessionBody } from "./client-helpers.js";
import { errorResponse, sseResponse } from "./helpers.js";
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

/** The transcript's body up to (not including) the first frame of event `name`. */
function cutBefore(transcript: Transcript, name: string): string {
  const text = body(transcript);
  const at = text.indexOf(`event: ${name}\n`);
  if (at === -1) throw new Error(`no ${name} event`);
  return text.slice(0, at);
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Records every `onText` and `onProgress` call of a turn. */
function recorder() {
  const texts: { text: string; final: boolean }[] = [];
  const progress: Progress[] = [];
  return {
    texts,
    progress,
    onText: (text: string, final: boolean) => texts.push({ text, final }),
    onProgress: (step: Progress) => progress.push(step),
  };
}

function message(transcript: Transcript): { text: string; mode: string; validation: string } {
  const event = decode(transcript.body).find((e) => e.event === "message");
  return event?.data as { text: string; mode: string; validation: string };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("docs/03 §8.4 transcripts through the headless client", () => {
  test("public scope, streamed: growing texts, then the final message; the conversation is kept", async () => {
    const transcript = get("Public scope, streamed");
    const { client, service, store } = makeClient({ chat: () => sseResponse([body(transcript)]) });
    const turn = recorder();
    const result = await client.sendMessage({
      scope: transcript.request.body.scope as "project:askfolio",
      message: String(transcript.request.body.message),
      ...turn,
    });
    const events = decode(transcript.body);
    const deltas = events.filter((e) => e.event === "delta").map((e) => String(e.data.text));
    const final = message(transcript);
    expect(turn.texts).toEqual([
      { text: deltas[0], final: false },
      { text: `${deltas[0]}${deltas[1]}`, final: false },
      { text: final.text, final: true },
    ]);
    expect(turn.progress.map((p) => p.tool)).toEqual(["search_files", "read_file", "search_files"]);
    const sources = events.find((e) => e.event === "sources")?.data.files;
    const done = events.find((e) => e.event === "done")?.data as {
      turnId: string;
      conversationId: string;
    };
    expect(result).toEqual({
      ok: true,
      value: {
        text: final.text,
        mode: "streamed",
        validation: "not_required",
        sources: sources as Answer["sources"],
        turnId: done.turnId,
        conversationId: done.conversationId,
      } satisfies Answer,
    });
    expect(client.conversation).toEqual({ id: done.conversationId, scope: "project:askfolio" });
    expect(service.to("/v1/chat")[0]?.body).toEqual(transcript.request.body);
    expect(JSON.parse(store.map.get(STORAGE_KEY) ?? "{}").conversation).toEqual({
      id: done.conversationId,
      scope: "project:askfolio",
    });
  });

  test("private scope, buffered: one final onText; the progress stages in order", async () => {
    const transcript = get("Private scope, buffered");
    const { client } = makeClient({ chat: () => sseResponse([body(transcript)]) });
    const turn = recorder();
    const result = await client.sendMessage({
      scope: "project:billing-engine",
      message: String(transcript.request.body.message),
      ...turn,
    });
    expect(turn.texts).toEqual([{ text: message(transcript).text, final: true }]);
    expect(turn.progress.map((p) => p.stage)).toEqual([
      "exploring",
      "exploring",
      "writing",
      "verifying",
    ]);
    expect(result.ok && result.value.mode).toBe("buffered");
    expect(result.ok && result.value.validation).toBe("passed");
  });

  test("rejected, then rewritten: the request continues the stored conversation", async () => {
    const first = get("Private scope, buffered");
    const transcript = get("Rejected, then rewritten");
    const replies = [body(first), body(transcript)];
    const { client, service } = makeClient({
      chat: (_call, index) => sseResponse([replies[index] ?? ""]),
    });
    await client.sendMessage({
      scope: "project:billing-engine",
      message: String(first.request.body.message),
    });
    const result = await client.sendMessage({
      scope: "project:billing-engine",
      message: String(transcript.request.body.message),
    });
    expect(service.to("/v1/chat")[1]?.body).toEqual(transcript.request.body);
    expect(result.ok && result.value.validation).toBe("rewritten");
    expect(result.ok && result.value.text).toBe(message(transcript).text);
  });

  test("budget exhausted: an http error with Retry-After, from a restored conversation", async () => {
    const transcript = get("Budget exhausted");
    const conversation = { id: transcript.request.body.conversationId, scope: "all" };
    const store = memoryStore({
      [STORAGE_KEY]: JSON.stringify({ v: 1, ...sessionBody(), conversation }),
    });
    const { client, service, getToken } = makeClient(
      {
        chat: () =>
          errorResponse(transcript.status, "budget_exhausted", {
            "Retry-After": transcript.headers["Retry-After"] ?? "",
          }),
      },
      { store },
    );
    const result = await client.sendMessage({
      scope: "all",
      message: String(transcript.request.body.message),
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: "http", code: "budget_exhausted", status: 503, retryAfter: 28440 },
    });
    expect(service.to("/v1/chat")[0]?.body).toEqual(transcript.request.body);
    // The restored session was used: no health, no Turnstile, no session request.
    expect(service.to("/v1/sessions")).toHaveLength(0);
    expect(service.to("/v1/health")).toHaveLength(0);
    expect(getToken).not.toHaveBeenCalled();
  });

  test("job-offer analysis: a report; one multipart part `file` named offer.pdf", async () => {
    const transcript = get("Job-offer analysis");
    const { client, service } = makeClient({ jobOffer: () => sseResponse([body(transcript)]) });
    const steps: Progress[] = [];
    const pdf = new File(["%PDF-1.7 test offer"], "Jane Doe - private.pdf", {
      type: "application/pdf",
    });
    const result = await client.sendOffer({ pdf, onProgress: (step) => steps.push(step) });
    const events = decode(transcript.body);
    expect(result).toEqual({
      ok: true,
      value: {
        kind: "report",
        report: events.find((e) => e.event === "result")?.data.report,
        sources: events.find((e) => e.event === "sources")?.data.files,
        turnId: events.find((e) => e.event === "done")?.data.turnId,
      },
    });
    expect(steps.map((step) => step.stage)).toEqual([
      "exploring",
      "exploring",
      "exploring",
      "writing",
      "verifying",
    ]);
    expect(steps[0]).toEqual({ stage: "exploring" });
    const form = service.to("/v1/job-offer")[0]?.rawBody as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect([...form.keys()]).toEqual(["file"]);
    const part = form.get("file") as File;
    expect(part.name).toBe("offer.pdf");
    expect(part.type).toBe("application/pdf");
  });
});

describe("streams that end early", () => {
  test("cut before `done`: dropped/closed, after the final onText was delivered", async () => {
    const transcript = get("Public scope, streamed");
    const { client } = makeClient({
      chat: () => sseResponse([cutBefore(transcript, "done")]),
    });
    const turn = recorder();
    const result = await client.sendMessage({ scope: "all", message: "Hello", ...turn });
    expect(result).toEqual({ ok: false, error: { kind: "dropped", reason: "closed" } });
    expect(turn.texts.at(-1)).toEqual({ text: message(transcript).text, final: true });
    expect(client.conversation).toBeNull();
  });

  test("cut after the first delta: dropped/closed, and no final onText", async () => {
    const transcript = get("Public scope, streamed");
    const text = body(transcript);
    const firstDelta = text.indexOf("event: delta\n");
    const afterFirst = text.indexOf("\n\n", firstDelta) + 2;
    const { client } = makeClient({ chat: () => sseResponse([text.slice(0, afterFirst)]) });
    const turn = recorder();
    const result = await client.sendMessage({ scope: "all", message: "Hello", ...turn });
    expect(result).toEqual({ ok: false, error: { kind: "dropped", reason: "closed" } });
    expect(turn.texts).toHaveLength(1);
    expect(turn.texts.every((call) => !call.final)).toBe(true);
  });

  test("a switch to buffered mode mid-turn: the final message replaces the streamed prefix", async () => {
    const transcript = get("Public scope, streamed");
    const prefix = String(decode(transcript.body).find((e) => e.event === "delta")?.data.text);
    const final = "The project is private, so here is a checked summary instead.";
    expect(final.startsWith(prefix)).toBe(false);
    const stream = [
      ": open\n\n",
      frame("delta", { text: prefix }),
      frame("progress", {
        stage: "exploring",
        tool: "read_file",
        path: "projects/billing/CARD.md",
      }),
      frame("progress", { stage: "writing" }),
      frame("progress", { stage: "verifying" }),
      frame("message", { text: final, mode: "buffered", validation: "passed" }),
      frame("sources", { files: [{ path: "index.md", kind: "index" }] }),
      frame("done", {
        turnId: "t_c3dpdGNoZWRUdXJuSWQwMDE",
        conversationId: "c_c3dpdGNoZWRDb252SWQwMDE",
        status: "ok",
      }),
    ];
    const { client } = makeClient({ chat: () => sseResponse(stream) });
    const turn = recorder();
    const result = await client.sendMessage({ scope: "all", message: "Tell me", ...turn });
    expect(turn.texts).toEqual([
      { text: prefix, final: false },
      { text: final, final: true },
    ]);
    expect(result.ok && result.value.text).toBe(final);
    expect(result.ok && result.value.mode).toBe("buffered");
  });

  test("45 s of silence on an open stream: dropped/stalled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client } = makeClient({ chat: () => sseResponse([": open\n\n"], true) });
    const pending = client.sendMessage({ scope: "all", message: "Hello" });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(client.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await pending).toEqual({ ok: false, error: { kind: "dropped", reason: "stalled" } });
    expect(client.busy).toBe(false);
  });

  test("an unknown event name is ignored", async () => {
    const transcript = get("Private scope, buffered");
    const text = body(transcript);
    const at = text.indexOf("event: message\n");
    const withUnknown = `${text.slice(0, at)}${frame("telemetry", { x: 1 })}${text.slice(at)}`;
    const { client } = makeClient({ chat: () => sseResponse([withUnknown]) });
    const result = await client.sendMessage({ scope: "project:billing-engine", message: "Hi" });
    expect(result.ok && result.value.text).toBe(message(transcript).text);
  });

  test("an `error` event followed by `done`: a stream error, nothing saved", async () => {
    const stream = [
      ": open\n\n",
      frame("delta", { text: "Partial" }),
      frame("error", { code: "service_unavailable", message: "Turn timed out." }),
      frame("done", { turnId: "t_ZXJyb3JUdXJuSWQwMDAwMDA", status: "error" }),
    ];
    const { client } = makeClient({ chat: () => sseResponse(stream) });
    const result = await client.sendMessage({ scope: "all", message: "Hello" });
    expect(result).toEqual({ ok: false, error: { kind: "stream", code: "service_unavailable" } });
    expect(client.conversation).toBeNull();
  });

  test("a job-offer report without `disclaimer`: dropped/invalid_event, never delivered", async () => {
    const transcript = get("Job-offer analysis");
    const events = decode(transcript.body);
    const report = { ...(events.find((e) => e.event === "result")?.data.report as object) };
    Reflect.deleteProperty(report, "disclaimer");
    const stream = [
      ": open\n\n",
      frame("progress", { stage: "writing" }),
      frame("result", { report }),
      frame("done", { turnId: "t_am9iT2ZmZXJUdXJuSWQwNA", status: "ok" }),
    ];
    const { client } = makeClient({ jobOffer: () => sseResponse(stream) });
    const result = await client.sendOffer({ text: "x".repeat(300) });
    expect(result).toEqual({ ok: false, error: { kind: "dropped", reason: "invalid_event" } });
  });
});
