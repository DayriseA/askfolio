// The SSE keepalive (docs/03-api-contract.md §8.1, docs/06 §4.7): the comment `: keepalive` and a
// blank line every `SSE_KEEPALIVE_INTERVAL_MS` (15 s) while the stream is open, so proxies do not
// cut a silent phase (the judge, a slow tool) and clients, which treat 45 s without bytes as a
// dropped stream (§11), keep it. The timer is unref'd: it never keeps the process alive.
import { SSE_KEEPALIVE_COMMENT } from "@askfolio/shared";

export type KeepaliveTarget = {
  comment(framed: string): Promise<boolean>;
  readonly open: boolean;
};

/** Starts the keepalive of `target`; returns the function that stops it. */
export function startKeepalive(target: KeepaliveTarget, intervalMs: number): () => void {
  const timer = setInterval(() => {
    if (!target.open) {
      clearInterval(timer);
      return;
    }
    void target.comment(SSE_KEEPALIVE_COMMENT);
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
