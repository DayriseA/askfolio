// The PDF extraction queue (docs/09-job-offer-analysis.md §2): at most `ASKFOLIO_PDF_CONCURRENCY`
// extraction children run at once; extra requests wait in a FIFO queue, and one that waits longer
// than `ASKFOLIO_PDF_TIMEOUT_MS` leaves it and gets `503 service_unavailable`. A slot is released
// exactly once, when its task settles, whatever the outcome.

export type QueueOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: "queue_timeout" | "aborted" };

type Waiter = { readonly start: () => void };

export class PdfQueue {
  readonly #concurrency: number;
  readonly #maxWaitMs: number;
  readonly #waiting: Waiter[] = [];
  #running = 0;

  constructor(options: { readonly concurrency: number; readonly maxWaitMs: number }) {
    this.#concurrency = Math.max(1, options.concurrency);
    this.#maxWaitMs = options.maxWaitMs;
  }

  /** Tasks running now. */
  get running(): number {
    return this.#running;
  }

  /** Tasks waiting for a slot. */
  get waiting(): number {
    return this.#waiting.length;
  }

  /** Runs `task` once a slot is free, in arrival order; gives up after the wait bound. */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<QueueOutcome<T>> {
    if (signal?.aborted === true) return { ok: false, reason: "aborted" };
    if (this.#running >= this.#concurrency || this.#waiting.length > 0) {
      const admitted = await this.#wait(signal);
      if (admitted !== null) return admitted;
    } else {
      this.#running += 1;
    }
    try {
      return { ok: true, value: await task() };
    } finally {
      this.#running -= 1;
      this.#next();
    }
  }

  /** Waits for a slot; `null` once one was handed over (and counted), a refusal otherwise. */
  #wait(signal?: AbortSignal): Promise<QueueOutcome<never> | null> {
    return new Promise((resolve) => {
      const leave = (reason: "queue_timeout" | "aborted"): void => {
        const index = this.#waiting.indexOf(waiter);
        if (index === -1) return;
        this.#waiting.splice(index, 1);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve({ ok: false, reason });
      };
      const onAbort = (): void => leave("aborted");
      const waiter: Waiter = {
        start: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(null);
        },
      };
      const timer = setTimeout(() => leave("queue_timeout"), this.#maxWaitMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiting.push(waiter);
    });
  }

  #next(): void {
    while (this.#running < this.#concurrency) {
      const waiter = this.#waiting.shift();
      if (waiter === undefined) return;
      this.#running += 1;
      waiter.start();
    }
  }
}
