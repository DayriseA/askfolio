// The FIFO extraction queue (docs/09 §2): at most `ASKFOLIO_PDF_CONCURRENCY` extractions at once,
// a wait bounded by `ASKFOLIO_PDF_TIMEOUT_MS`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfQueue } from "../../src/job-offer/pdf-queue.js";

describe("extraction queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs at most `concurrency` tasks, the others in arrival order", async () => {
    const queue = new PdfQueue({ concurrency: 1, maxWaitMs: 10_000 });
    const order: string[] = [];
    let release: () => void = () => undefined;
    const first = queue.run(
      () =>
        new Promise<string>((resolve) => {
          order.push("first started");
          release = () => resolve("first");
        }),
    );
    const second = queue.run(async () => {
      order.push("second started");
      return "second";
    });
    const third = queue.run(async () => {
      order.push("third started");
      return "third";
    });
    await Promise.resolve();
    expect(queue.running).toBe(1);
    expect(queue.waiting).toBe(2);
    release();
    expect(await first).toEqual({ ok: true, value: "first" });
    expect(await second).toEqual({ ok: true, value: "second" });
    expect(await third).toEqual({ ok: true, value: "third" });
    expect(order).toEqual(["first started", "second started", "third started"]);
    expect(queue.running).toBe(0);
  });

  it("gives up a wait longer than the bound (the route answers 503), and frees nothing it held", async () => {
    vi.useFakeTimers();
    const queue = new PdfQueue({ concurrency: 1, maxWaitMs: 10_000 });
    let release: () => void = () => undefined;
    const running = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    let ran = false;
    const waiting = queue.run(async () => {
      ran = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(queue.waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await waiting).toEqual({ ok: false, reason: "queue_timeout" });
    expect(queue.waiting).toBe(0);
    release();
    await running;
    expect(ran).toBe(false);
    expect(queue.running).toBe(0);
  });

  it("releases its slot when a task throws, and leaves the queue on abort", async () => {
    const queue = new PdfQueue({ concurrency: 1, maxWaitMs: 10_000 });
    await expect(queue.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(queue.running).toBe(0);
    let release: () => void = () => undefined;
    const running = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    const controller = new AbortController();
    const waiting = queue.run(async () => "never", controller.signal);
    controller.abort();
    expect(await waiting).toEqual({ ok: false, reason: "aborted" });
    release();
    await running;
  });
});
