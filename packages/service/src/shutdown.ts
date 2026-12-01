// Graceful shutdown (docs/03-api-contract.md §11, docs/06-security-and-abuse.md §7). On SIGTERM
// the service stops accepting POSTs (`503 service_unavailable`, `Connection: close`), stops
// listening, closes idle connections and lets open requests and streams finish; the platform's
// kill timeout (300 s in `deploy/fly.toml.example`, the turn timeout) bounds the wait. Nothing local needs closing: the service writes
// nothing to disk.
import type { Server } from "node:http";
import type { Logger } from "./logger.js";

export type Lifecycle = {
  /** `true` once shutdown has begun. */
  isDraining(): boolean;
  /** Begins shutdown; resolves once the server is closed and every connection has ended. */
  shutdown(reason: string): Promise<void>;
};

export function createLifecycle(logger: Logger): Lifecycle & { attach(server: Server): void } {
  let draining = false;
  let server: Server | null = null;
  let closed: Promise<void> | null = null;
  return {
    attach(target) {
      server = target;
    },
    isDraining: () => draining,
    shutdown(reason) {
      if (closed !== null) return closed;
      draining = true;
      logger.info({ event: "shutdown_started", reason }, "shutting down: new requests refused");
      const target = server;
      closed = new Promise<void>((resolve) => {
        if (target === null || !target.listening) {
          resolve();
          return;
        }
        target.close(() => resolve());
        target.closeIdleConnections();
      }).then(() => {
        logger.info({ event: "shutdown_complete" }, "server closed");
      });
      return closed;
    },
  };
}
