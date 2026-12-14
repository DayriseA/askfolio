// The sources rule (docs/05 §7, docs/03 §8.2), the SSE writer and its
// keepalive (docs/03 §8.1), and a disconnect seen through a real Node server (docs/06 §4.7).
import { request as httpRequest } from "node:http";
import { SOURCES_MAX_FILES } from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import type { MemoryStateStore } from "@askfolio/state";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { buildSources } from "../../src/chat/sources.js";
import { openSseStream, type SseSink, SseWriter } from "../../src/sse/writer.js";
import type { ReadRecord } from "../../src/tools/index.js";
import { scriptedModel } from "../agent/helpers.js";
import {
  ALLOWED_ORIGIN,
  devEnv,
  fixtureSnapshot,
  startedService,
  TEST_IP,
  TEST_SESSION_SECRET,
} from "../helpers.js";
import { useFixtureSnapshot, viewOf } from "../tools/helpers.js";
import { PRIVATE_FILE, PUBLIC_FILE, sessionOf } from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

const read = (path: string, project?: string, tier?: ReadRecord["tier"]): ReadRecord => ({
  path,
  startLine: 1,
  endLine: 3,
  ...(project === undefined ? {} : { project }),
  ...(tier === undefined ? {} : { tier }),
});

describe("sources", () => {
  it("lists the scope block file first, then files in first-read order, deduplicated", () => {
    const files = buildSources({
      view: viewOf(snapshot(), "all"),
      reads: [
        read(PUBLIC_FILE, "demo-public", "public"),
        read("profile/PROFILE.md"),
        read("index.md"),
        read("projects/demo-private/CARD.md", "demo-private", "private"),
        read(PRIVATE_FILE, "demo-private", "private"),
        read(PUBLIC_FILE, "demo-public", "public"),
      ],
      delivered: "answer",
    }).files;
    expect(files).toEqual([
      { path: "index.md", kind: "index" },
      { path: PUBLIC_FILE, kind: "file", projectId: "demo-public", tier: "public" },
      { path: "profile/PROFILE.md", kind: "profile" },
      {
        path: "projects/demo-private/CARD.md",
        kind: "card",
        projectId: "demo-private",
        tier: "private",
      },
      { path: PRIVATE_FILE, kind: "file", projectId: "demo-private", tier: "private" },
    ]);
    // Names only: no line range leaves the service.
    expect(JSON.stringify(files)).not.toMatch(/startLine|endLine/);
  });

  it("lists no scope block file for an off-topic answer, nothing for the private-code refusal", () => {
    const view = viewOf(snapshot(), "project:demo-private");
    const reads = [read(PRIVATE_FILE, "demo-private", "private")];
    expect(buildSources({ view, reads, delivered: "off_topic" }).files).toEqual([
      { path: PRIVATE_FILE, kind: "file", projectId: "demo-private", tier: "private" },
    ]);
    expect(buildSources({ view, reads, delivered: "private_code_refusal" }).files).toEqual([]);
    expect(buildSources({ view, reads: [], delivered: "answer" }).files).toEqual([
      {
        path: "projects/demo-private/CARD.md",
        kind: "card",
        projectId: "demo-private",
        tier: "private",
      },
    ]);
  });

  it("keeps at most 50 entries", () => {
    const reads = Array.from({ length: 80 }, (_, n) =>
      read(`projects/demo-public/files/f${n}.ts`, "demo-public", "public"),
    );
    const { files } = buildSources({
      view: viewOf(snapshot(), "project:demo-public"),
      reads,
      delivered: "answer",
    });
    expect(files).toHaveLength(SOURCES_MAX_FILES);
    expect(files[0]?.kind).toBe("card");
  });
});

