#!/usr/bin/env node
// Entry point of the service process (`node dist/main.js`, `pnpm --filter @askfolio/service
// start`). The only module that reads `process.env` (AGENTS.md rule 11): the environment is parsed
// once here and the frozen configuration is passed on explicitly. Exit codes: 1 when the
// configuration is invalid, the snapshot needs a missing judge key or the port cannot be bound;
// 0 after a graceful shutdown on SIGTERM (or SIGINT).
import { parseServiceConfig } from "@askfolio/shared";
import { startService } from "./service.js";

const result = await startService(parseServiceConfig(process.env), {
  logDestination: process.stdout,
  stderr: process.stderr,
});

if (!result.ok) {
  process.exitCode = result.exitCode;
} else {
  const { service } = result;
  const stop = (signal: NodeJS.Signals): void => {
    void service.shutdown(signal).then(() => process.exit(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