class FakeSink implements SseSink {
  readonly writes: string[] = [];
  aborted = false;
  closed = false;
  readonly #listeners: (() => void)[] = [];
  async write(input: string): Promise<unknown> {
    if (!this.aborted) this.writes.push(input);
    return this;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  onAbort(listener: () => void): void {
    this.#listeners.push(listener);
  }
  abort(): void {
    this.aborted = true;
    for (const listener of this.#listeners) listener();
  }
}

describe("SSE writer", () => {
  it("frames events with encodeSseEvent and writes nothing after done", async () => {
    const sink = new FakeSink();
    const writer = new SseWriter(sink);
    expect(await writer.send("progress", { stage: "writing" })).toBe(true);
    expect(await writer.send("done", { turnId: "t_AAAAAAAAAAAAAAAAAAAAAA", status: "ok" })).toBe(
      true,
    );
    expect(await writer.send("delta", { text: "late" })).toBe(false);
    expect(await writer.comment(": keepalive\n\n")).toBe(false);
    expect(sink.writes).toEqual([
      'event: progress\ndata: {"stage":"writing"}\n\n',
      'event: done\ndata: {"turnId":"t_AAAAAAAAAAAAAAAAAAAAAA","status":"ok"}\n\n',
    ]);
    // A payload that breaks the shared schema is never written.
    const fresh = new SseWriter(new FakeSink());
    expect(() => fresh.send("progress", { stage: "nope" } as never)).toThrow();
  });

  it("reports a disconnect: the signal aborts and writes resolve false", async () => {
    const sink = new FakeSink();
    const writer = new SseWriter(sink);
    sink.abort();
    expect(writer.signal.aborted).toBe(true);
    expect(writer.open).toBe(false);
    expect(await writer.send("delta", { text: "x" })).toBe(false);
    expect(sink.writes).toEqual([]);
  });

  it("opens with `: open`, sends keepalives while open, and sets the headers", async () => {
    const app = new Hono();
    app.post("/s", (c) =>
      openSseStream(
        c,
        async (writer) => {
          await new Promise((resolve) => setTimeout(resolve, 120));
          await writer.send("done", { turnId: "t_AAAAAAAAAAAAAAAAAAAAAA", status: "ok" });
        },
        { keepaliveMs: 30, bound: { ms: 10_000, onExpire: () => undefined } },
      ),
    );
    const response = await app.request("/s", { method: "POST" });
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const body = await response.text();
    expect(body.startsWith(": open\n\n: keepalive\n\n")).toBe(true);
    expect(body.split(": keepalive\n\n").length - 1).toBeGreaterThanOrEqual(2);
    expect(body.endsWith('"status":"ok"}\n\n')).toBe(true);
  });
});

describe("disconnect through a real server", () => {
  it("aborts the turn when the socket closes, finishes it and frees the slot", async () => {
    const { dir } = await fixtureSnapshot();
    const scripted = scriptedModel([{ text: "word ".repeat(400), delayMs: 5 }]);
    const { service } = await startedService(
      devEnv({ ASKFOLIO_SNAPSHOT_DIR: dir, ASKFOLIO_SESSION_SECRET: TEST_SESSION_SECRET }),
      { agentModel: scripted.model },
    );
    const session = sessionOf(Date.now());
    const firstBytes = await new Promise<string>((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: service.port,
          method: "POST",
          path: "/v1/chat",
          headers: {
            Origin: ALLOWED_ORIGIN,
            "Content-Type": "application/json",
            "Fly-Client-IP": TEST_IP,
            ...session.headers,
          },
          agent: false,
        },
        (res) => {
          let text = "";
          res.on("data", (chunk: Buffer) => {
            text += chunk.toString("utf8");
            if (text.includes("event: delta")) {
              req.destroy();
              resolve(`${res.headers["content-type"]}\n${text}`);
            }
          });
          res.on("error", () => undefined);
        },
      );
      req.on("error", (error) => {
        if (!(error as NodeJS.ErrnoException).code?.startsWith("ECONNRESET")) reject(error);
      });
      req.end(JSON.stringify({ scope: "project:demo-public", message: "Tell me everything." }));
    });
    expect(firstBytes.startsWith("text/event-stream; charset=utf-8\n: open\n\n")).toBe(true);
    const store = service.serviceState.holder.store as MemoryStateStore;
    await vi.waitFor(() => expect(store.inspect().question_log).toHaveLength(1));
    expect(store.inspect().question_log[0]?.finish).toBe("client_abort");
    expect(store.inspect().conversations).toEqual([]);
    expect(scripted.calls[0]?.abortSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(service.serviceState.slots.inFlight()).toBe(0));
  });
});
